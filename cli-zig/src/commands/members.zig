const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

const Members = struct {
    project: json.Value,
    data: json.Value,
};

fn fetchMembers(scope: Scope) !Members {
    const current = try project.resolveProject(scope);
    const data = try api.getIn("/members", s(current, "id"));
    return .{ .project = current, .data = data };
}

fn inviteToken(value: []const u8) []const u8 {
    const trimmed = std.mem.trimEnd(u8, app.trim(value), "/");
    if (std.mem.findLast(u8, trimmed, "/")) |index| {
        return trimmed[index + 1 ..];
    }
    return trimmed;
}

fn personLine(name: []const u8, email: []const u8, label: []const u8) []const u8 {
    return app.print("{s} {s} {s}", .{ ui.bold(ui.padEnd(name, 24)), ui.padEnd(email, 32), ui.faint(label) });
}

pub fn listMembers(scope: Scope) !void {
    const fetched = try fetchMembers(scope);
    const data = fetched.data;
    if (ui.output(data)) {
        return;
    }
    const owner = json.get(data, "owner");
    ui.info(personLine(s(owner, "name"), s(owner, "email"), "owner"));
    for (json.list(data, "members")) |member| {
        ui.info(personLine(s(member, "name"), s(member, "email"), "member"));
    }
    for (json.list(data, "invites")) |invite| {
        var status = app.print("invited, expires {s}", .{s(invite, "expiresAt")});
        if (json.flag(invite, "expired")) {
            status = "invite expired";
        }
        ui.info(app.print("{s} {s} {s}", .{ ui.padEnd("", 24), ui.padEnd(s(invite, "email"), 32), ui.faint(status) }));
    }
}

pub fn inviteMember(email: []const u8, scope: Scope) !void {
    const current = try project.resolveProject(scope);
    const result = try api.call(.POST, "/members/invites", .{ .json = json.object(&.{.{ "email", json.str(email) }}) }, s(current, "id"));
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
    ui.info(app.print("Invite link: {s}", .{s(result, "url")}));
}

pub fn revokeInvite(email: []const u8, scope: Scope) !void {
    const fetched = try fetchMembers(scope);
    const wanted = app.lower(app.trim(email));
    var invite: ?json.Value = null;
    for (json.list(fetched.data, "invites")) |item| {
        if (app.eql(s(item, "email"), wanted)) {
            invite = item;
            break;
        }
    }
    const pending = invite orelse ui.fail(app.print("No pending invite for {s}.", .{email}));
    const result = try api.call(
        .DELETE,
        app.print("/members/invites/{s}", .{s(pending, "id")}),
        .empty,
        s(fetched.project, "id"),
    );
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}

pub fn removeMember(email: []const u8, scope: Scope, yes: bool) !void {
    const fetched = try fetchMembers(scope);
    const wanted = app.lower(app.trim(email));
    var member: ?json.Value = null;
    for (json.list(fetched.data, "members")) |item| {
        if (app.eql(app.lower(s(item, "email")), wanted)) {
            member = item;
            break;
        }
    }
    const removed = member orelse ui.fail(app.print("{s} is not a member of this project.", .{email}));
    ui.confirmed(yes, app.print("Removing {s} takes away their access to {s}.", .{ s(removed, "email"), s(fetched.project, "name") }));
    const result = try api.call(.DELETE, app.print("/members/{s}", .{s(removed, "id")}), .empty, s(fetched.project, "id"));
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}

pub fn leaveProject(scope: Scope, yes: bool) !void {
    const current = try project.resolveProject(scope);
    const me = try api.get("/auth/me");
    ui.confirmed(yes, app.print("Leaving {s} removes your access until the owner invites you again.", .{s(current, "name")}));
    const result = try api.call(
        .DELETE,
        app.print("/members/{s}", .{s(json.get(me, "user"), "id")}),
        .empty,
        s(current, "id"),
    );
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}

pub fn acceptInvite(token_or_url: []const u8) !void {
    const token = inviteToken(token_or_url);
    const result = try api.post(app.print("/invites/{s}/accept", .{token}));
    if (ui.output(result)) {
        return;
    }
    const slug = s(json.get(result, "project"), "slug");
    ui.success(s(result, "message"));
    ui.info(app.print("Use it with `--project {s}` or `rever link --project {s}`.", .{ slug, slug }));
}
