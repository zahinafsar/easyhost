const std = @import("std");
const app = @import("../app.zig");
const api = @import("../api.zig");
const json = @import("../json.zig");
const ui = @import("../ui.zig");
const project = @import("../project.zig");
const build_settings = @import("build_settings.zig");

const s = json.s;
const Scope = project.Scope;
const Dir = std.Io.Dir;

const ignored_dirs = [_][]const u8{
    "node_modules",
    ".next",
    ".git",
    ".vercel",
    ".turbo",
    ".swc",
    "__pycache__",
    ".venv",
    "venv",
    ".pytest_cache",
    ".mypy_cache",
    "target",
    "zig-out",
    ".zig-cache",
    "zig-cache",
};

const ignored_files = [_][]const u8{ ".DS_Store", ".reverhost.json" };

const step_order = [_][]const u8{ "QUEUED", "PREPARING", "INSTALLING", "BUILDING", "STARTING", "ROUTING", "DONE" };

const deterministic_mtime: u64 = 1153704088;

const spinner_frames = [_][]const u8{ "⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏" };

const StepLabels = struct {
    active: []const u8,
    done: []const u8,
};

fn stepLabels(step: []const u8) StepLabels {
    if (app.eql(step, "QUEUED")) {
        return .{ .active = "Waiting in queue", .done = "Waited in queue" };
    }
    if (app.eql(step, "PREPARING")) {
        return .{ .active = "Preparing environment", .done = "Prepared environment" };
    }
    if (app.eql(step, "INSTALLING")) {
        return .{ .active = "Installing dependencies", .done = "Installed dependencies" };
    }
    if (app.eql(step, "BUILDING")) {
        return .{ .active = "Building app", .done = "Built app" };
    }
    if (app.eql(step, "STARTING")) {
        return .{ .active = "Starting app", .done = "Started app" };
    }
    if (app.eql(step, "ROUTING")) {
        return .{ .active = "Going live", .done = "Routed traffic" };
    }
    return .{ .active = "Working", .done = "Done" };
}

fn isListed(items: []const []const u8, name: []const u8) bool {
    for (items) |item| {
        if (app.eql(item, name)) {
            return true;
        }
    }
    return false;
}

fn isIgnored(name: []const u8) bool {
    if (isListed(&ignored_dirs, name)) {
        return true;
    }
    if (isListed(&ignored_files, name) or std.mem.endsWith(u8, name, ".tsbuildinfo")) {
        return true;
    }
    return std.mem.startsWith(u8, name, ".env") and !app.eql(name, ".env.example");
}

const Entry = struct {
    name: []const u8,
    kind: std.Io.File.Kind,
};

fn entryLessThan(_: void, left: Entry, right: Entry) bool {
    return std.mem.lessThan(u8, left.name, right.name);
}

fn fileMode(sub_path: []const u8) u32 {
    if (comptime Dir.Permissions.has_executable_bit) {
        const stat = Dir.cwd().statFile(app.io, sub_path, .{}) catch return 0o644;
        if (stat.permissions.toMode() & 0o100 != 0) {
            return 0o755;
        }
        return 0o644;
    } else {
        return 0o644;
    }
}

fn addDir(archive: *std.tar.Writer, relative: []const u8) anyerror!void {
    var path: []const u8 = ".";
    if (relative.len > 0) {
        path = relative;
    }
    var dir = try Dir.cwd().openDir(app.io, path, .{ .iterate = true });
    defer dir.close(app.io);
    var entries: std.ArrayList(Entry) = .empty;
    var iterator = dir.iterate();
    while (try iterator.next(app.io)) |entry| {
        entries.append(app.arena, .{ .name = app.dupe(entry.name), .kind = entry.kind }) catch app.outOfMemory();
    }
    std.mem.sort(Entry, entries.items, {}, entryLessThan);
    for (entries.items) |entry| {
        if (isIgnored(entry.name)) {
            continue;
        }
        var sub_path = entry.name;
        if (relative.len > 0) {
            sub_path = app.print("{s}/{s}", .{ relative, entry.name });
        }
        var kind = entry.kind;
        if (kind == .unknown) {
            const stat = try Dir.cwd().statFile(app.io, sub_path, .{ .follow_symlinks = false });
            kind = stat.kind;
        }
        switch (kind) {
            .directory => {
                try archive.writeDir(sub_path, .{ .mode = 0o755, .mtime = deterministic_mtime });
                try addDir(archive, sub_path);
            },
            .file => {
                const content = try Dir.cwd().readFileAlloc(app.io, sub_path, app.gpa, .unlimited);
                defer app.gpa.free(content);
                try archive.writeFileBytes(sub_path, content, .{ .mode = fileMode(sub_path), .mtime = deterministic_mtime });
            },
            .sym_link => {
                var buffer: [Dir.max_path_bytes]u8 = undefined;
                const length = try Dir.cwd().readLink(app.io, sub_path, &buffer);
                try archive.writeLink(sub_path, buffer[0..length], .{ .mode = 0o777, .mtime = deterministic_mtime });
            },
            else => {},
        }
    }
}

