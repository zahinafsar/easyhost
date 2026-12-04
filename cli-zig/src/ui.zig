const std = @import("std");
const builtin = @import("builtin");
const app = @import("app.zig");
const json = @import("json.zig");

const File = std.Io.File;
const is_windows = builtin.os.tag == .windows;

pub var json_mode = false;

var stdin_tty = false;
var stdout_tty = false;
var stderr_tty = false;
var stdout_color = false;
var stderr_color = false;

pub const Choice = struct {
    label: []const u8,
    value: []const u8,
};

pub const Style = enum { plain, bold, dim, red, green, yellow, cyan };

pub fn init() void {
    stdin_tty = File.stdin().isTty(app.io) catch false;
    stdout_tty = File.stdout().isTty(app.io) catch false;
    stderr_tty = File.stderr().isTty(app.io) catch false;
    stdout_color = colorAllowed(File.stdout(), stdout_tty);
    stderr_color = colorAllowed(File.stderr(), stderr_tty);
}

fn colorAllowed(file: File, tty: bool) bool {
    if (app.env("CLICOLOR_FORCE")) |force| {
        if (force.len > 0 and !app.eql(force, "0")) {
            return true;
        }
    }
    if (app.env("NO_COLOR")) |value| {
        if (value.len > 0) {
            return false;
        }
    }
    if (app.env("CLICOLOR")) |value| {
        if (app.eql(value, "0")) {
            return false;
        }
    }
    if (!tty) {
        return false;
    }
    if (app.env("TERM")) |term| {
        if (app.eql(term, "dumb")) {
            return false;
        }
    }
    if (is_windows) {
        file.enableAnsiEscapeCodes(app.io) catch return false;
    }
    return true;
}

pub fn stderrIsTty() bool {
    return stderr_tty;
}

pub fn stderrColor() bool {
    return stderr_color;
}

fn code(style: Style) []const u8 {
    switch (style) {
        .plain => return "",
        .bold => return "\x1b[1m",
        .dim => return "\x1b[2m",
        .red => return "\x1b[31m",
        .green => return "\x1b[32m",
        .yellow => return "\x1b[33m",
        .cyan => return "\x1b[36m",
    }
}

fn paint(text: []const u8, style: Style, enabled: bool) []const u8 {
    if (!enabled or style == .plain) {
        return text;
    }
    return app.print("{s}{s}\x1b[0m", .{ code(style), text });
}

pub fn paintStdout(text: []const u8, style: Style) []const u8 {
    return paint(text, style, stdout_color);
}

pub fn paintStderr(text: []const u8, style: Style) []const u8 {
    return paint(text, style, stderr_color);
}

pub fn writeStdout(bytes: []const u8) void {
    File.stdout().writeStreamingAll(app.io, bytes) catch {};
}

pub fn writeStderr(bytes: []const u8) void {
    File.stderr().writeStreamingAll(app.io, bytes) catch {};
}

fn writeStyled(message: []const u8, style: Style) void {
    if (json_mode) {
        writeStderr(app.print("{s}\n", .{paintStderr(message, style)}));
        return;
    }
    writeStdout(app.print("{s}\n", .{paintStdout(message, style)}));
}

pub fn info(message: []const u8) void {
    writeStyled(message, .plain);
}

pub fn success(message: []const u8) void {
    writeStyled(message, .green);
}

pub fn warn(message: []const u8) void {
    writeStyled(message, .yellow);
}

pub fn dim(message: []const u8) void {
    writeStyled(message, .dim);
}

pub fn err(message: []const u8) void {
    writeStderr(app.print("{s}\n", .{paintStderr(message, .red)}));
}

pub fn bold(text: []const u8) []const u8 {
    return paintStdout(text, .bold);
}

pub fn faint(text: []const u8) []const u8 {
    return paintStdout(text, .dim);
}

pub fn red(text: []const u8) []const u8 {
    return paintStdout(text, .red);
}

pub fn raw(text: []const u8) void {
    writeStdout(text);
}

pub fn fail(message: []const u8) noreturn {
    if (json_mode) {
        const body = json.stringify(json.object(&.{.{ "error", json.str(message) }}), false);
        writeStdout(app.print("{s}\n", .{body}));
    } else {
        err(message);
    }
    std.process.exit(1);
}

