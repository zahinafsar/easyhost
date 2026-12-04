const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");

const s = json.s;

fn statusLabel(value: []const u8) []const u8 {
    const lowered = app.lower(value);
    const index = std.mem.findScalar(u8, lowered, '_') orelse return lowered;
    const copy = app.arena.dupe(u8, lowered) catch app.outOfMemory();
    copy[index] = ' ';
    return copy;
}

pub fn showBilling() !void {
    const overview = try api.get("/billing");
    if (ui.output(overview)) {
        return;
    }
    const plan = json.get(overview, "plan");
    const subscription = json.get(overview, "subscription");
    ui.info(app.print("{s}     {s} (${s}/mo)", .{ ui.bold("Plan"), s(plan, "name"), s(plan, "price") }));
    if (json.isObject(subscription)) {
        ui.info(app.print("{s}   {s}", .{ ui.bold("Status"), statusLabel(s(subscription, "status")) }));
    }
    if (json.opt(subscription, "renewsAt")) |renews| {
        var date = renews;
        if (renews.len >= 10) {
            date = renews[0..10];
        }
        ui.info(app.print("{s}   {s}", .{ ui.bold("Renews"), date }));
    }
    ui.info(app.print("{s}   {s}", .{ ui.bold("Tokens"), s(overview, "tokenBalance") }));
    const projects = json.list(overview, "projects");
    ui.info(app.print("{s} {d} / {s}", .{ ui.bold("Projects"), projects.len, s(plan, "projects") }));
    for (projects) |item| {
        const usage = json.get(item, "usage");
        var paused: []const u8 = "";
        if (!json.flag(item, "allowed")) {
            paused = ui.red(" paused");
        }
        ui.info(app.print("  {s} apps {s}/{s}  db {s}/{s}  storage {s}/{s}{s}", .{
            ui.padEnd(s(item, "slug"), 40),
            s(usage, "apps"),
            s(plan, "apps"),
            ui.formatBytes(json.num(usage, "dbBytes")),
            ui.formatBytes(json.num(plan, "dbBytes")),
            ui.formatBytes(json.num(usage, "storageBytes")),
            ui.formatBytes(json.num(plan, "storageBytes")),
            paused,
        }));
    }
    if (app.eql(s(plan, "id"), "FREE")) {
        const pro = json.get(json.get(overview, "plans"), "pro");
        ui.info(app.print("Upgrade to Pro (${s}/mo, {s} projects) with `rever billing upgrade`.", .{ s(pro, "price"), s(pro, "projects") }));
    }
}

pub fn upgradeBilling() !void {
    const data = try api.post("/billing/checkout");
    const url = s(data, "url");
    if (ui.output(json.object(&.{.{ "url", json.str(url) }}))) {
        return;
    }
    ui.info(app.print("Finish checkout in your browser: {s}", .{url}));
}

pub fn buyTokens(amount: []const u8) !void {
    const tokens = std.fmt.parseInt(i64, app.trim(amount), 10) catch {
        ui.fail("Tokens must be a whole number");
    };
    const data = try api.send(.POST, "/tokens/checkout", json.object(&.{.{ "tokens", json.integer(tokens) }}));
    const url = s(data, "url");
    if (ui.output(json.object(&.{ .{ "url", json.str(url) }, .{ "purchaseId", json.get(data, "purchaseId") } }))) {
        return;
    }
    ui.info(app.print("Finish checkout in your browser: {s}", .{url}));
}

pub fn cancelBilling() !void {
    const result = try api.post("/billing/cancel");
    if (ui.output(result)) {
        return;
    }
    ui.info("Pro is cancelled and stays active until the end of the billing period.");
}

pub fn resumeBilling() !void {
    const result = try api.post("/billing/resume");
    if (ui.output(result)) {
        return;
    }
    ui.info("Pro is active again and will renew.");
}

pub fn billingPortal() !void {
    const data = try api.get("/billing/portal");
    const url = s(data, "url");
    if (ui.output(json.object(&.{.{ "url", json.str(url) }}))) {
        return;
    }
    ui.info(app.print("Manage billing: {s}", .{url}));
}
