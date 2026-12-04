const std = @import("std");
const app = @import("app.zig");
const json = @import("json.zig");
const config = @import("config.zig");

const http = std.http;

pub const Method = http.Method;

pub const Part = struct {
    name: []const u8,
    content: []const u8,
    filename: ?[]const u8 = null,
};

pub const Body = union(enum) {
    empty,
    json: json.Value,
    form: []const Part,
};

pub const Download = struct {
    status: u16,
    body: []const u8,
};

var project_scope: ?[]const u8 = null;
var client: ?*http.Client = null;

pub fn setProjectScope(project_id: []const u8) void {
    project_scope = app.dupe(project_id);
}

fn httpClient() *http.Client {
    if (client) |existing| {
        return existing;
    }
    const created = app.arena.create(http.Client) catch app.outOfMemory();
    created.* = .{ .allocator = app.gpa, .io = app.io };
    created.initDefaultProxies(app.arena, app.environ) catch {};
    client = created;
    return created;
}

pub fn deinit() void {
    if (client) |existing| {
        existing.deinit();
        client = null;
    }
}

fn isUnreserved(byte: u8, extra: []const u8) bool {
    if (std.ascii.isAlphanumeric(byte)) {
        return true;
    }
    return std.mem.findScalar(u8, extra, byte) != null;
}

fn percent(out: *std.ArrayList(u8), byte: u8) void {
    out.appendSlice(app.arena, app.print("%{X:0>2}", .{byte})) catch app.outOfMemory();
}

pub fn encodeComponent(value: []const u8) []const u8 {
    var out: std.ArrayList(u8) = .empty;
    for (value) |byte| {
        if (isUnreserved(byte, "-_.!~*'()")) {
            out.append(app.arena, byte) catch app.outOfMemory();
        } else {
            percent(&out, byte);
        }
    }
    return out.items;
}

pub fn encodeUri(value: []const u8) []const u8 {
    var out: std.ArrayList(u8) = .empty;
    for (value) |byte| {
        const control = byte < 0x20 or byte >= 0x7f;
        if (control or std.mem.findScalar(u8, " \"%<>[\\]^`{|}", byte) != null) {
            percent(&out, byte);
        } else {
            out.append(app.arena, byte) catch app.outOfMemory();
        }
    }
    return out.items;
}

pub fn query(pairs: []const [2][]const u8) []const u8 {
    var out: std.ArrayList(u8) = .empty;
    for (pairs, 0..) |pair, index| {
        if (index > 0) {
            out.append(app.arena, '&') catch app.outOfMemory();
        }
        appendFormValue(&out, pair[0]);
        out.append(app.arena, '=') catch app.outOfMemory();
        appendFormValue(&out, pair[1]);
    }
    return out.items;
}

fn appendFormValue(out: *std.ArrayList(u8), value: []const u8) void {
    for (value) |byte| {
        if (byte == ' ') {
            out.append(app.arena, '+') catch app.outOfMemory();
        } else if (isUnreserved(byte, "*-._")) {
            out.append(app.arena, byte) catch app.outOfMemory();
        } else {
            percent(out, byte);
        }
    }
}

fn quoteFormName(value: []const u8) []const u8 {
    var out: std.ArrayList(u8) = .empty;
    for (value) |byte| {
        if (byte == '"' or byte == '\r' or byte == '\n') {
            percent(&out, byte);
        } else {
            out.append(app.arena, byte) catch app.outOfMemory();
        }
    }
    return out.items;
}

fn multipart(parts: []const Part, boundary: []const u8) []const u8 {
    var capacity: usize = 256;
    for (parts) |part| {
        capacity += part.content.len + part.name.len + 256;
        if (part.filename) |filename| {
            capacity += filename.len;
        }
    }
    var out = std.ArrayList(u8).initCapacity(app.arena, capacity) catch app.outOfMemory();
    for (parts) |part| {
        out.appendSlice(app.arena, app.print("--{s}\r\n", .{boundary})) catch app.outOfMemory();
        if (part.filename) |filename| {
            out.appendSlice(app.arena, app.print(
                "Content-Disposition: form-data; name=\"{s}\"; filename=\"{s}\"\r\nContent-Type: application/octet-stream\r\n\r\n",
                .{ quoteFormName(part.name), quoteFormName(filename) },
            )) catch app.outOfMemory();
        } else {
            out.appendSlice(app.arena, app.print("Content-Disposition: form-data; name=\"{s}\"\r\n\r\n", .{quoteFormName(part.name)})) catch app.outOfMemory();
        }
        out.appendSlice(app.arena, part.content) catch app.outOfMemory();
        out.appendSlice(app.arena, "\r\n") catch app.outOfMemory();
    }
    out.appendSlice(app.arena, app.print("--{s}--\r\n", .{boundary})) catch app.outOfMemory();
    return out.items;
}

