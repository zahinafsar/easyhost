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
    bucket: json.Value,
    used_bytes: json.Value,
    limit_bytes: json.Value,
};

fn findBucket(scope: Scope) !Found {
    const current = try project.resolveProject(scope);
    const project_id = s(current, "id");
    const data = try api.getIn("/storage/buckets", project_id);
    const buckets = json.list(data, "buckets");
    if (buckets.len == 0) {
        ui.fail("This project has no storage yet. Create it with `rever storage create <name>`.");
    }
    return .{
        .project_id = project_id,
        .bucket = buckets[0],
        .used_bytes = json.get(data, "usedBytes"),
        .limit_bytes = json.get(data, "limitBytes"),
    };
}

fn listObjects(project_id: []const u8, bucket_id: []const u8, prefix: []const u8) !json.Value {
    const pairs = [_][2][]const u8{.{ "prefix", prefix }};
    return api.getIn(app.print("/storage/buckets/{s}/objects?{s}", .{ bucket_id, api.query(&pairs) }), project_id);
}

fn printCredentials(bucket: json.Value) void {
    const s3 = json.get(bucket, "s3");
    ui.info(app.print("{s} {s}", .{ ui.bold(s(bucket, "name")), ui.faint(app.print("({s})", .{s(bucket, "minioName")})) }));
    ui.info(app.print("Public URL:        {s}/<key>", .{s(bucket, "baseUrl")}));
    ui.info(app.print("S3 endpoint:       {s}", .{s(s3, "endpoint")}));
    ui.info(app.print("Region:            {s}", .{s(s3, "region")}));
    ui.info(app.print("Bucket:            {s}", .{s(s3, "bucket")}));
    ui.info(app.print("Access key ID:     {s}", .{s(s3, "accessKeyId")}));
    ui.info(app.print("Secret access key: {s}", .{s(s3, "secretAccessKey")}));
    ui.dim("Use path-style addressing (forcePathStyle: true).");
}

pub fn storageInfo(scope: Scope) !void {
    const found = try findBucket(scope);
    const data = try listObjects(found.project_id, s(found.bucket, "id"), "");
    const detail = json.get(data, "bucket");
    if (ui.output(json.object(&.{
        .{ "bucket", detail },
        .{ "usedBytes", found.used_bytes },
        .{ "limitBytes", found.limit_bytes },
    }))) {
        return;
    }
    printCredentials(detail);
    ui.info(app.print("Used: {s} of {s}", .{
        ui.formatBytes(json.asFloat(found.used_bytes) orelse 0),
        ui.formatBytes(json.asFloat(found.limit_bytes) orelse 0),
    }));
}

pub fn createStorage(name: []const u8, scope: Scope) !void {
    const current = try project.resolveProject(scope);
    const data = try api.call(.POST, "/storage/buckets", .{ .json = json.object(&.{.{ "name", json.str(name) }}) }, s(current, "id"));
    const bucket = json.get(data, "bucket");
    if (ui.output(json.object(&.{.{ "bucket", bucket }}))) {
        return;
    }
    ui.success("Storage created");
    printCredentials(bucket);
}

pub fn rotateStorageKeys(scope: Scope) !void {
    const found = try findBucket(scope);
    const result = try api.call(
        .POST,
        app.print("/storage/buckets/{s}/rotate-keys", .{s(found.bucket, "id")}),
        .empty,
        found.project_id,
    );
    if (ui.output(result)) {
        return;
    }
    ui.success("Keys rotated. The old keys no longer work.");
    printCredentials(json.get(result, "bucket"));
}