fn packSource() ![]u8 {
    var out: std.Io.Writer.Allocating = try .initCapacity(app.gpa, 1 << 20);
    errdefer out.deinit();
    const window = try app.arena.alloc(u8, std.compress.flate.max_window_len);
    const compressor = try app.arena.create(std.compress.flate.Compress);
    compressor.* = try .init(&out.writer, window, .gzip, .default);
    var archive: std.tar.Writer = .{ .underlying_writer = &compressor.writer };
    try addDir(&archive, "");
    try archive.finishPedantically();
    try compressor.finish();
    return out.toOwnedSlice();
}

fn now() std.Io.Timestamp {
    return std.Io.Timestamp.now(app.io, .awake);
}

fn seconds(since: std.Io.Timestamp) []const u8 {
    const elapsed = since.untilNow(app.io, .awake).toMilliseconds();
    return app.print("{d}s", .{@divTrunc(elapsed + 500, 1000)});
}

fn persist(symbol: []const u8, style: ui.Style, text: []const u8) void {
    ui.writeStderr(app.print("{s} {s}\n", .{ ui.paintStderr(symbol, style), text }));
}

fn persistSuccess(text: []const u8) void {
    persist("✔", .green, text);
}

const Spinner = struct {
    text: [512]u8 = undefined,
    length: usize = 0,
    mutex: std.Io.Mutex = .init,
    stop: std.atomic.Value(bool) = .init(false),
    thread: ?std.Thread = null,

    fn start(message: []const u8) *Spinner {
        const spinner = app.arena.create(Spinner) catch app.outOfMemory();
        spinner.* = .{};
        spinner.setText(message);
        if (ui.stderrIsTty()) {
            spinner.thread = std.Thread.spawn(.{}, spin, .{spinner}) catch null;
        }
        return spinner;
    }

    fn setText(self: *Spinner, message: []const u8) void {
        self.mutex.lockUncancelable(app.io);
        defer self.mutex.unlock(app.io);
        const size = @min(message.len, self.text.len);
        @memcpy(self.text[0..size], message[0..size]);
        self.length = size;
    }

    fn spin(self: *Spinner) void {
        var frame: usize = 0;
        var line: [1024]u8 = undefined;
        while (!self.stop.load(.acquire)) {
            var color_start: []const u8 = "";
            var color_end: []const u8 = "";
            if (ui.stderrColor()) {
                color_start = "\x1b[36m";
                color_end = "\x1b[0m";
            }
            self.mutex.lockUncancelable(app.io);
            const rendered = std.fmt.bufPrint(&line, "\r\x1b[2K{s}{s}{s} {s}", .{
                color_start,
                spinner_frames[frame % spinner_frames.len],
                color_end,
                self.text[0..self.length],
            }) catch "";
            self.mutex.unlock(app.io);
            ui.writeStderr(rendered);
            frame += 1;
            app.io.sleep(.fromMilliseconds(80), .awake) catch {};
        }
    }

    fn clear(self: *Spinner) void {
        if (self.thread) |thread| {
            self.stop.store(true, .release);
            thread.join();
            self.thread = null;
            ui.writeStderr("\r\x1b[2K");
        }
    }

    fn succeed(self: *Spinner, message: []const u8) void {
        self.clear();
        persistSuccess(message);
    }

    fn fail(self: *Spinner, message: []const u8) void {
        self.clear();
        persist("✖", .red, message);
    }

    fn warn(self: *Spinner, message: []const u8) void {
        self.clear();
        persist("⚠", .yellow, message);
    }
};

fn isDigits(value: []const u8) bool {
    if (value.len == 0) {
        return false;
    }
    for (value) |byte| {
        if (!std.ascii.isDigit(byte)) {
            return false;
        }
    }
    return true;
}

fn isNoise(line: []const u8) bool {
    if (std.mem.startsWith(u8, line, " ---> ") or std.mem.startsWith(u8, line, "Removed intermediate")) {
        return true;
    }
    if (std.mem.startsWith(u8, line, "npm notice") or std.mem.startsWith(u8, line, "npm warn") or std.mem.find(u8, line, "returned a non-zero code") != null) {
        return true;
    }
    const rest = std.mem.cutPrefix(u8, line, "Step ") orelse return false;
    const counts, _ = std.mem.cut(u8, rest, " : ") orelse return false;
    const current, const total = std.mem.cutScalar(u8, counts, '/') orelse return false;
    return isDigits(current) and isDigits(total);
}

