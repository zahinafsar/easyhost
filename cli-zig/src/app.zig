const std = @import("std");

pub const version = "1.5.0";

pub var io: std.Io = undefined;
pub var arena: std.mem.Allocator = undefined;
pub var gpa: std.mem.Allocator = undefined;
pub var environ: *std.process.Environ.Map = undefined;

pub var error_message: []const u8 = "";

pub const Error = error{Cli};

pub fn fail(message: []const u8) Error {
    error_message = message;
    return error.Cli;
}

pub fn print(comptime format: []const u8, args: anytype) []const u8 {
    return std.fmt.allocPrint(arena, format, args) catch outOfMemory();
}

pub fn dupe(text: []const u8) []const u8 {
    return arena.dupe(u8, text) catch outOfMemory();
}

pub fn outOfMemory() noreturn {
    std.Io.File.stderr().writeStreamingAll(io, "Out of memory.\n") catch {};
    std.process.exit(1);
}

pub fn env(name: []const u8) ?[]const u8 {
    return environ.get(name);
}

pub fn homeDir() Error![]const u8 {
    var name: []const u8 = "HOME";
    if (@import("builtin").os.tag == .windows) {
        name = "USERPROFILE";
    }
    const home = env(name) orelse return fail("Could not find your home directory.");
    if (home.len == 0) {
        return fail("Could not find your home directory.");
    }
    return home;
}

pub fn currentDir() ![]const u8 {
    return std.process.currentPathAlloc(io, arena);
}

pub fn eql(a: []const u8, b: []const u8) bool {
    return std.mem.eql(u8, a, b);
}

pub fn lower(text: []const u8) []const u8 {
    return std.ascii.allocLowerString(arena, text) catch outOfMemory();
}

pub fn trim(text: []const u8) []const u8 {
    return std.mem.trim(u8, text, " \t\r\n");
}