pub fn output(data: json.Value) bool {
    if (!json_mode) {
        return false;
    }
    writeStdout(app.print("{s}\n", .{json.stringify(data, true)}));
    return true;
}

pub fn isInteractive() bool {
    return stdin_tty and stdout_tty and !json_mode;
}

pub fn required(value: ?[]const u8, flag: []const u8) ?[]const u8 {
    if (value) |given| {
        return given;
    }
    if (!isInteractive()) {
        fail(app.print("Missing {s}.", .{flag}));
    }
    return null;
}

pub fn confirmed(yes: bool, warning: []const u8) void {
    if (!yes) {
        fail(app.print("{s} This cannot be undone. Rerun with --yes to confirm.", .{warning}));
    }
}

pub fn width(text: []const u8) usize {
    return std.unicode.utf8CountCodepoints(text) catch text.len;
}

fn repeat(text: []const u8, count: usize) []const u8 {
    var out: std.ArrayList(u8) = .empty;
    var index: usize = 0;
    while (index < count) : (index += 1) {
        out.appendSlice(app.arena, text) catch app.outOfMemory();
    }
    return out.items;
}

pub fn padEnd(text: []const u8, size: usize) []const u8 {
    const length = width(text);
    if (length >= size) {
        return text;
    }
    return app.print("{s}{s}", .{ text, repeat(" ", size - length) });
}

pub fn padStart(text: []const u8, size: usize) []const u8 {
    const length = width(text);
    if (length >= size) {
        return text;
    }
    return app.print("{s}{s}", .{ repeat(" ", size - length), text });
}

pub fn formatBytes(bytes: f64) []const u8 {
    if (bytes < 1024.0) {
        return app.print("{d} B", .{bytes});
    }
    if (bytes < 1024.0 * 1024.0) {
        return app.print("{d:.1} KB", .{bytes / 1024.0});
    }
    return app.print("{d:.1} MB", .{bytes / 1024.0 / 1024.0});
}

fn contains(items: []const []const u8, wanted: []const u8) bool {
    for (items) |item| {
        if (app.eql(item, wanted)) {
            return true;
        }
    }
    return false;
}

pub fn table(rows: []const json.Value) void {
    if (rows.len == 0) {
        dim("No rows.");
        return;
    }
    var columns: std.ArrayList([]const u8) = .empty;
    for (rows) |row| {
        switch (row) {
            .object => |map| {
                for (map.keys()) |key| {
                    if (!contains(columns.items, key)) {
                        columns.append(app.arena, key) catch app.outOfMemory();
                    }
                }
            },
            else => {},
        }
    }
    var lines: std.ArrayList([]const []const u8) = .empty;
    var header: std.ArrayList([]const u8) = .empty;
    header.append(app.arena, "(index)") catch app.outOfMemory();
    header.appendSlice(app.arena, columns.items) catch app.outOfMemory();
    lines.append(app.arena, header.items) catch app.outOfMemory();
    for (rows, 0..) |row, index| {
        var line: std.ArrayList([]const u8) = .empty;
        line.append(app.arena, app.print("{d}", .{index})) catch app.outOfMemory();
        for (columns.items) |column| {
            var value: []const u8 = "";
            switch (row) {
                .object => |map| {
                    if (map.get(column)) |found| {
                        value = json.cell(found);
                    }
                },
                else => {},
            }
            line.append(app.arena, value) catch app.outOfMemory();
        }
        lines.append(app.arena, line.items) catch app.outOfMemory();
    }
    const widths = app.arena.alloc(usize, columns.items.len + 1) catch app.outOfMemory();
    @memset(widths, 0);
    for (lines.items) |line| {
        for (line, 0..) |value, index| {
            widths[index] = @max(widths[index], width(value));
        }
    }
    var out: std.ArrayList(u8) = .empty;
    appendBorder(&out, widths, "┌", "┬", "┐");
    appendRow(&out, widths, lines.items[0]);
    appendBorder(&out, widths, "├", "┼", "┤");
    for (lines.items[1..]) |line| {
        appendRow(&out, widths, line);
    }
    appendBorder(&out, widths, "└", "┴", "┘");
    writeStdout(out.items);
}

