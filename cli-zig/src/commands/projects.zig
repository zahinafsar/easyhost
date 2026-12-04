const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const config = @import("../config.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

pub fn listProjects() !void {
    const projects = json.list(try api.get("/projects"), "projects");
    if (ui.output(json.object(&.{.{ "projects", json.array(projects) }}))) {
        return;
    }
    if (projects.len == 0) {
        ui.info("No projects yet. Create one with `rever projects create <name>`.");
    }
    for (projects) |item| {
        ui.info(app.print("{s} {s} {s}", .{
            ui.bold(ui.padEnd(s(item, "slug"), 40)),
            ui.padEnd(s(item, "name"), 28),
            ui.faint(s(item, "role")),
        }));
    }
}

pub fn createProject(name: []const u8, link_folder: bool) !void {
    const data = try api.send(.POST, "/projects", json.object(&.{.{ "name", json.str(name) }}));
    const created = json.get(data, "project");
    if (link_folder) {
        _ = try project.linkProject(s(created, "slug"));
    }
    if (ui.output(json.object(&.{.{ "project", created }}))) {
        return;
    }
    ui.success(app.print("Created {s}: {s}", .{ s(created, "name"), s(created, "slug") }));
}

pub fn projectInfo(scope: Scope) !void {
    const current = try project.resolveProject(scope);
    const apps = json.list(try api.get("/apps"), "apps");
    if (ui.output(json.object(&.{ .{ "project", current }, .{ "apps", json.array(apps) } }))) {
        return;
    }
    ui.info(app.print("{s} ({s})", .{ ui.bold(s(current, "name")), s(current, "slug") }));
    for (apps) |item| {
        ui.info(app.print("{s} {s} {s}", .{ s(item, "slug"), s(item, "status"), s(item, "url") }));
    }
}

pub fn renameProject(name: []const u8, scope: Scope) !void {
    const current = try project.resolveProject(scope);
    const data = try api.send(.PUT, app.print("/projects/{s}", .{s(current, "id")}), json.object(&.{.{ "name", json.str(name) }}));
    const renamed = json.get(data, "project");
    if (ui.output(json.object(&.{.{ "project", renamed }}))) {
        return;
    }
    ui.success(app.print("Renamed to {s}", .{s(renamed, "name")}));
}

pub fn deleteProject(scope: Scope, yes: bool) !void {
    const current = try project.resolveProject(scope);
    const slug = s(current, "slug");
    ui.confirmed(yes, app.print("Deleting {s} removes all apps, deployments, storage and database.", .{slug}));
    const result = try api.delete(app.print("/projects/{s}", .{s(current, "id")}));
    if (ui.output(result)) {
        return;
    }
    ui.success(app.print("Deleted {s}", .{slug}));
}

pub fn link(scope: Scope) !void {
    const linked = try project.linkProject(scope.project);
    const app_ref = scope.app orelse {
        if (ui.output(json.object(&.{.{ "project", linked }}))) {
            return;
        }
        ui.success(app.print("Linked to {s}", .{s(linked, "name")}));
        return;
    };
    const found = try project.resolveApp(.{ .project = s(linked, "id"), .app = app_ref }, false);
    try config.writeLinkedProject(.{
        .project_id = s(linked, "id"),
        .slug = s(linked, "slug"),
        .app_id = s(found, "id"),
    });
    if (ui.output(json.object(&.{ .{ "project", linked }, .{ "app", found } }))) {
        return;
    }
    ui.success(app.print("Linked to {s} / {s}", .{ s(linked, "name"), s(found, "name") }));
}

pub fn logs(scope: Scope, tail: []const u8) !void {
    const found = try project.resolveApp(scope, false);
    const data = try api.get(app.print("/apps/{s}/logs?tail={s}", .{ s(found, "id"), tail }));
    const text = s(data, "logs");
    if (ui.output(json.object(&.{.{ "logs", json.get(data, "logs") }}))) {
        return;
    }
    if (text.len == 0) {
        ui.raw("No logs yet.\n");
    } else {
        ui.raw(text);
    }
}

pub fn setRunning(scope: Scope, action: []const u8) !void {
    const current = try project.resolveApp(scope, false);
    const data = try api.post(app.print("/apps/{s}/{s}", .{ s(current, "id"), action }));
    const updated = json.get(data, "app");
    if (ui.output(json.object(&.{.{ "app", updated }}))) {
        return;
    }
    ui.success(app.print("{s} is {s}", .{ s(updated, "slug"), app.lower(s(updated, "status")) }));
}
