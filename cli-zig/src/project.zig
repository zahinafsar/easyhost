const std = @import("std");
const app = @import("app.zig");
const api = @import("api.zig");
const json = @import("json.zig");
const ui = @import("ui.zig");
const config = @import("config.zig");

const s = json.s;

pub const Scope = struct {
    project: ?[]const u8 = null,
    app: ?[]const u8 = null,
};

fn fetchProject(id_or_slug: []const u8) !json.Value {
    const data = try api.get(app.print("/projects/{s}", .{api.encodeComponent(id_or_slug)}));
    const project = json.get(data, "project");
    api.setProjectScope(s(project, "id"));
    return project;
}

pub fn currentFolderName() ![]const u8 {
    const cwd = try app.currentDir();
    return std.fs.path.basename(cwd);
}

fn chooseProject() !json.Value {
    const projects = json.list(try api.get("/projects"), "projects");
    var choice: []const u8 = "__new__";
    if (projects.len > 0) {
        var choices: std.ArrayList(ui.Choice) = .empty;
        choices.append(app.arena, .{ .label = "Create a new project", .value = "__new__" }) catch app.outOfMemory();
        for (projects) |item| {
            choices.append(app.arena, .{
                .label = app.print("{s} ({s})", .{ s(item, "name"), s(item, "slug") }),
                .value = s(item, "id"),
            }) catch app.outOfMemory();
        }
        choice = try ui.askSelect("Which project should this folder use?", choices.items, 0);
    }
    for (projects) |item| {
        if (app.eql(s(item, "id"), choice)) {
            api.setProjectScope(choice);
            return item;
        }
    }
    const name = try ui.askInput("Project name", try currentFolderName(), false);
    const data = try api.send(.POST, "/projects", json.object(&.{.{ "name", json.str(name) }}));
    const project = json.get(data, "project");
    api.setProjectScope(s(project, "id"));
    ui.success(app.print("Created project {s}", .{s(project, "name")}));
    return project;
}

pub fn linkProject(slug: ?[]const u8) !json.Value {
    var project: json.Value = undefined;
    if (slug) |given| {
        project = try fetchProject(given);
    } else if (ui.isInteractive()) {
        project = try chooseProject();
    } else {
        ui.fail("Missing --project <slug>. List projects with `rever projects list`.");
    }
    try config.writeLinkedProject(.{ .project_id = s(project, "id"), .slug = s(project, "slug") });
    ui.dim("Saved project link in .reverhost.json");
    return project;
}

pub fn resolveProject(scope: Scope) !json.Value {
    if (scope.project) |project| {
        return fetchProject(project);
    }
    if (try config.readLinkedProject()) |linked| {
        return fetchProject(linked.project_id);
    }
    if (!ui.isInteractive()) {
        ui.fail("No project linked. Pass --project <slug> or run `rever link --project <slug>`.");
    }
    return linkProject(null);
}

pub fn resolveApp(scope: Scope, create: bool) !json.Value {
    const project = try resolveProject(scope);
    const apps = json.list(try api.get("/apps"), "apps");
    const linked = try config.readLinkedProject();
    var selected = scope.app;
    if (selected == null) {
        if (linked) |link| {
            if (app.eql(link.project_id, s(project, "id"))) {
                selected = link.app_id;
            }
        }
    }
    var found: ?json.Value = null;
    if (selected) |wanted| {
        for (apps) |item| {
            if (app.eql(s(item, "id"), wanted) or app.eql(s(item, "slug"), wanted) or app.eql(s(item, "name"), wanted)) {
                found = item;
                break;
            }
        }
        if (found == null) {
            ui.fail(app.print("App \"{s}\" not found in this project. List apps with `rever apps list`.", .{wanted}));
        }
    }
    if (found == null and apps.len == 1) {
        found = apps[0];
    }
    if (found == null and apps.len > 1) {
        if (!ui.isInteractive()) {
            ui.fail("This project has multiple apps. Pass --app <slug>.");
        }
        var choices: std.ArrayList(ui.Choice) = .empty;
        for (apps) |item| {
            choices.append(app.arena, .{
                .label = app.print("{s} ({s})", .{ s(item, "name"), s(item, "slug") }),
                .value = s(item, "id"),
            }) catch app.outOfMemory();
        }
        const id = try ui.askSelect("Which app?", choices.items, 0);
        for (apps) |item| {
            if (app.eql(s(item, "id"), id)) {
                found = item;
                break;
            }
        }
    }
    if (found == null and create and apps.len == 0) {
        const data = try api.send(.POST, "/apps", json.object(&.{.{ "name", json.str(try currentFolderName()) }}));
        found = json.get(data, "app");
    }
    if (found) |item| {
        return item;
    }
    ui.fail("This project has no apps. Create one with `rever apps create <name>`.");
}

pub fn resolveAppDetail(scope: Scope) !json.Value {
    const item = try resolveApp(scope, false);
    return api.get(app.print("/apps/{s}", .{s(item, "id")}));
}
