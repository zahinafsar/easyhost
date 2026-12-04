const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

fn settingsOf(found: json.Value) json.Value {
    return json.object(&.{ .{ "rootDir", json.get(found, "rootDir") }, .{ "dockerfile", json.get(found, "dockerfile") } });
}

fn dockerfileOf(found: json.Value) ?[]const u8 {
    const content = json.opt(found, "dockerfile") orelse return null;
    if (content.len == 0) {
        return null;
    }
    return content;
}

fn rootDirLabel(found: json.Value) []const u8 {
    return json.opt(found, "rootDir") orelse "project root";
}

fn printSettings(found: json.Value) void {
    ui.info(app.print("Root directory   {s}", .{rootDirLabel(found)}));
    const dockerfile = dockerfileOf(found) orelse {
        ui.info("Dockerfile       not set");
        return;
    };
    ui.info("Dockerfile:\n");
    ui.raw(app.print("{s}\n", .{dockerfile}));
}

fn saveSettings(found: json.Value, settings: json.Value) !json.Value {
    const data = try api.send(.PUT, app.print("/apps/{s}/build", .{s(found, "id")}), settings);
    return json.get(data, "app");
}

fn readStdin() ![]const u8 {
    var buffer: [4096]u8 = undefined;
    var reader = std.Io.File.stdin().readerStreaming(app.io, &buffer);
    return reader.interface.allocRemaining(app.arena, .unlimited);
}

fn readDockerfile(file: []const u8) ![]const u8 {
    if (app.eql(file, "-")) {
        return readStdin();
    }
    std.Io.Dir.cwd().access(app.io, file, .{}) catch {
        ui.fail(app.print("{s} not found.", .{file}));
    };
    return std.Io.Dir.cwd().readFileAlloc(app.io, file, app.arena, .unlimited);
}

fn listTemplates() ![]json.Value {
    return json.list(try api.get("/apps/dockerfile-templates"), "templates");
}

pub fn showBuild(scope: Scope) !void {
    const found = try project.resolveApp(scope, false);
    if (ui.output(json.object(&.{.{ "build", settingsOf(found) }}))) {
        return;
    }
    printSettings(found);
}

pub fn setBuild(scope: Scope, root_dir: ?[]const u8) !void {
    const current = try project.resolveApp(scope, false);
    const dir = root_dir orelse ui.fail("Nothing to change. Pass --root-dir <dir>.");
    const saved = try saveSettings(current, json.object(&.{.{ "rootDir", json.str(dir) }}));
    if (ui.output(json.object(&.{.{ "build", settingsOf(saved) }}))) {
        return;
    }
    ui.success(app.print("Root directory set to {s}. Run `rever redeploy` to apply it.", .{rootDirLabel(saved)}));
}

pub fn resetBuild(scope: Scope) !void {
    const current = try project.resolveApp(scope, false);
    const saved = try saveSettings(current, json.object(&.{ .{ "rootDir", json.str("") }, .{ "dockerfile", json.str("") } }));
    if (ui.output(json.object(&.{.{ "build", settingsOf(saved) }}))) {
        return;
    }
    ui.success("Build settings cleared. Set a Dockerfile before the next deploy.");
}

pub fn showDockerfile(scope: Scope) !void {
    const found = try project.resolveApp(scope, false);
    if (ui.output(json.object(&.{.{ "dockerfile", json.get(found, "dockerfile") }}))) {
        return;
    }
    if (dockerfileOf(found)) |dockerfile| {
        ui.raw(app.print("{s}\n", .{dockerfile}));
    } else {
        ui.info("No Dockerfile set. Run `rever build dockerfile template` to list templates.");
    }
}

pub fn setDockerfile(scope: Scope, file: []const u8) !void {
    const current = try project.resolveApp(scope, false);
    const content = try readDockerfile(file);
    const saved = try saveSettings(current, json.object(&.{.{ "dockerfile", json.str(content) }}));
    if (ui.output(json.object(&.{.{ "build", settingsOf(saved) }}))) {
        return;
    }
    ui.success("Dockerfile saved. Run `rever deploy` or `rever redeploy` to build with it.");
}

