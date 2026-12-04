const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

fn envOf(found: json.Value) json.ObjectMap {
    return json.objectOf(found, "env");
}

fn saveEnv(found: json.Value, variables: json.ObjectMap) !void {
    const value: json.Value = .{ .object = variables };
    _ = try api.send(.PUT, app.print("/apps/{s}/env", .{s(found, "id")}), json.object(&.{.{ "env", value }}));
    if (ui.output(json.object(&.{.{ "env", value }}))) {
        return;
    }
    ui.success("Environment saved. Run `rever redeploy` to apply it.");
}

fn put(variables: *json.ObjectMap, key: []const u8, value: []const u8) void {
    variables.put(app.arena, key, json.str(value)) catch app.outOfMemory();
}

fn stripExport(line: []const u8) []const u8 {
    const rest = std.mem.cutPrefix(u8, line, "export") orelse return line;
    if (rest.len > 0 and std.ascii.isWhitespace(rest[0])) {
        return std.mem.trimStart(u8, rest, " \t\r\n");
    }
    return line;
}

fn parseDotenv(text: []const u8) json.ObjectMap {
    var entries: json.ObjectMap = .empty;
    var lines = std.mem.splitScalar(u8, text, '\n');
    while (lines.next()) |raw_line| {
        const line = stripExport(app.trim(raw_line));
        if (line.len == 0 or line[0] == '#') {
            continue;
        }
        const index = std.mem.findScalar(u8, line, '=') orelse continue;
        if (index < 1) {
            continue;
        }
        var value = app.trim(line[index + 1 ..]);
        const quoted = value.len > 1 and (value[0] == '"' or value[0] == '\'') and value[value.len - 1] == value[0];
        if (quoted) {
            value = value[1 .. value.len - 1];
        }
        put(&entries, app.trim(line[0..index]), value);
    }
    return entries;
}

pub fn listEnv(scope: Scope) !void {
    const found = try project.resolveApp(scope, false);
    const variables = envOf(found);
    if (ui.output(json.object(&.{.{ "env", .{ .object = variables } }}))) {
        return;
    }
    if (variables.count() == 0) {
        ui.info("No environment variables set.");
        return;
    }
    for (variables.keys(), variables.values()) |key, value| {
        ui.info(app.print("{s}={s}", .{ key, json.asString(value) orelse "" }));
    }
}

pub fn setEnv(pairs: []const []const u8, scope: Scope) !void {
    const found = try project.resolveApp(scope, false);
    var variables = envOf(found);
    for (pairs) |pair| {
        const index = std.mem.findScalar(u8, pair, '=') orelse 0;
        if (index < 1) {
            ui.fail(app.print("Invalid pair \"{s}\". Use KEY=VALUE.", .{pair}));
        }
        put(&variables, pair[0..index], pair[index + 1 ..]);
    }
    try saveEnv(found, variables);
}

pub fn unsetEnv(keys: []const []const u8, scope: Scope) !void {
    const found = try project.resolveApp(scope, false);
    var variables = envOf(found);
    for (keys) |key| {
        _ = variables.orderedRemove(key);
    }
    try saveEnv(found, variables);
}

pub fn importEnv(file: []const u8, scope: Scope) !void {
    const found = try project.resolveApp(scope, false);
    const text = std.Io.Dir.cwd().readFileAlloc(app.io, file, app.arena, .unlimited) catch |failure| {
        ui.fail(app.print("Could not read {s}: {t}", .{ file, failure }));
    };
    const imported = parseDotenv(text);
    if (imported.count() == 0) {
        ui.fail(app.print("No variables found in {s}.", .{file}));
    }
    var variables = envOf(found);
    for (imported.keys(), imported.values()) |key, value| {
        variables.put(app.arena, key, value) catch app.outOfMemory();
    }
    try saveEnv(found, variables);
}