fn appendBorder(out: *std.ArrayList(u8), widths: []const usize, left: []const u8, middle: []const u8, right: []const u8) void {
    out.appendSlice(app.arena, left) catch app.outOfMemory();
    for (widths, 0..) |size, index| {
        if (index > 0) {
            out.appendSlice(app.arena, middle) catch app.outOfMemory();
        }
        out.appendSlice(app.arena, repeat("─", size + 2)) catch app.outOfMemory();
    }
    out.appendSlice(app.arena, right) catch app.outOfMemory();
    out.appendSlice(app.arena, "\n") catch app.outOfMemory();
}

fn appendRow(out: *std.ArrayList(u8), widths: []const usize, line: []const []const u8) void {
    out.appendSlice(app.arena, "│") catch app.outOfMemory();
    for (line, 0..) |value, index| {
        if (index > 0) {
            out.appendSlice(app.arena, "│") catch app.outOfMemory();
        }
        out.appendSlice(app.arena, app.print(" {s}{s} ", .{ value, repeat(" ", widths[index] - width(value)) })) catch app.outOfMemory();
    }
    out.appendSlice(app.arena, "│\n") catch app.outOfMemory();
}

fn interrupted() noreturn {
    writeStderr("\n");
    std.process.exit(130);
}

fn readByte() ?u8 {
    var buffer: [1]u8 = undefined;
    while (true) {
        const count = File.stdin().readStreaming(app.io, &.{&buffer}) catch return null;
        if (count == 1) {
            return buffer[0];
        }
    }
}

fn readLine() app.Error![]const u8 {
    var line: std.ArrayList(u8) = .empty;
    var received = false;
    while (readByte()) |byte| {
        received = true;
        if (byte == '\n') {
            break;
        }
        line.append(app.arena, byte) catch app.outOfMemory();
    } else {
        if (!received) {
            return app.fail("No input received.");
        }
    }
    return std.mem.trimEnd(u8, line.items, "\r");
}

pub fn askInput(message: []const u8, default: ?[]const u8, allow_empty: bool) app.Error![]const u8 {
    while (true) {
        var prompt = app.print("{s} ", .{paintStderr(message, .bold)});
        if (default) |value| {
            prompt = app.print("{s}{s} ", .{ prompt, paintStderr(app.print("({s})", .{value}), .dim) });
        }
        writeStderr(app.print("{s}: ", .{std.mem.trimEnd(u8, prompt, " ")}));
        const line = try readLine();
        if (line.len > 0) {
            return line;
        }
        if (default) |value| {
            return value;
        }
        if (allow_empty) {
            return line;
        }
    }
}

pub fn askPassword(message: []const u8) app.Error![]const u8 {
    while (true) {
        writeStderr(app.print("{s}: ", .{paintStderr(message, .bold)}));
        var secret: []const u8 = undefined;
        if (is_windows) {
            secret = try readHiddenWindows();
        } else {
            secret = try readHiddenPosix();
        }
        writeStderr("\n");
        if (secret.len > 0) {
            return secret;
        }
    }
}

const win = struct {
    extern "kernel32" fn GetConsoleMode(handle: std.os.windows.HANDLE, mode: *u32) callconv(.winapi) c_int;
    extern "kernel32" fn SetConsoleMode(handle: std.os.windows.HANDLE, mode: u32) callconv(.winapi) c_int;
    const enable_echo_input: u32 = 0x0004;
};

fn readHiddenWindows() app.Error![]const u8 {
    const handle = File.stdin().handle;
    var mode: u32 = 0;
    if (win.GetConsoleMode(handle, &mode) == 0) {
        return readLine();
    }
    _ = win.SetConsoleMode(handle, mode & ~win.enable_echo_input);
    defer _ = win.SetConsoleMode(handle, mode);
    return readLine();
}

const RawMode = struct {
    original: std.posix.termios,

    fn enter() ?RawMode {
        const original = std.posix.tcgetattr(std.posix.STDIN_FILENO) catch return null;
        var changed = original;
        changed.lflag.ECHO = false;
        changed.lflag.ICANON = false;
        changed.lflag.ISIG = false;
        changed.cc[@intFromEnum(std.posix.V.MIN)] = 1;
        changed.cc[@intFromEnum(std.posix.V.TIME)] = 0;
        std.posix.tcsetattr(std.posix.STDIN_FILENO, .NOW, changed) catch return null;
        return .{ .original = original };
    }

    fn leave(mode: RawMode) void {
        std.posix.tcsetattr(std.posix.STDIN_FILENO, .NOW, mode.original) catch {};
    }
};