pub fn dockerfileTemplate(id: ?[]const u8, apply: bool, scope: Scope) !void {
    const templates = try listTemplates();
    const wanted = id orelse {
        var summary: std.ArrayList(json.Value) = .empty;
        for (templates) |template| {
            summary.append(app.arena, json.object(&.{
                .{ "id", json.get(template, "id") },
                .{ "group", json.get(template, "group") },
                .{ "label", json.get(template, "label") },
            })) catch app.outOfMemory();
        }
        if (ui.output(json.object(&.{.{ "templates", json.array(summary.items) }}))) {
            return;
        }
        for (templates) |template| {
            ui.info(app.print("{s} {s} {s}", .{
                ui.padEnd(s(template, "id"), 14),
                ui.padEnd(s(template, "group"), 9),
                s(template, "label"),
            }));
        }
        return;
    };
    var chosen: ?json.Value = null;
    for (templates) |template| {
        if (app.eql(s(template, "id"), wanted)) {
            chosen = template;
            break;
        }
    }
    const template = chosen orelse {
        var ids: std.ArrayList([]const u8) = .empty;
        for (templates) |item| {
            ids.append(app.arena, s(item, "id")) catch app.outOfMemory();
        }
        const joined = std.mem.join(app.arena, ", ", ids.items) catch app.outOfMemory();
        ui.fail(app.print("Unknown template {s}. Available: {s}", .{ wanted, joined }));
    };
    if (!apply) {
        if (ui.output(json.object(&.{.{ "template", template }}))) {
            return;
        }
        ui.raw(s(template, "content"));
        return;
    }
    const current = try project.resolveApp(scope, false);
    const saved = try saveSettings(current, json.object(&.{.{ "dockerfile", json.get(template, "content") }}));
    if (ui.output(json.object(&.{.{ "build", settingsOf(saved) }}))) {
        return;
    }
    ui.success(app.print("{s} Dockerfile saved. Review it with `rever build dockerfile show`.", .{s(template, "label")}));
}

pub fn ensureDockerfile(found: json.Value) !json.Value {
    if (dockerfileOf(found) != null) {
        return found;
    }
    const hint = "This app has no Dockerfile. Pipe one in with `rever build dockerfile set -f -`, or start from a template with `rever build dockerfile template <id> --apply`.";
    if (!ui.isInteractive()) {
        ui.fail(hint);
    }
    const templates = try listTemplates();
    var groups: std.ArrayList([]const u8) = .empty;
    for (templates) |item| {
        const group = s(item, "group");
        var seen = false;
        for (groups.items) |existing| {
            if (app.eql(existing, group)) {
                seen = true;
            }
        }
        if (!seen) {
            groups.append(app.arena, group) catch app.outOfMemory();
        }
    }
    var choices: std.ArrayList(ui.Choice) = .empty;
    for (groups.items) |group| {
        choices.append(app.arena, .{ .label = group, .value = group }) catch app.outOfMemory();
    }
    choices.append(app.arena, .{ .label = "Cancel", .value = "" }) catch app.outOfMemory();
    const picked_group = try ui.askSelect("This app has no Dockerfile. Start from a template?", choices.items, 0);
    var options: std.ArrayList(json.Value) = .empty;
    for (templates) |item| {
        if (app.eql(s(item, "group"), picked_group)) {
            options.append(app.arena, item) catch app.outOfMemory();
        }
    }
    var choice: []const u8 = "";
    if (options.items.len == 1) {
        choice = s(options.items[0], "id");
    } else if (options.items.len > 1) {
        var frameworks: std.ArrayList(ui.Choice) = .empty;
        for (options.items) |item| {
            frameworks.append(app.arena, .{ .label = s(item, "label"), .value = s(item, "id") }) catch app.outOfMemory();
        }
        choice = try ui.askSelect("Which framework?", frameworks.items, 0);
    }
    var chosen: ?json.Value = null;
    for (templates) |item| {
        if (app.eql(s(item, "id"), choice)) {
            chosen = item;
            break;
        }
    }
    const template = chosen orelse ui.fail(hint);
    const saved = try saveSettings(found, json.object(&.{.{ "dockerfile", json.get(template, "content") }}));
    ui.success(app.print(
        "{s} Dockerfile saved. Edit it later in the Build tab or with `rever build dockerfile set -f -`.",
        .{s(template, "label")},
    ));
    return saved;
}
