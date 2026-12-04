const std = @import("std");
const app = @import("../app.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");

const skill_content = @import("skill").content;

const Agent = struct {
    key: []const u8,
    name: []const u8,
    folder: []const u8,
};

const agents = [_]Agent{
    .{ .key = "claude", .name = "Claude Code", .folder = ".claude" },
    .{ .key = "codex", .name = "Codex", .folder = ".agents" },
    .{ .key = "cursor", .name = "Cursor", .folder = ".cursor" },
};

fn findAgent(key: []const u8) ?Agent {
    for (agents) |agent| {
        if (app.eql(agent.key, key)) {
            return agent;
        }
    }
    return null;
}

pub fn installSkill(agent_option: ?[]const u8, global: bool, local: bool) !void {
    if (agent_option) |given| {
        if (findAgent(given) == null) {
            ui.fail(app.print("Unknown agent \"{s}\". Use one of: claude, codex, cursor.", .{given}));
        }
    }
    if (global and local) {
        ui.fail("Choose either --global or --local, not both.");
    }

    var agent_key: []const u8 = undefined;
    if (ui.required(agent_option, "--agent <claude|codex|cursor>")) |given| {
        agent_key = given;
    } else {
        var choices: [agents.len]ui.Choice = undefined;
        for (agents, 0..) |agent, index| {
            choices[index] = .{ .label = agent.name, .value = agent.key };
        }
        agent_key = try ui.askSelect("Which agent should get the skill?", &choices, 0);
    }
    const agent = findAgent(agent_key) orelse ui.fail(app.print("Unknown agent \"{s}\".", .{agent_key}));

    var scope_option: ?[]const u8 = null;
    if (global) {
        scope_option = "global";
    } else if (local) {
        scope_option = "local";
    }
    var scope: []const u8 = undefined;
    if (ui.required(scope_option, "--global or --local")) |given| {
        scope = given;
    } else {
        const choices = [_]ui.Choice{
            .{ .label = app.print("Global (~/{s}/skills, all projects)", .{agent.folder}), .value = "global" },
            .{ .label = app.print("Local ({s}/skills, current project)", .{agent.folder}), .value = "local" },
        };
        scope = try ui.askSelect("Where should the skill be installed?", &choices, 1);
    }

    var base = try app.currentDir();
    if (app.eql(scope, "global")) {
        base = try app.homeDir();
    }
    const directory = std.fs.path.join(app.arena, &.{ base, agent.folder, "skills", "reverhost" }) catch app.outOfMemory();
    const target = std.fs.path.join(app.arena, &.{ directory, "SKILL.md" }) catch app.outOfMemory();
    try std.Io.Dir.cwd().createDirPath(app.io, directory);
    try std.Io.Dir.cwd().writeFile(app.io, .{ .sub_path = target, .data = skill_content });
    if (ui.output(json.object(&.{
        .{ "agent", json.str(agent_key) },
        .{ "scope", json.str(scope) },
        .{ "path", json.str(target) },
    }))) {
        return;
    }
    ui.success(app.print("Installed the Reverhost skill for {s} at {s}", .{ agent.name, target }));
    ui.info("Ask your agent: \"Deploy this app to Reverhost.\"");
}
