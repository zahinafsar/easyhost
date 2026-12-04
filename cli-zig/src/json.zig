const std = @import("std");
const app = @import("app.zig");

pub const Value = std.json.Value;
pub const ObjectMap = std.json.ObjectMap;

pub const Field = struct { []const u8, Value };

pub const null_value: Value = .null;

pub fn str(content: []const u8) Value {
    return .{ .string = content };
}

pub fn boolean(value: bool) Value {
    return .{ .bool = value };
}

pub fn integer(value: i64) Value {
    return .{ .integer = value };
}

pub fn optional(content: ?[]const u8) Value {
    if (content) |value| {
        return str(value);
    }
    return .null;
}

pub fn object(fields: []const Field) Value {
    var map: ObjectMap = .empty;
    for (fields) |field| {
        map.put(app.arena, field[0], field[1]) catch app.outOfMemory();
    }
    return .{ .object = map };
}

pub fn array(items: []const Value) Value {
    var values = std.json.Array.init(app.arena);
    values.appendSlice(items) catch app.outOfMemory();
    return .{ .array = values };
}

pub fn emptyObject() Value {
    return .{ .object = .empty };
}

pub fn parse(text: []const u8) !Value {
    return std.json.parseFromSliceLeaky(Value, app.arena, text, .{ .parse_numbers = false });
}

pub fn get(value: Value, key: []const u8) Value {
    switch (value) {
        .object => |map| {
            if (map.get(key)) |found| {
                return found;
            }
            return .null;
        },
        else => return .null,
    }
}

pub fn isObject(value: Value) bool {
    return value == .object;
}

pub fn isNull(value: Value) bool {
    return value == .null;
}

pub fn asString(value: Value) ?[]const u8 {
    switch (value) {
        .string => |content| return content,
        else => return null,
    }
}

pub fn asBool(value: Value) ?bool {
    switch (value) {
        .bool => |state| return state,
        else => return null,
    }
}

pub fn asFloat(value: Value) ?f64 {
    switch (value) {
        .integer => |number| return @floatFromInt(number),
        .float => |number| return number,
        .number_string => |digits| return std.fmt.parseFloat(f64, digits) catch null,
        else => return null,
    }
}

pub fn asInt(value: Value) ?i64 {
    switch (value) {
        .integer => |number| return number,
        .number_string => |digits| return std.fmt.parseInt(i64, digits, 10) catch null,
        else => return null,
    }
}

pub fn asUint(value: Value) ?u64 {
    switch (value) {
        .integer => |number| {
            if (number < 0) {
                return null;
            }
            return @intCast(number);
        },
        .number_string => |digits| return std.fmt.parseInt(u64, digits, 10) catch null,
        else => return null,
    }
}

pub fn toText(value: Value) []const u8 {
    switch (value) {
        .string => |content| return content,
        .null => return "",
        else => return stringify(value, false),
    }
}

pub fn cell(value: Value) []const u8 {
    switch (value) {
        .string => |content| return content,
        .null => return "null",
        else => return stringify(value, false),
    }
}

pub fn s(value: Value, key: []const u8) []const u8 {
    return toText(get(value, key));
}

pub fn opt(value: Value, key: []const u8) ?[]const u8 {
    return asString(get(value, key));
}

pub fn num(value: Value, key: []const u8) f64 {
    return asFloat(get(value, key)) orelse 0;
}

pub fn flag(value: Value, key: []const u8) bool {
    return asBool(get(value, key)) orelse false;
}

pub fn list(value: Value, key: []const u8) []Value {
    switch (get(value, key)) {
        .array => |items| return items.items,
        else => return &.{},
    }
}

pub fn objectOf(value: Value, key: []const u8) ObjectMap {
    switch (get(value, key)) {
        .object => |map| return map.clone(app.arena) catch app.outOfMemory(),
        else => return .empty,
    }
}

pub fn stringify(value: Value, pretty: bool) []const u8 {
    var options: std.json.Stringify.Options = .{};
    if (pretty) {
        options.whitespace = .indent_2;
    }
    return std.json.Stringify.valueAlloc(app.arena, value, options) catch app.outOfMemory();
}
