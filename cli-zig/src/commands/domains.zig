const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const project = @import("../project.zig");

const s = json.s;
const Scope = project.Scope;

fn findDomain(domains: []const json.Value, hostname: []const u8) json.Value {
    const wanted = app.lower(hostname);
    for (domains) |item| {
        if (app.eql(s(item, "hostname"), wanted)) {
            return item;
        }
    }
    ui.fail(app.print("{s} is not connected to this project. See `rever domains list`.", .{hostname}));
}

pub fn listDomains(scope: Scope) !void {
    const detail = try project.resolveAppDetail(scope);
    const domains = json.list(detail, "domains");
    const target = json.get(detail, "dnsTarget");
    if (ui.output(json.object(&.{ .{ "domains", json.array(domains) }, .{ "dnsTarget", target } }))) {
        return;
    }
    if (domains.len == 0) {
        ui.info("No custom domains yet. Add one with `rever domains add <hostname>`.");
    }
    for (domains) |item| {
        ui.info(app.print("{s} {s}", .{ ui.bold(ui.padEnd(s(item, "hostname"), 32)), s(item, "status") }));
        if (json.opt(item, "error")) |problem| {
            if (problem.len > 0) {
                ui.warn(app.print("  {s}", .{problem}));
            }
        }
    }
    ui.dim(app.print(
        "\nDNS: CNAME to {s}, or for a root domain an A record to {s}.",
        .{ s(target, "cname"), s(target, "ip") },
    ));
}

pub fn addDomain(hostname: []const u8, scope: Scope) !void {
    const detail = try project.resolveAppDetail(scope);
    const target = json.get(detail, "dnsTarget");
    const data = try api.send(
        .POST,
        app.print("/apps/{s}/domains", .{s(json.get(detail, "app"), "id")}),
        json.object(&.{.{ "hostname", json.str(hostname) }}),
    );
    const domain = json.get(data, "domain");
    if (ui.output(json.object(&.{ .{ "domain", domain }, .{ "dnsTarget", target } }))) {
        return;
    }
    const name = s(domain, "hostname");
    ui.success(app.print("Added {s}.", .{name}));
    ui.info(app.print("Create a CNAME record for {s} pointing to {s}", .{ name, s(target, "cname") }));
    ui.info(app.print(
        "(for a root domain, an A record pointing to {s}), then run `rever domains verify {s}`.",
        .{ s(target, "ip"), name },
    ));
}

pub fn verifyDomain(hostname: []const u8, scope: Scope) !void {
    const detail = try project.resolveAppDetail(scope);
    const domain = findDomain(json.list(detail, "domains"), hostname);
    const result = try api.post(app.print("/apps/{s}/domains/{s}/verify", .{ s(json.get(detail, "app"), "id"), s(domain, "id") }));
    if (ui.output(result)) {
        return;
    }
    const verified = json.get(result, "domain");
    ui.success(app.print("{s} is {s}", .{ s(verified, "hostname"), app.lower(s(verified, "status")) }));
}

pub fn removeDomain(hostname: []const u8, scope: Scope) !void {
    const detail = try project.resolveAppDetail(scope);
    const domain = findDomain(json.list(detail, "domains"), hostname);
    const result = try api.delete(app.print("/apps/{s}/domains/{s}", .{ s(json.get(detail, "app"), "id"), s(domain, "id") }));
    if (ui.output(result)) {
        return;
    }
    ui.success(app.print("Removed {s}", .{s(domain, "hostname")}));
}