fn readHiddenPosix() app.Error![]const u8 {
    const mode = RawMode.enter() orelse return readLine();
    var secret: std.ArrayList(u8) = .empty;
    while (true) {
        const byte = readByte() orelse break;
        if (byte == 3) {
            mode.leave();
            interrupted();
        }
        if (byte == '\r' or byte == '\n') {
            break;
        }
        if (byte == 127 or byte == 8) {
            if (secret.items.len > 0) {
                secret.items.len -= 1;
            }
            continue;
        }
        secret.append(app.arena, byte) catch app.outOfMemory();
    }
    mode.leave();
    return secret.items;
}

pub fn askSelect(message: []const u8, choices: []const Choice, default: usize) app.Error![]const u8 {
    if (!is_windows) {
        if (stderr_tty) {
            if (RawMode.enter()) |mode| {
                defer mode.leave();
                return selectWithKeys(message, choices, default, mode);
            }
        }
    }
    return selectByNumber(message, choices, default);
}

fn renderChoices(choices: []const Choice, active: usize) void {
    var out: std.ArrayList(u8) = .empty;
    for (choices, 0..) |choice, index| {
        if (index == active) {
            out.appendSlice(app.arena, paintStderr(app.print("* {s}", .{choice.label}), .cyan)) catch app.outOfMemory();
        } else {
            out.appendSlice(app.arena, app.print("  {s}", .{choice.label})) catch app.outOfMemory();
        }
        out.appendSlice(app.arena, "\x1b[K\n") catch app.outOfMemory();
    }
    writeStderr(out.items);
}

fn selectWithKeys(message: []const u8, choices: []const Choice, default: usize, mode: RawMode) []const u8 {
    var active = @min(default, choices.len - 1);
    writeStderr(app.print("\x1b[?25l{s}\n", .{paintStderr(message, .bold)}));
    renderChoices(choices, active);
    while (true) {
        const byte = readByte() orelse {
            writeStderr("\x1b[?25h");
            mode.leave();
            interrupted();
        };
        var moved = false;
        if (byte == 3 or byte == 4) {
            writeStderr("\x1b[?25h");
            mode.leave();
            interrupted();
        }
        if (byte == '\r' or byte == '\n') {
            break;
        }
        if (byte == 'k' and active > 0) {
            active -= 1;
            moved = true;
        }
        if (byte == 'j' and active + 1 < choices.len) {
            active += 1;
            moved = true;
        }
        if (byte == 27) {
            const second = readByte() orelse continue;
            if (second != '[' and second != 'O') {
                continue;
            }
            const third = readByte() orelse continue;
            if (third == 'A' and active > 0) {
                active -= 1;
                moved = true;
            }
            if (third == 'B' and active + 1 < choices.len) {
                active += 1;
                moved = true;
            }
        }
        if (moved) {
            writeStderr(app.print("\x1b[{d}A\r", .{choices.len}));
            renderChoices(choices, active);
        }
    }
    writeStderr(app.print("\x1b[{d}A\r\x1b[J", .{choices.len + 1}));
    writeStderr(app.print("{s} {s}\n\x1b[?25h", .{ paintStderr(message, .bold), paintStderr(choices[active].label, .cyan) }));
    return choices[active].value;
}

fn selectByNumber(message: []const u8, choices: []const Choice, default: usize) app.Error![]const u8 {
    const fallback = @min(default, choices.len - 1);
    writeStderr(app.print("{s}\n", .{paintStderr(message, .bold)}));
    for (choices, 0..) |choice, index| {
        writeStderr(app.print("  {d}) {s}\n", .{ index + 1, choice.label }));
    }
    while (true) {
        writeStderr(app.print("Choose a number {s}: ", .{paintStderr(app.print("({d})", .{fallback + 1}), .dim)}));
        const line = app.trim(try readLine());
        if (line.len == 0) {
            return choices[fallback].value;
        }
        const picked = std.fmt.parseInt(usize, line, 10) catch 0;
        if (picked >= 1 and picked <= choices.len) {
            return choices[picked - 1].value;
        }
    }
}