fn errorTail(text: []const u8, count: usize) []const u8 {
    var kept: std.ArrayList([]const u8) = .empty;
    var lines = std.mem.splitScalar(u8, text, '\n');
    while (lines.next()) |line| {
        if (app.trim(line).len == 0 or isNoise(line)) {
            continue;
        }
        kept.append(app.arena, line) catch app.outOfMemory();
    }
    var start: usize = 0;
    if (kept.items.len > count) {
        start = kept.items.len - count;
    }
    return std.mem.join(app.arena, "\n", kept.items[start..]) catch app.outOfMemory();
}

fn queueLabel(position: json.Value) []const u8 {
    const active = stepLabels("QUEUED").active;
    if (json.asUint(position)) |ahead| {
        if (ahead > 0) {
            return app.print("{s} ({d} ahead)", .{ active, ahead });
        }
    }
    return active;
}

const FollowResult = enum { live, failed, superseded };

fn finishStep(spinner: ?*Spinner, step: ?[]const u8, started: std.Io.Timestamp) void {
    const active = spinner orelse return;
    const name = step orelse return;
    if (!app.eql(name, "DONE")) {
        active.succeed(app.print("{s} {s}", .{ stepLabels(name).done, ui.paintStderr(seconds(started), .dim) }));
    }
}

fn writeLog(chunk: []const u8) void {
    if (ui.json_mode) {
        ui.writeStderr(ui.paintStderr(chunk, .dim));
        return;
    }
    ui.writeStdout(ui.paintStdout(chunk, .dim));
}

fn stepIndex(name: []const u8) ?usize {
    for (step_order, 0..) |item, index| {
        if (app.eql(item, name)) {
            return index;
        }
    }
    return null;
}

fn followDeployment(app_id: []const u8, deployment_id: []const u8, verbose: bool) !FollowResult {
    var printed: usize = 0;
    var step: ?[]const u8 = null;
    var step_started = now();
    var spinner: ?*Spinner = null;

    while (true) {
        const data = try api.get(app.print("/apps/{s}/deployments/{s}", .{ app_id, deployment_id }));
        const deployment = json.get(data, "deployment");
        const text = s(deployment, "log");
        const status = s(deployment, "status");
        const current = s(deployment, "step");

        if (verbose and text.len > printed) {
            writeLog(text[printed..]);
            printed = text.len;
        }

        if (app.eql(status, "SUPERSEDED")) {
            if (spinner) |active| {
                active.warn("Replaced by a newer deploy");
            }
            return .superseded;
        }

        if (app.eql(status, "FAILED")) {
            if (spinner) |active| {
                if (step) |name| {
                    if (!app.eql(name, "DONE")) {
                        active.fail(stepLabels(name).active);
                    }
                }
            }
            if (!verbose) {
                ui.info(app.print("\n{s}\n", .{ui.faint(errorTail(text, 25))}));
            }
            return .failed;
        }

        var changed = true;
        if (step) |name| {
            changed = !app.eql(name, current);
        }
        if (!verbose and changed) {
            finishStep(spinner, step, step_started);
            if (step) |previous| {
                const from = stepIndex(previous);
                const to = stepIndex(current);
                if (from != null and to != null and to.? > from.? + 1) {
                    for (step_order[from.? + 1 .. to.?]) |item| {
                        if (!app.eql(item, "DONE")) {
                            persistSuccess(stepLabels(item).done);
                        }
                    }
                }
            }
            step = current;
            step_started = now();
            spinner = null;
            if (!app.eql(current, "DONE")) {
                spinner = Spinner.start(stepLabels(current).active);
            }
        }

        if (spinner) |active| {
            if (app.eql(status, "QUEUED")) {
                active.setText(queueLabel(json.get(deployment, "queuePosition")));
            }
        }

        if (app.eql(status, "RUNNING")) {
            finishStep(spinner, step, step_started);
            return .live;
        }

        app.io.sleep(.fromMilliseconds(1500), .awake) catch {};
    }
}

fn warnMissingEnv(found: json.Value) void {
    if (json.objectOf(found, "env").count() > 0) {
        return;
    }
    Dir.cwd().access(app.io, ".env", .{}) catch return;
    ui.warn(".env files are not uploaded. Set variables with `rever env set KEY=VALUE` and redeploy.");
}

