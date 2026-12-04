const std = @import("std");
const builtin = @import("builtin");
const app = @import("app.zig");
const json = @import("json.zig");

const Dir = std.Io.Dir;

const project_file = ".reverhost.json";
const production_api_url = "https://api.reverhost.com";

pub const GlobalConfig = struct {
    api_url: []const u8,
    token: ?[]const u8,
};

pub const LinkedProject = struct {
    project_id: []const u8,
    slug: []const u8,
    app_id: ?[]const u8 = null,
};

fn configDir() app.Error![]const u8 {
    const home = try app.homeDir();
    return std.fs.path.join(app.arena, &.{ home, ".reverhost" }) catch app.outOfMemory();
}

fn configFile() app.Error![]const u8 {
    const dir = try configDir();
    return std.fs.path.join(app.arena, &.{ dir, "config.json" }) catch app.outOfMemory();
}

fn readOptional(path: []const u8) !?[]const u8 {
    const content = Dir.cwd().readFileAlloc(app.io, path, app.arena, .unlimited) catch |failure| {
        if (failure == error.FileNotFound) {
            return null;
        }
        return failure;
    };
    return content;
}

fn parseFile(path: []const u8, content: []const u8) app.Error!json.Value {
    const value = json.parse(content) catch {
        return app.fail(app.print("Could not read {s}: invalid JSON.", .{path}));
    };
    if (!json.isObject(value)) {
        return app.fail(app.print("Could not read {s}: invalid JSON.", .{path}));
    }
    return value;
}

pub fn readConfig() !GlobalConfig {
    const file = try configFile();
    var config: GlobalConfig = .{ .api_url = production_api_url, .token = null };
    if (try readOptional(file)) |content| {
        const stored = try parseFile(file, content);
        if (json.opt(stored, "apiUrl")) |url| {
            config.api_url = url;
        }
        config.token = json.opt(stored, "token");
    }
    if (app.env("REVER_TOKEN")) |token| {
        if (token.len > 0) {
            config.token = token;
        }
    }
    return config;
}

fn secretPermissions() Dir.Permissions {
    if (comptime Dir.Permissions.has_executable_bit) {
        return .fromMode(0o600);
    } else {
        return .default_file;
    }
}

pub fn writeConfig(api_url: []const u8, token: ?[]const u8) !void {
    const dir = try configDir();
    try Dir.cwd().createDirPath(app.io, dir);
    var fields: std.ArrayList(json.Field) = .empty;
    fields.append(app.arena, .{ "apiUrl", json.str(api_url) }) catch app.outOfMemory();
    if (token) |value| {
        fields.append(app.arena, .{ "token", json.str(value) }) catch app.outOfMemory();
    }
    const content = json.stringify(json.object(fields.items), true);
    try Dir.cwd().writeFile(app.io, .{
        .sub_path = try configFile(),
        .data = content,
        .flags = .{ .permissions = secretPermissions() },
    });
}

pub fn clearConfig() !void {
    const file = try configFile();
    Dir.cwd().deleteFile(app.io, file) catch |failure| {
        if (failure == error.FileNotFound) {
            return;
        }
        return failure;
    };
}

pub fn readLinkedProject() !?LinkedProject {
    const content = (try readOptional(project_file)) orelse return null;
    const stored = try parseFile(project_file, content);
    const project_id = json.opt(stored, "projectId") orelse return app.fail("Could not read .reverhost.json: missing projectId.");
    const slug = json.opt(stored, "slug") orelse return app.fail("Could not read .reverhost.json: missing slug.");
    return .{ .project_id = project_id, .slug = slug, .app_id = json.opt(stored, "appId") };
}

pub fn writeLinkedProject(project: LinkedProject) !void {
    var fields: std.ArrayList(json.Field) = .empty;
    fields.append(app.arena, .{ "projectId", json.str(project.project_id) }) catch app.outOfMemory();
    fields.append(app.arena, .{ "slug", json.str(project.slug) }) catch app.outOfMemory();
    if (project.app_id) |app_id| {
        fields.append(app.arena, .{ "appId", json.str(app_id) }) catch app.outOfMemory();
    }
    const content = app.print("{s}\n", .{json.stringify(json.object(fields.items), true)});
    try Dir.cwd().writeFile(app.io, .{ .sub_path = project_file, .data = content });
}
