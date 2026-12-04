const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const config = @import("../config.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

pub fn listApps(scope: Scope) !void {
    _ = try project.resolveProject(scope);
    const result = try api.get("/apps");
    if (ui.output(result)) {
        return;
    }
    const apps = json.list(result, "apps");
    ui.info(app.print("{d}/{s} apps", .{ apps.len, s(result, "limit") }));
    for (apps) |item| {
        ui.info(app.print("{s} {s} {s}", .{
            ui.padEnd(s(item, "slug"), 40),
            ui.padEnd(s(item, "status"), 10),
            s(item, "url"),
        }));
    }
}

pub fn createApp(name: []const u8, scope: Scope) !void {
    _ = try project.resolveProject(scope);
    const data = try api.send(.POST, "/apps", json.object(&.{.{ "name", json.str(name) }}));
    const created = json.get(data, "app");
    if (ui.output(json.object(&.{.{ "app", created }}))) {
        return;
    }
    ui.success(app.print("Created {s}: {s} ({s})", .{ s(created, "name"), s(created, "slug"), s(created, "url") }));
}

pub fn deleteApp(scope: Scope, yes: bool) !void {
    const found = try project.resolveApp(scope, false);
    const slug = s(found, "slug");
    ui.confirmed(yes, app.print("Deleting {s} removes this app, its deployments and domains.", .{slug}));
    const result = try api.delete(app.print("/apps/{s}", .{s(found, "id")}));
    if (ui.output(result)) {
        return;
    }
    ui.success(app.print("Deleted {s}", .{slug}));
}

pub fn renameApp(name: []const u8, scope: Scope) !void {
    const current = try project.resolveApp(scope, false);
    const data = try api.send(.PUT, app.print("/apps/{s}", .{s(current, "id")}), json.object(&.{.{ "name", json.str(name) }}));
    const renamed = json.get(data, "app");
    if (ui.output(json.object(&.{.{ "app", renamed }}))) {
        return;
    }
    ui.success(app.print("Renamed to {s}", .{s(renamed, "name")}));
}

pub fn transferApp(scope: Scope, to: []const u8, yes: bool) !void {
    const found = try project.resolveApp(scope, false);
    const projects = json.list(try api.get("/projects"), "projects");
    var target: ?json.Value = null;
    for (projects) |item| {
        if (app.eql(s(item, "slug"), to) or app.eql(s(item, "id"), to)) {
            target = item;
            break;
        }
    }
    const destination = target orelse ui.fail(app.print("Project {s} not found. List projects with `rever projects list`.", .{to}));
    ui.confirmed(yes, app.print(
        "Transferring {s} moves it, its deployments, environment variables and domains to {s}.",
        .{ s(found, "slug"), s(destination, "slug") },
    ));
    const app_id = s(found, "id");
    const result = try api.send(
        .POST,
        app.print("/apps/{s}/transfer", .{app_id}),
        json.object(&.{.{ "projectId", json.str(s(destination, "id")) }}),
    );
    if (try config.readLinkedProject()) |linked| {
        if (linked.app_id) |linked_app| {
            if (app.eql(linked_app, app_id)) {
                try config.writeLinkedProject(.{
                    .project_id = s(destination, "id"),
                    .slug = s(destination, "slug"),
                    .app_id = app_id,
                });
            }
        }
    }
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}