fn finish(found: json.Value, deployment_id: []const u8, url: []const u8, result: FollowResult, check_env: bool) void {
    if (result == .superseded) {
        if (ui.output(json.object(&.{ .{ "deploymentId", json.str(deployment_id) }, .{ "status", json.str("SUPERSEDED") } }))) {
            return;
        }
        ui.warn("A newer deploy for this project was queued, so this one was skipped.");
        return;
    }
    if (result == .failed) {
        if (check_env) {
            warnMissingEnv(found);
        }
        ui.fail(app.print(
            "Deployment {s} failed. See the full build log with `rever deployments log {s}`.",
            .{ deployment_id, deployment_id },
        ));
    }
    if (ui.output(json.object(&.{
        .{ "deploymentId", json.str(deployment_id) },
        .{ "status", json.str("RUNNING") },
        .{ "url", json.str(url) },
    }))) {
        return;
    }
    ui.success(app.print("\nLive at {s}", .{ui.bold(url)}));
}

pub fn deploy(scope: Scope, verbose: bool) !void {
    const found = try build_settings.ensureDockerfile(try project.resolveApp(scope, true));
    const app_id = s(found, "id");
    ui.info(app.print("\nDeploying {s}\n", .{ui.bold(s(found, "name"))}));

    const packing = Spinner.start("Packaging source");
    const packing_started = now();
    const archive = packSource() catch |failure| {
        packing.fail("Packaging source");
        return failure;
    };
    defer app.gpa.free(archive);
    packing.succeed(app.print("Packaged source {s}", .{ui.paintStderr(seconds(packing_started), .dim)}));

    const uploading = Spinner.start("Uploading");
    const uploading_started = now();
    const size = app.print("{d:.1} MB", .{@as(f64, @floatFromInt(archive.len)) / 1024.0 / 1024.0});
    const parts = [_]api.Part{.{ .name = "file", .content = archive, .filename = "app.tgz" }};
    const data = api.call(.POST, app.print("/apps/{s}/deploy", .{app_id}), .{ .form = &parts }, null) catch |failure| {
        uploading.fail("Uploading");
        return failure;
    };
    uploading.succeed(app.print("Uploaded {s} {s}", .{ size, ui.paintStderr(seconds(uploading_started), .dim) }));

    const deployment_id = s(json.get(data, "deployment"), "id");
    const result = try followDeployment(app_id, deployment_id, verbose);
    finish(found, deployment_id, s(data, "url"), result, true);
}

pub fn redeploy(scope: Scope, verbose: bool) !void {
    const found = try project.resolveApp(scope, false);
    const app_id = s(found, "id");
    ui.info(app.print("\nRedeploying {s}\n", .{ui.bold(s(found, "name"))}));

    const queueing = Spinner.start("Queueing redeploy");
    const queueing_started = now();
    const data = api.post(app.print("/apps/{s}/redeploy", .{app_id})) catch |failure| {
        queueing.fail("Queueing redeploy");
        return failure;
    };
    queueing.succeed(app.print("Queued redeploy {s}", .{ui.paintStderr(seconds(queueing_started), .dim)}));

    const deployment_id = s(json.get(data, "deployment"), "id");
    const result = try followDeployment(app_id, deployment_id, verbose);
    finish(found, deployment_id, s(data, "url"), result, false);
}

pub fn listDeployments(scope: Scope) !void {
    const detail = try project.resolveAppDetail(scope);
    const deployments = json.list(detail, "deployments");
    if (ui.output(json.object(&.{.{ "deployments", json.array(deployments) }}))) {
        return;
    }
    if (deployments.len == 0) {
        ui.info("No deployments yet. Run `rever deploy`.");
        return;
    }
    for (deployments) |deployment| {
        ui.info(app.print("{s}  {s} {s}", .{
            s(deployment, "id"),
            ui.padEnd(s(deployment, "status"), 10),
            ui.faint(s(deployment, "createdAt")),
        }));
    }
}

pub fn deploymentLog(deployment_id: ?[]const u8, scope: Scope) !void {
    const detail = try project.resolveAppDetail(scope);
    const deployments = json.list(detail, "deployments");
    var id: []const u8 = undefined;
    if (deployment_id) |given| {
        id = given;
    } else if (deployments.len > 0) {
        id = s(deployments[0], "id");
    } else {
        ui.fail("No deployments yet. Run `rever deploy`.");
    }
    const data = try api.get(app.print("/apps/{s}/deployments/{s}", .{ s(json.get(detail, "app"), "id"), id }));
    const deployment = json.get(data, "deployment");
    if (ui.output(json.object(&.{.{ "deployment", deployment }}))) {
        return;
    }
    ui.dim(app.print("{s} {s}", .{ s(deployment, "id"), s(deployment, "status") }));
    const log = s(deployment, "log");
    if (log.len == 0) {
        ui.raw("No build log yet.\n");
    } else {
        ui.raw(log);
    }
}
