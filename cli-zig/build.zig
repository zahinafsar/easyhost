const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{ .preferred_optimize_mode = .small });

    const skill_files = b.addWriteFiles();
    _ = skill_files.addCopyFile(b.path("../cli/skill/SKILL.md"), "SKILL.md");
    const skill_source = skill_files.add("skill.zig", "pub const content = @embedFile(\"SKILL.md\");\n");

    const exe = b.addExecutable(.{
        .name = "rever",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .strip = optimize != .debug,
        }),
    });
    exe.root_module.addAnonymousImport("skill", .{ .root_source_file = skill_source });
    b.installArtifact(exe);

    const run_step = b.step("run", "Run the CLI");
    const run_cmd = b.addRunArtifact(exe);
    run_step.dependOn(&run_cmd.step);
    run_cmd.step.dependOn(b.getInstallStep());
    run_cmd.addPassthruArgs();
}