fn newBoundary() []const u8 {
    const stamp = std.Io.Timestamp.now(app.io, .real).toNanoseconds();
    const value: u64 = @truncate(@as(u96, @bitCast(stamp)));
    return app.print("------------------------rever{x:0>16}", .{value});
}

fn userAgent() []const u8 {
    return "rever/" ++ app.version;
}

pub fn call(method: Method, pathname: []const u8, body: Body, project_id: ?[]const u8) !json.Value {
    const settings = try config.readConfig();
    const url = app.print("{s}/api{s}", .{ settings.api_url, pathname });

    var headers: http.Client.Request.Headers = .{ .user_agent = .{ .override = userAgent() } };
    if (settings.token) |token| {
        headers.authorization = .{ .override = app.print("Bearer {s}", .{token}) };
    }

    var extra: std.ArrayList(http.Header) = .empty;
    var scope = project_scope;
    if (project_id) |given| {
        scope = given;
    }
    if (scope) |value| {
        extra.append(app.arena, .{ .name = "X-Project-ID", .value = value }) catch app.outOfMemory();
    }

    var payload: ?[]const u8 = null;
    switch (body) {
        .empty => {
            if (method != .GET and method != .HEAD) {
                payload = "";
            }
        },
        .json => |value| {
            headers.content_type = .{ .override = "application/json" };
            payload = json.stringify(value, false);
        },
        .form => |parts| {
            const boundary = newBoundary();
            headers.content_type = .{ .override = app.print("multipart/form-data; boundary={s}", .{boundary}) };
            payload = multipart(parts, boundary);
        },
    }

    var response: std.Io.Writer.Allocating = .init(app.arena);
    const result = httpClient().fetch(.{
        .location = .{ .url = url },
        .method = method,
        .payload = payload,
        .headers = headers,
        .extra_headers = extra.items,
        .response_writer = &response.writer,
    }) catch {
        return app.fail(app.print(
            "Could not reach {s}. Log in again with `rever login --api <url>` to change it.",
            .{settings.api_url},
        ));
    };

    const status: u16 = @intFromEnum(result.status);
    const data = json.parse(response.written()) catch json.emptyObject();
    if (status >= 200 and status < 300) {
        return data;
    }
    if (status == 401 and !std.mem.startsWith(u8, pathname, "/auth/")) {
        return app.fail("Not logged in. Run `rever login` or set REVER_TOKEN.");
    }
    if (json.opt(data, "code")) |error_code| {
        if (app.eql(error_code, "EMAIL_NOT_VERIFIED")) {
            return app.fail("Your email is not verified. Run `rever verify <code>` with the 6-digit code from your inbox, or `rever resend-verification` to get a new code.");
        }
    }
    if (json.opt(data, "error")) |message| {
        return app.fail(message);
    }
    if (status >= 500) {
        return app.fail(app.print("Reverhost is having trouble right now (status {d}). Try again in a minute.", .{status}));
    }
    return app.fail(app.print("Request failed with status {d}.", .{status}));
}

pub fn download(url: []const u8) !Download {
    var response: std.Io.Writer.Allocating = .init(app.arena);
    const result = try httpClient().fetch(.{
        .location = .{ .url = url },
        .method = .GET,
        .headers = .{ .user_agent = .{ .override = userAgent() } },
        .response_writer = &response.writer,
    });
    return .{ .status = @intFromEnum(result.status), .body = response.written() };
}

pub fn get(pathname: []const u8) !json.Value {
    return call(.GET, pathname, .empty, null);
}

pub fn getIn(pathname: []const u8, project_id: []const u8) !json.Value {
    return call(.GET, pathname, .empty, project_id);
}

pub fn post(pathname: []const u8) !json.Value {
    return call(.POST, pathname, .empty, null);
}

pub fn delete(pathname: []const u8) !json.Value {
    return call(.DELETE, pathname, .empty, null);
}

pub fn send(method: Method, pathname: []const u8, body: json.Value) !json.Value {
    return call(method, pathname, .{ .json = body }, null);
}