pub fn listStorage(prefix: ?[]const u8, scope: Scope) !void {
    const found = try findBucket(scope);
    const data = try listObjects(found.project_id, s(found.bucket, "id"), prefix orelse "");
    const objects = json.list(data, "objects");
    if (ui.output(json.object(&.{.{ "objects", json.array(objects) }}))) {
        return;
    }
    if (objects.len == 0) {
        ui.info("No files.");
        return;
    }
    for (objects) |item| {
        if (json.flag(item, "isFolder")) {
            ui.info(ui.bold(s(item, "key")));
            continue;
        }
        ui.info(app.print("{s} {s}  {s}", .{
            ui.padEnd(s(item, "key"), 48),
            ui.padStart(ui.formatBytes(json.num(item, "size")), 10),
            ui.faint(s(item, "url")),
        }));
    }
}

pub fn uploadStorage(files: []const []const u8, prefix: ?[]const u8, scope: Scope) !void {
    const found = try findBucket(scope);
    var uploaded: std.ArrayList(json.Value) = .empty;
    for (files) |file| {
        const bytes = std.Io.Dir.cwd().readFileAlloc(app.io, file, app.arena, .unlimited) catch |failure| {
            ui.fail(app.print("Could not read {s}: {t}", .{ file, failure }));
        };
        var parts: std.ArrayList(api.Part) = .empty;
        parts.append(app.arena, .{ .name = "file", .content = bytes, .filename = std.fs.path.basename(file) }) catch app.outOfMemory();
        if (prefix) |folder| {
            if (folder.len > 0) {
                parts.append(app.arena, .{ .name = "prefix", .content = folder }) catch app.outOfMemory();
            }
        }
        const result = try api.call(
            .POST,
            app.print("/storage/buckets/{s}/objects", .{s(found.bucket, "id")}),
            .{ .form = parts.items },
            found.project_id,
        );
        ui.success(app.print("Uploaded {s}: {s}", .{ s(result, "key"), s(result, "url") }));
        uploaded.append(app.arena, result) catch app.outOfMemory();
    }
    _ = ui.output(json.object(&.{.{ "uploaded", json.array(uploaded.items) }}));
}

pub fn downloadStorage(key: []const u8, destination: ?[]const u8, scope: Scope) !void {
    const found = try findBucket(scope);
    const url = app.print("{s}/{s}", .{ s(found.bucket, "baseUrl"), api.encodeUri(key) });
    const response = api.download(url) catch {
        ui.fail(app.print("Could not download {s}.", .{key}));
    };
    if (response.status < 200 or response.status >= 300) {
        ui.fail(app.print("Could not download {s} (status {d}).", .{ key, response.status }));
    }
    var target: []const u8 = undefined;
    if (destination) |given| {
        target = given;
    } else {
        target = std.fs.path.basename(key);
        if (target.len == 0) {
            target = key;
        }
    }
    try std.Io.Dir.cwd().writeFile(app.io, .{ .sub_path = target, .data = response.body });
    if (ui.output(json.object(&.{ .{ "key", json.str(key) }, .{ "path", json.str(target) } }))) {
        return;
    }
    ui.success(app.print("Saved {s} to {s}", .{ key, target }));
}

pub fn removeStorageObject(key: []const u8, scope: Scope) !void {
    const found = try findBucket(scope);
    const pairs = [_][2][]const u8{.{ "key", key }};
    const result = try api.call(
        .DELETE,
        app.print("/storage/buckets/{s}/objects?{s}", .{ s(found.bucket, "id"), api.query(&pairs) }),
        .empty,
        found.project_id,
    );
    if (ui.output(result)) {
        return;
    }
    ui.success(app.print("Deleted {s}", .{key}));
}

pub fn deleteStorage(scope: Scope, yes: bool) !void {
    const found = try findBucket(scope);
    ui.confirmed(yes, app.print("Deleting storage {s} removes every file in it.", .{s(found.bucket, "name")}));
    const result = try api.call(
        .DELETE,
        app.print("/storage/buckets/{s}", .{s(found.bucket, "id")}),
        .empty,
        found.project_id,
    );
    if (ui.output(result)) {
        return;
    }
    ui.success("Storage deleted");
}
