const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const config = @import("../config.zig");

const s = json.s;

fn apiUrlFrom(given: ?[]const u8) ![]const u8 {
    var url: []const u8 = undefined;
    if (given) |value| {
        url = value;
    } else {
        url = (try config.readConfig()).api_url;
    }
    if (std.mem.endsWith(u8, url, "/")) {
        url = url[0 .. url.len - 1];
    }
    return url;
}

fn askEmail() ![]const u8 {
    return ui.askInput("Email", null, false);
}

fn askSecret() ![]const u8 {
    return ui.askPassword("Password");
}

fn isVerified(user: json.Value) bool {
    return json.flag(user, "verified");
}

fn saveSession(api_url: []const u8, token: []const u8, user: json.Value, message: []const u8) !void {
    try config.writeConfig(api_url, token);
    if (ui.output(json.object(&.{ .{ "user", user }, .{ "token", json.str(token) } }))) {
        return;
    }
    ui.success(app.print("{s} {s} <{s}>", .{ message, s(user, "name"), s(user, "email") }));
    if (!isVerified(user) and !ui.isInteractive()) {
        ui.warn("Verify your email before using Reverhost: run `rever verify <code>` with the 6-digit code we emailed you.");
    }
}

fn askForCode(user: json.Value) !void {
    if (isVerified(user) or !ui.isInteractive()) {
        return;
    }
    ui.info(app.print(
        "We emailed a 6-digit code to {s}. Enter it to finish (press Enter to skip for now).",
        .{s(user, "email")},
    ));
    while (true) {
        const code = app.trim(try ui.askInput("Verification code", null, true));
        if (code.len == 0) {
            ui.warn("Skipped. Run `rever verify <code>` before using other commands.");
            return;
        }
        const result = api.send(.POST, "/auth/verify-email", json.object(&.{.{ "code", json.str(code) }})) catch |failure| {
            if (failure == error.Cli) {
                ui.err(app.error_message);
                continue;
            }
            return failure;
        };
        ui.success(s(result, "message"));
        return;
    }
}

fn startSession(pathname: []const u8, body: json.Value, api_url: []const u8, message: []const u8) !void {
    const data = try api.send(.POST, pathname, body);
    const user = json.get(data, "user");
    try saveSession(api_url, s(data, "token"), user, message);
    try askForCode(user);
}

pub fn register(name: ?[]const u8, email: ?[]const u8, password: ?[]const u8, api_option: ?[]const u8) !void {
    const api_url = try apiUrlFrom(api_option);
    try config.writeConfig(api_url, null);
    const full_name = ui.required(name, "--name") orelse try ui.askInput("Name", null, false);
    const address = ui.required(email, "--email") orelse try askEmail();
    const secret = ui.required(password, "--password") orelse try askSecret();
    try startSession(
        "/auth/register",
        json.object(&.{ .{ "name", json.str(full_name) }, .{ "email", json.str(address) }, .{ "password", json.str(secret) } }),
        api_url,
        "Account created for",
    );
}

pub fn login(email: ?[]const u8, password: ?[]const u8, api_option: ?[]const u8) !void {
    const api_url = try apiUrlFrom(api_option);
    try config.writeConfig(api_url, null);
    const address = ui.required(email, "--email") orelse try askEmail();
    const secret = ui.required(password, "--password") orelse try askSecret();
    try startSession(
        "/auth/login",
        json.object(&.{ .{ "email", json.str(address) }, .{ "password", json.str(secret) } }),
        api_url,
        "Logged in as",
    );
}

pub fn logout() !void {
    try config.clearConfig();
    if (ui.output(json.object(&.{.{ "loggedOut", json.boolean(true) }}))) {
        return;
    }
    ui.success("Logged out");
}

pub fn whoami() !void {
    const data = try api.get("/auth/me");
    const user = json.get(data, "user");
    const api_url = (try config.readConfig()).api_url;
    if (ui.output(json.object(&.{ .{ "user", user }, .{ "apiUrl", json.str(api_url) } }))) {
        return;
    }
    ui.info(app.print("{s} <{s}>", .{ s(user, "name"), s(user, "email") }));
    if (!isVerified(user)) {
        ui.warn("Email not verified. Run `rever verify <code>`.");
    }
    ui.dim(api_url);
}

pub fn verify(code: []const u8) !void {
    const result = try api.send(.POST, "/auth/verify-email", json.object(&.{.{ "code", json.str(code) }}));
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}

pub fn resendVerification() !void {
    const result = try api.post("/auth/resend-verification");
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}

pub fn forgotPassword(email: ?[]const u8) !void {
    const address = ui.required(email, "--email") orelse try askEmail();
    const result = try api.send(.POST, "/auth/forgot-password", json.object(&.{.{ "email", json.str(address) }}));
    if (ui.output(result)) {
        return;
    }
    ui.success(s(result, "message"));
}
