const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

const Found = struct {
    project_id: []const u8,
    database: json.Value,
};

fn findDatabase(scope: Scope) !Found {
    const current = try project.resolveProject(scope);
    const project_id = s(current, "id");
    const databases = json.list(try api.getIn("/databases", project_id), "databases");
    if (databases.len == 0) {
        ui.fail("This project has no database yet. Create it with `rever db create <name>`.");
    }
    return .{ .project_id = project_id, .database = databases[0] };
}

pub fn databaseInfo(scope: Scope) !void {
    const found = try findDatabase(scope);
    const detail = try api.getIn(app.print("/databases/{s}", .{s(found.database, "id")}), found.project_id);
    if (ui.output(detail)) {
        return;
    }
    const info = json.get(detail, "database");
    ui.info(app.print("{s} {s}", .{
        ui.bold(s(info, "name")),
        ui.faint(app.print("({s}, {s} of {s} used)", .{
            s(info, "dbName"),
            ui.formatBytes(json.num(info, "sizeBytes")),
            ui.formatBytes(json.num(info, "limitBytes")),
        })),
    }));
    if (json.flag(info, "blocked")) {
        ui.warn("Blocked: the database is over its size limit. Truncate or drop tables in the dashboard to free space.");
    }
    ui.info(app.print("DATABASE_URL:        {s}", .{s(info, "connectionString")}));
    ui.info(app.print("DIRECT_URL:          {s}", .{s(info, "directConnectionString")}));
    ui.info(app.print("SHADOW_DATABASE_URL: {s}", .{s(info, "shadowConnectionString")}));
    const tables = json.list(detail, "tables");
    ui.info(app.print("Tables: {d}", .{tables.len}));
    for (tables) |item| {
        ui.info(app.print("  {s}", .{s(item, "name")}));
    }
}

pub fn createDatabase(name: []const u8, scope: Scope) !void {
    const current = try project.resolveProject(scope);
    const data = try api.call(.POST, "/databases", .{ .json = json.object(&.{.{ "name", json.str(name) }}) }, s(current, "id"));
    const database = json.get(data, "database");
    if (ui.output(json.object(&.{.{ "database", database }}))) {
        return;
    }
    ui.success(app.print("Database {s} created. Run `rever db info` for the connection string.", .{s(database, "name")}));
}

pub fn queryDatabase(sql: ?[]const u8, file: ?[]const u8, scope: Scope) !void {
    var text: []const u8 = sql orelse "";
    if (file) |path| {
        text = std.Io.Dir.cwd().readFileAlloc(app.io, path, app.arena, .unlimited) catch |failure| {
            ui.fail(app.print("Could not read {s}: {t}", .{ path, failure }));
        };
    }
    if (text.len == 0) {
        ui.fail("Pass the SQL as an argument or with --file <file.sql>.");
    }
    const found = try findDatabase(scope);
    const data = try api.call(
        .POST,
        app.print("/databases/{s}/query", .{s(found.database, "id")}),
        .{ .json = json.object(&.{.{ "sql", json.str(text) }}) },
        found.project_id,
    );
    const result = json.get(data, "result");
    if (ui.output(json.object(&.{.{ "result", result }}))) {
        return;
    }
    if (json.list(result, "columns").len > 0) {
        ui.table(json.list(result, "rows"));
    }
    const count = json.asInt(json.get(result, "rowCount")) orelse 0;
    ui.dim(app.print("{s} {d}", .{ s(result, "command"), count }));
    if (json.flag(result, "truncated")) {
        ui.warn("Output truncated.");
    }
}

pub fn tableRows(table: []const u8, page: []const u8, scope: Scope) !void {
    const found = try findDatabase(scope);
    const pairs = [_][2][]const u8{.{ "page", page }};
    const data = try api.getIn(
        app.print("/databases/{s}/tables/{s}/rows?{s}", .{ s(found.database, "id"), api.encodeComponent(table), api.query(&pairs) }),
        found.project_id,
    );
    if (ui.output(data)) {
        return;
    }
    ui.table(json.list(data, "rows"));
    ui.dim(app.print("Page {s}, {s} rows total", .{ s(data, "page"), s(data, "total") }));
}

pub fn resetDatabasePassword(scope: Scope) !void {
    const found = try findDatabase(scope);
    const result = try api.call(
        .POST,
        app.print("/databases/{s}/reset-password", .{s(found.database, "id")}),
        .empty,
        found.project_id,
    );
    if (ui.output(result)) {
        return;
    }
    ui.success("Password rotated. Update DATABASE_URL in your env and redeploy.");
    ui.info(s(result, "connectionString"));
}

pub fn deleteDatabase(scope: Scope, yes: bool) !void {
    const found = try findDatabase(scope);
    ui.confirmed(yes, app.print("Deleting database {s} removes all of its data.", .{s(found.database, "name")}));
    const result = try api.call(.DELETE, app.print("/databases/{s}", .{s(found.database, "id")}), .empty, found.project_id);
    if (ui.output(result)) {
        return;
    }
    ui.success("Database deleted");
}
