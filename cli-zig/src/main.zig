const std = @import("std");
const app = @import("app.zig");
const ui = @import("ui.zig");
const project = @import("project.zig");
const api = @import("api.zig");

const auth = @import("commands/auth.zig");
const projects = @import("commands/projects.zig");
const apps = @import("commands/apps.zig");
const deploy = @import("commands/deploy.zig");
const env = @import("commands/env.zig");
const build_settings = @import("commands/build_settings.zig");
const domains = @import("commands/domains.zig");
const billing = @import("commands/billing.zig");
const storage = @import("commands/storage.zig");
const db = @import("commands/db.zig");
const members = @import("commands/members.zig");
const skill = @import("commands/skill.zig");

const Scope = project.Scope;

const Flag = struct {
    long: []const u8,
    short: ?u8 = null,
    value: ?[]const u8 = null,
    help: []const u8 = "",
    default: ?[]const u8 = null,
    required: bool = false,
};

const Positional = struct {
    name: []const u8,
    required: bool = true,
    many: bool = false,
    help: []const u8 = "",
};

const Command = struct {
    name: []const u8,
    about: []const u8,
    flags: []const Flag = &.{},
    positionals: []const Positional = &.{},
    subcommands: []const Command = &.{},
    run: ?*const fn (*const Args) anyerror!void = null,
    default_subcommand: ?[]const u8 = null,
};

const Args = struct {
    values: std.array_hash_map.String([]const u8) = .empty,
    rest: []const []const u8 = &.{},

    fn value(self: *const Args, name: []const u8) ?[]const u8 {
        return self.values.get(name);
    }

    fn has(self: *const Args, name: []const u8) bool {
        return self.values.get(name) != null;
    }

    fn required(self: *const Args, name: []const u8) []const u8 {
        return self.values.get(name) orelse "";
    }

    fn many(self: *const Args) []const []const u8 {
        return self.rest;
    }

    fn projectScope(self: *const Args) Scope {
        return .{ .project = self.value("project") };
    }

    fn appScope(self: *const Args) Scope {
        return .{ .project = self.value("project"), .app = self.value("app") };
    }
};

const json_flag = Flag{ .long = "json", .help = "Print machine-readable JSON" };
const help_flag = Flag{ .long = "help", .short = 'h', .help = "Print help" };
const version_flag = Flag{ .long = "version", .short = 'V', .help = "Print version" };
const project_flag = Flag{ .long = "project", .short = 'p', .value = "slug", .help = "Project slug (defaults to the linked project)" };
const app_flag = Flag{ .long = "app", .short = 'a', .value = "slug", .help = "App slug or ID (defaults to the linked or only app)" };
const yes_flag = Flag{ .long = "yes", .help = "Confirm" };
const verbose_flag = Flag{ .long = "verbose", .help = "Stream the build log" };
const api_flag = Flag{ .long = "api", .value = "url", .help = "API URL" };

const project_flags = [_]Flag{project_flag};
const app_flags = [_]Flag{ project_flag, app_flag };

fn runRegister(args: *const Args) anyerror!void {
    try auth.register(args.value("name"), args.value("email"), args.value("password"), args.value("api"));
}

fn runLogin(args: *const Args) anyerror!void {
    try auth.login(args.value("email"), args.value("password"), args.value("api"));
}

fn runLogout(_: *const Args) anyerror!void {
    try auth.logout();
}

fn runWhoami(_: *const Args) anyerror!void {
    try auth.whoami();
}

fn runVerify(args: *const Args) anyerror!void {
    try auth.verify(args.required("code"));
}

fn runResendVerification(_: *const Args) anyerror!void {
    try auth.resendVerification();
}

fn runForgotPassword(args: *const Args) anyerror!void {
    try auth.forgotPassword(args.value("email"));
}

fn runProjectsList(_: *const Args) anyerror!void {
    try projects.listProjects();
}

fn runProjectsCreate(args: *const Args) anyerror!void {
    try projects.createProject(args.required("name"), args.has("link"));
}

fn runProjectsInfo(args: *const Args) anyerror!void {
    try projects.projectInfo(args.projectScope());
}

fn runProjectsRename(args: *const Args) anyerror!void {
    try projects.renameProject(args.required("name"), args.projectScope());
}

fn runProjectsDelete(args: *const Args) anyerror!void {
    try projects.deleteProject(args.projectScope(), args.has("yes"));
}

fn runLink(args: *const Args) anyerror!void {
    try projects.link(args.appScope());
}

fn runDeploy(args: *const Args) anyerror!void {
    try deploy.deploy(args.appScope(), args.has("verbose"));
}

fn runRedeploy(args: *const Args) anyerror!void {
    try deploy.redeploy(args.appScope(), args.has("verbose"));
}

fn runStart(args: *const Args) anyerror!void {
    try projects.setRunning(args.appScope(), "start");
}

fn runStop(args: *const Args) anyerror!void {
    try projects.setRunning(args.appScope(), "stop");
}

fn runLogs(args: *const Args) anyerror!void {
    try projects.logs(args.appScope(), args.required("tail"));
}

fn runDeploymentsList(args: *const Args) anyerror!void {
    try deploy.listDeployments(args.appScope());
}

fn runDeploymentsLog(args: *const Args) anyerror!void {
    try deploy.deploymentLog(args.value("deploymentId"), args.appScope());
}

fn runEnvList(args: *const Args) anyerror!void {
    try env.listEnv(args.appScope());
}

fn runEnvSet(args: *const Args) anyerror!void {
    try env.setEnv(args.many(), args.appScope());
}

fn runEnvUnset(args: *const Args) anyerror!void {
    try env.unsetEnv(args.many(), args.appScope());
}

fn runEnvImport(args: *const Args) anyerror!void {
    try env.importEnv(args.required("file"), args.appScope());
}

fn runBuildShow(args: *const Args) anyerror!void {
    try build_settings.showBuild(args.appScope());
}

fn runBuildSet(args: *const Args) anyerror!void {
    try build_settings.setBuild(args.appScope(), args.value("root-dir"));
}

fn runBuildReset(args: *const Args) anyerror!void {
    try build_settings.resetBuild(args.appScope());
}

fn runDockerfileShow(args: *const Args) anyerror!void {
    try build_settings.showDockerfile(args.appScope());
}

fn runDockerfileSet(args: *const Args) anyerror!void {
    try build_settings.setDockerfile(args.appScope(), args.required("file"));
}

fn runDockerfileTemplate(args: *const Args) anyerror!void {
    try build_settings.dockerfileTemplate(args.value("id"), args.has("apply"), args.appScope());
}

fn runDomainsList(args: *const Args) anyerror!void {
    try domains.listDomains(args.appScope());
}

fn runDomainsAdd(args: *const Args) anyerror!void {
    try domains.addDomain(args.required("hostname"), args.appScope());
}

fn runDomainsVerify(args: *const Args) anyerror!void {
    try domains.verifyDomain(args.required("hostname"), args.appScope());
}

fn runDomainsRemove(args: *const Args) anyerror!void {
    try domains.removeDomain(args.required("hostname"), args.appScope());
}

fn runAppsList(args: *const Args) anyerror!void {
    try apps.listApps(args.projectScope());
}

fn runAppsCreate(args: *const Args) anyerror!void {
    try apps.createApp(args.required("name"), args.projectScope());
}

fn runAppsRename(args: *const Args) anyerror!void {
    try apps.renameApp(args.required("name"), args.appScope());
}

fn runAppsTransfer(args: *const Args) anyerror!void {
    try apps.transferApp(args.appScope(), args.required("to"), args.has("yes"));
}

fn runAppsDelete(args: *const Args) anyerror!void {
    try apps.deleteApp(args.appScope(), args.has("yes"));
}

fn runBillingShow(_: *const Args) anyerror!void {
    try billing.showBilling();
}

fn runBillingUpgrade(_: *const Args) anyerror!void {
    try billing.upgradeBilling();
}

fn runBillingTokens(args: *const Args) anyerror!void {
    try billing.buyTokens(args.required("amount"));
}

fn runBillingCancel(_: *const Args) anyerror!void {
    try billing.cancelBilling();
}

fn runBillingResume(_: *const Args) anyerror!void {
    try billing.resumeBilling();
}

fn runBillingPortal(_: *const Args) anyerror!void {
    try billing.billingPortal();
}

fn runStorageInfo(args: *const Args) anyerror!void {
    try storage.storageInfo(args.projectScope());
}

fn runStorageCreate(args: *const Args) anyerror!void {
    try storage.createStorage(args.required("name"), args.projectScope());
}

fn runStorageRotateKeys(args: *const Args) anyerror!void {
    try storage.rotateStorageKeys(args.projectScope());
}

fn runStorageLs(args: *const Args) anyerror!void {
    try storage.listStorage(args.value("prefix"), args.projectScope());
}

fn runStorageUpload(args: *const Args) anyerror!void {
    try storage.uploadStorage(args.many(), args.value("prefix"), args.projectScope());
}

fn runStorageDownload(args: *const Args) anyerror!void {
    try storage.downloadStorage(args.required("key"), args.value("output"), args.projectScope());
}

fn runStorageRm(args: *const Args) anyerror!void {
    try storage.removeStorageObject(args.required("key"), args.projectScope());
}

fn runStorageDelete(args: *const Args) anyerror!void {
    try storage.deleteStorage(args.projectScope(), args.has("yes"));
}

fn runDbInfo(args: *const Args) anyerror!void {
    try db.databaseInfo(args.projectScope());
}

fn runDbCreate(args: *const Args) anyerror!void {
    try db.createDatabase(args.required("name"), args.projectScope());
}

fn runDbQuery(args: *const Args) anyerror!void {
    try db.queryDatabase(args.value("sql"), args.value("file"), args.projectScope());
}

fn runDbRows(args: *const Args) anyerror!void {
    try db.tableRows(args.required("table"), args.required("page"), args.projectScope());
}

fn runDbResetPassword(args: *const Args) anyerror!void {
    try db.resetDatabasePassword(args.projectScope());
}

fn runDbDelete(args: *const Args) anyerror!void {
    try db.deleteDatabase(args.projectScope(), args.has("yes"));
}

fn runMembersList(args: *const Args) anyerror!void {
    try members.listMembers(args.projectScope());
}

fn runMembersInvite(args: *const Args) anyerror!void {
    try members.inviteMember(args.required("email"), args.projectScope());
}

fn runMembersRevoke(args: *const Args) anyerror!void {
    try members.revokeInvite(args.required("email"), args.projectScope());
}

fn runMembersRemove(args: *const Args) anyerror!void {
    try members.removeMember(args.required("email"), args.projectScope(), args.has("yes"));
}

fn runMembersLeave(args: *const Args) anyerror!void {
    try members.leaveProject(args.projectScope(), args.has("yes"));
}

fn runAcceptInvite(args: *const Args) anyerror!void {
    try members.acceptInvite(args.required("token-or-url"));
}

fn runSkillInstall(args: *const Args) anyerror!void {
    try skill.installSkill(args.value("agent"), args.has("global"), args.has("local"));
}

const root_command = Command{
    .name = "rever",
    .about = "Reverhost from the terminal: deploy apps and manage storage and databases",
    .subcommands = &.{
        .{
            .name = "register",
            .about = "Create an account",
            .flags = &.{
                .{ .long = "name", .value = "NAME" },
                .{ .long = "email", .value = "EMAIL" },
                .{ .long = "password", .value = "PASSWORD" },
                api_flag,
            },
            .run = &runRegister,
        },
        .{
            .name = "login",
            .about = "Log in",
            .flags = &.{
                .{ .long = "email", .value = "EMAIL" },
                .{ .long = "password", .value = "PASSWORD" },
                api_flag,
            },
            .run = &runLogin,
        },
        .{ .name = "logout", .about = "Log out", .run = &runLogout },
        .{ .name = "whoami", .about = "Show the logged in user", .run = &runWhoami },
        .{
            .name = "verify",
            .about = "Verify your email with the 6-digit code",
            .positionals = &.{.{ .name = "code" }},
            .run = &runVerify,
        },
        .{ .name = "resend-verification", .about = "Email a new verification code", .run = &runResendVerification },
        .{
            .name = "forgot-password",
            .about = "Email a password reset link",
            .flags = &.{.{ .long = "email", .value = "EMAIL" }},
            .run = &runForgotPassword,
        },
        .{
            .name = "projects",
            .about = "Manage projects",
            .subcommands = &.{
                .{ .name = "list", .about = "List projects", .run = &runProjectsList },
                .{
                    .name = "create",
                    .about = "Create a project for apps and shared services",
                    .positionals = &.{.{ .name = "name" }},
                    .flags = &.{.{ .long = "link", .help = "Link the current folder to it" }},
                    .run = &runProjectsCreate,
                },
                .{ .name = "info", .about = "Show project details", .flags = &project_flags, .run = &runProjectsInfo },
                .{
                    .name = "rename",
                    .about = "Rename a project",
                    .positionals = &.{.{ .name = "name" }},
                    .flags = &project_flags,
                    .run = &runProjectsRename,
                },
                .{
                    .name = "delete",
                    .about = "Delete a project and everything in it",
                    .flags = &(project_flags ++ [_]Flag{yes_flag}),
                    .run = &runProjectsDelete,
                },
            },
        },
        .{ .name = "link", .about = "Link the current folder to a project", .flags = &app_flags, .run = &runLink },
        .{
            .name = "deploy",
            .about = "Upload and deploy the app in this folder",
            .flags = &(app_flags ++ [_]Flag{verbose_flag}),
            .run = &runDeploy,
        },
        .{
            .name = "redeploy",
            .about = "Rebuild the latest upload",
            .flags = &(app_flags ++ [_]Flag{verbose_flag}),
            .run = &runRedeploy,
        },
        .{ .name = "start", .about = "Start a stopped app or wake a sleeping one", .flags = &app_flags, .run = &runStart },
        .{ .name = "stop", .about = "Stop the running app", .flags = &app_flags, .run = &runStop },
        .{
            .name = "logs",
            .about = "Show runtime logs",
            .flags = &(app_flags ++ [_]Flag{.{ .long = "tail", .value = "lines", .help = "Number of lines", .default = "200" }}),
            .run = &runLogs,
        },
        .{
            .name = "deployments",
            .about = "Deployments and build logs",
            .subcommands = &.{
                .{ .name = "list", .about = "List recent deployments", .flags = &app_flags, .run = &runDeploymentsList },
                .{
                    .name = "log",
                    .about = "Show a build log (latest by default)",
                    .positionals = &.{.{ .name = "deploymentId", .required = false }},
                    .flags = &app_flags,
                    .run = &runDeploymentsLog,
                },
            },
        },
        .{
            .name = "env",
            .about = "Environment variables (applied on the next deploy)",
            .subcommands = &.{
                .{ .name = "list", .about = "List variables", .flags = &app_flags, .run = &runEnvList },
                .{
                    .name = "set",
                    .about = "Set variables",
                    .positionals = &.{.{ .name = "pairs", .many = true, .help = "KEY=VALUE pairs" }},
                    .flags = &app_flags,
                    .run = &runEnvSet,
                },
                .{
                    .name = "unset",
                    .about = "Remove variables",
                    .positionals = &.{.{ .name = "keys", .many = true }},
                    .flags = &app_flags,
                    .run = &runEnvUnset,
                },
                .{
                    .name = "import",
                    .about = "Merge variables from a .env file",
                    .positionals = &.{.{ .name = "file" }},
                    .flags = &app_flags,
                    .run = &runEnvImport,
                },
            },
        },
        .{
            .name = "build",
            .about = "Build settings: root directory and the Dockerfile every deploy builds with",
            .subcommands = &.{
                .{ .name = "show", .about = "Show the root directory and Dockerfile", .flags = &app_flags, .run = &runBuildShow },
                .{
                    .name = "set",
                    .about = "Change the root directory (build context)",
                    .flags = &(app_flags ++ [_]Flag{.{
                        .long = "root-dir",
                        .value = "dir",
                        .help = "Folder with the app, relative to the project root (\"\" for the root)",
                    }}),
                    .run = &runBuildSet,
                },
                .{ .name = "reset", .about = "Clear the root directory and Dockerfile", .flags = &app_flags, .run = &runBuildReset },
                .{
                    .name = "dockerfile",
                    .about = "The Dockerfile stored on the app (a Dockerfile in your repo is ignored)",
                    .subcommands = &.{
                        .{ .name = "show", .about = "Print the Dockerfile", .flags = &app_flags, .run = &runDockerfileShow },
                        .{
                            .name = "set",
                            .about = "Save a Dockerfile",
                            .flags = &(app_flags ++ [_]Flag{.{
                                .long = "file",
                                .short = 'f',
                                .value = "path",
                                .help = "Dockerfile to upload (\"-\" reads stdin)",
                                .required = true,
                            }}),
                            .run = &runDockerfileSet,
                        },
                        .{
                            .name = "template",
                            .about = "List templates, print one, or save one with --apply",
                            .positionals = &.{.{ .name = "id", .required = false, .help = "node, bun, python, go, ruby, php, rust or zig" }},
                            .flags = &(app_flags ++ [_]Flag{.{ .long = "apply", .help = "Save the template as the app's Dockerfile" }}),
                            .run = &runDockerfileTemplate,
                        },
                    },
                },
            },
        },
        .{
            .name = "domains",
            .about = "Custom domains",
            .subcommands = &.{
                .{ .name = "list", .about = "List domains and the DNS target", .flags = &app_flags, .run = &runDomainsList },
                .{ .name = "add", .about = "Add a domain", .positionals = &.{.{ .name = "hostname" }}, .flags = &app_flags, .run = &runDomainsAdd },
                .{ .name = "verify", .about = "Check DNS and issue HTTPS", .positionals = &.{.{ .name = "hostname" }}, .flags = &app_flags, .run = &runDomainsVerify },
                .{ .name = "remove", .about = "Remove a domain", .positionals = &.{.{ .name = "hostname" }}, .flags = &app_flags, .run = &runDomainsRemove },
            },
        },
        .{
            .name = "apps",
            .about = "Manage the apps in a project (2 per project)",
            .subcommands = &.{
                .{ .name = "list", .about = "List apps in a project", .flags = &project_flags, .run = &runAppsList },
                .{ .name = "create", .about = "Create an app", .positionals = &.{.{ .name = "name" }}, .flags = &project_flags, .run = &runAppsCreate },
                .{ .name = "rename", .about = "Rename an app", .positionals = &.{.{ .name = "name" }}, .flags = &app_flags, .run = &runAppsRename },
                .{
                    .name = "transfer",
                    .about = "Move an app to another project you own",
                    .flags = &(app_flags ++ [_]Flag{
                        .{ .long = "to", .value = "project", .help = "Target project slug or ID", .required = true },
                        yes_flag,
                    }),
                    .positionals = &.{},
                    .run = &runAppsTransfer,
                },
                .{ .name = "delete", .about = "Delete one app and its deployments", .flags = &(app_flags ++ [_]Flag{yes_flag}), .run = &runAppsDelete },
            },
        },
        .{
            .name = "billing",
            .about = "Plan, usage and the Pro subscription",
            .default_subcommand = "show",
            .subcommands = &.{
                .{ .name = "show", .about = "Show your plan, limits and usage", .run = &runBillingShow },
                .{ .name = "upgrade", .about = "Print a checkout link for Pro", .run = &runBillingUpgrade },
                .{
                    .name = "tokens",
                    .about = "Print a checkout link to buy AI tokens",
                    .positionals = &.{.{ .name = "amount", .help = "Number of tokens" }},
                    .run = &runBillingTokens,
                },
                .{ .name = "cancel", .about = "Cancel Pro at the end of the billing period", .run = &runBillingCancel },
                .{ .name = "resume", .about = "Undo a scheduled cancellation", .run = &runBillingResume },
                .{ .name = "portal", .about = "Print the link to manage or cancel your subscription", .run = &runBillingPortal },
            },
        },
        .{
            .name = "storage",
            .about = "S3 compatible storage",
            .subcommands = &.{
                .{ .name = "info", .about = "Show the bucket and S3 credentials", .flags = &project_flags, .run = &runStorageInfo },
                .{ .name = "create", .about = "Create the project's bucket", .positionals = &.{.{ .name = "name" }}, .flags = &project_flags, .run = &runStorageCreate },
                .{ .name = "rotate-keys", .about = "Replace the S3 access keys", .flags = &project_flags, .run = &runStorageRotateKeys },
                .{ .name = "ls", .about = "List files", .positionals = &.{.{ .name = "prefix", .required = false }}, .flags = &project_flags, .run = &runStorageLs },
                .{
                    .name = "upload",
                    .about = "Upload files",
                    .positionals = &.{.{ .name = "files", .many = true }},
                    .flags = &(project_flags ++ [_]Flag{.{ .long = "prefix", .value = "path", .help = "Folder, e.g. images/" }}),
                    .run = &runStorageUpload,
                },
                .{
                    .name = "download",
                    .about = "Download a file",
                    .positionals = &.{ .{ .name = "key" }, .{ .name = "output", .required = false } },
                    .flags = &project_flags,
                    .run = &runStorageDownload,
                },
                .{ .name = "rm", .about = "Delete a file", .positionals = &.{.{ .name = "key" }}, .flags = &project_flags, .run = &runStorageRm },
                .{ .name = "delete", .about = "Delete the bucket and all files", .flags = &(project_flags ++ [_]Flag{yes_flag}), .run = &runStorageDelete },
            },
        },
        .{
            .name = "db",
            .about = "Postgres database",
            .subcommands = &.{
                .{ .name = "info", .about = "Show connection strings and tables", .flags = &project_flags, .run = &runDbInfo },
                .{ .name = "create", .about = "Create the project's database", .positionals = &.{.{ .name = "name" }}, .flags = &project_flags, .run = &runDbCreate },
                .{
                    .name = "query",
                    .about = "Run SQL",
                    .positionals = &.{.{ .name = "sql", .required = false }},
                    .flags = &(project_flags ++ [_]Flag{.{ .long = "file", .value = "file", .help = "Read SQL from a file" }}),
                    .run = &runDbQuery,
                },
                .{
                    .name = "rows",
                    .about = "Browse a table",
                    .positionals = &.{.{ .name = "table" }},
                    .flags = &(project_flags ++ [_]Flag{.{ .long = "page", .value = "n", .help = "Page", .default = "1" }}),
                    .run = &runDbRows,
                },
                .{ .name = "reset-password", .about = "Rotate the database password", .flags = &project_flags, .run = &runDbResetPassword },
                .{ .name = "delete", .about = "Delete the database and its data", .flags = &(project_flags ++ [_]Flag{yes_flag}), .run = &runDbDelete },
            },
        },
        .{
            .name = "members",
            .about = "Project members and invites",
            .subcommands = &.{
                .{ .name = "list", .about = "List the owner, members and pending invites", .flags = &project_flags, .run = &runMembersList },
                .{ .name = "invite", .about = "Invite someone by email (owner only)", .positionals = &.{.{ .name = "email" }}, .flags = &project_flags, .run = &runMembersInvite },
                .{ .name = "revoke", .about = "Revoke a pending invite (owner only)", .positionals = &.{.{ .name = "email" }}, .flags = &project_flags, .run = &runMembersRevoke },
                .{
                    .name = "remove",
                    .about = "Remove a member (owner only)",
                    .positionals = &.{.{ .name = "email" }},
                    .flags = &(project_flags ++ [_]Flag{yes_flag}),
                    .run = &runMembersRemove,
                },
                .{ .name = "leave", .about = "Leave a project you were invited to", .flags = &(project_flags ++ [_]Flag{yes_flag}), .run = &runMembersLeave },
            },
        },
        .{
            .name = "accept-invite",
            .about = "Accept a project invite",
            .positionals = &.{.{ .name = "token-or-url", .help = "Invite link or token from the email" }},
            .run = &runAcceptInvite,
        },
        .{
            .name = "skill",
            .about = "Agent skill",
            .subcommands = &.{
                .{
                    .name = "install",
                    .about = "Install the Reverhost agent skill",
                    .flags = &.{
                        .{ .long = "agent", .value = "agent", .help = "Target agent: claude, codex or cursor" },
                        .{ .long = "global", .help = "Install to the agent's home skills folder for all projects" },
                        .{ .long = "local", .help = "Install to the agent's skills folder in the current project" },
                    },
                    .run = &runSkillInstall,
                },
            },
        },
    },
};

const Parsed = struct {
    command: *const Command,
    path: []const u8,
    args: Args,
};

fn usageLine(command: *const Command, path: []const u8) []const u8 {
    var line: std.ArrayList(u8) = .empty;
    line.appendSlice(app.arena, app.print("Usage: {s}", .{path})) catch app.outOfMemory();
    if (command.subcommands.len > 0) {
        if (command.default_subcommand != null) {
            line.appendSlice(app.arena, " [OPTIONS] [COMMAND]") catch app.outOfMemory();
        } else {
            line.appendSlice(app.arena, " [OPTIONS] <COMMAND>") catch app.outOfMemory();
        }
        return line.items;
    }
    line.appendSlice(app.arena, " [OPTIONS]") catch app.outOfMemory();
    for (command.flags) |flag| {
        if (flag.required) {
            line.appendSlice(app.arena, app.print(" --{s} <{s}>", .{ flag.long, flag.value orelse "" })) catch app.outOfMemory();
        }
    }
    for (command.positionals) |positional| {
        if (positional.many) {
            line.appendSlice(app.arena, app.print(" <{s}>...", .{positional.name})) catch app.outOfMemory();
        } else if (positional.required) {
            line.appendSlice(app.arena, app.print(" <{s}>", .{positional.name})) catch app.outOfMemory();
        } else {
            line.appendSlice(app.arena, app.print(" [{s}]", .{positional.name})) catch app.outOfMemory();
        }
    }
    return line.items;
}

fn flagLabel(flag: Flag) []const u8 {
    var label: []const u8 = undefined;
    if (flag.short) |short| {
        label = app.print("-{c}, --{s}", .{ short, flag.long });
    } else {
        label = app.print("    --{s}", .{flag.long});
    }
    if (flag.value) |value_name| {
        label = app.print("{s} <{s}>", .{ label, value_name });
    }
    return label;
}

fn appendRows(out: *std.ArrayList(u8), labels: []const []const u8, helps: []const []const u8) void {
    var size: usize = 0;
    for (labels) |label| {
        size = @max(size, ui.width(label));
    }
    for (labels, helps) |label, help| {
        if (help.len == 0) {
            out.appendSlice(app.arena, app.print("  {s}\n", .{label})) catch app.outOfMemory();
        } else {
            out.appendSlice(app.arena, app.print("  {s}  {s}\n", .{ ui.padEnd(label, size), help })) catch app.outOfMemory();
        }
    }
}

fn helpText(command: *const Command, path: []const u8) []const u8 {
    var out: std.ArrayList(u8) = .empty;
    out.appendSlice(app.arena, app.print("{s}\n\n{s}\n", .{ command.about, usageLine(command, path) })) catch app.outOfMemory();

    if (command.subcommands.len > 0) {
        out.appendSlice(app.arena, "\nCommands:\n") catch app.outOfMemory();
        var labels: std.ArrayList([]const u8) = .empty;
        var helps: std.ArrayList([]const u8) = .empty;
        for (command.subcommands) |sub| {
            labels.append(app.arena, sub.name) catch app.outOfMemory();
            helps.append(app.arena, sub.about) catch app.outOfMemory();
        }
        appendRows(&out, labels.items, helps.items);
    }

    if (command.positionals.len > 0) {
        out.appendSlice(app.arena, "\nArguments:\n") catch app.outOfMemory();
        var labels: std.ArrayList([]const u8) = .empty;
        var helps: std.ArrayList([]const u8) = .empty;
        for (command.positionals) |positional| {
            if (positional.many) {
                labels.append(app.arena, app.print("<{s}>...", .{positional.name})) catch app.outOfMemory();
            } else if (positional.required) {
                labels.append(app.arena, app.print("<{s}>", .{positional.name})) catch app.outOfMemory();
            } else {
                labels.append(app.arena, app.print("[{s}]", .{positional.name})) catch app.outOfMemory();
            }
            helps.append(app.arena, positional.help) catch app.outOfMemory();
        }
        appendRows(&out, labels.items, helps.items);
    }

    out.appendSlice(app.arena, "\nOptions:\n") catch app.outOfMemory();
    var labels: std.ArrayList([]const u8) = .empty;
    var helps: std.ArrayList([]const u8) = .empty;
    for (command.flags) |flag| {
        labels.append(app.arena, flagLabel(flag)) catch app.outOfMemory();
        var help = flag.help;
        if (flag.default) |default| {
            help = app.print("{s} [default: {s}]", .{ help, default });
        }
        helps.append(app.arena, help) catch app.outOfMemory();
    }
    labels.append(app.arena, flagLabel(json_flag)) catch app.outOfMemory();
    helps.append(app.arena, json_flag.help) catch app.outOfMemory();
    labels.append(app.arena, flagLabel(help_flag)) catch app.outOfMemory();
    helps.append(app.arena, help_flag.help) catch app.outOfMemory();
    if (command == &root_command) {
        labels.append(app.arena, flagLabel(version_flag)) catch app.outOfMemory();
        helps.append(app.arena, version_flag.help) catch app.outOfMemory();
    }
    appendRows(&out, labels.items, helps.items);
    return out.items;
}

fn printHelp(command: *const Command, path: []const u8) noreturn {
    ui.writeStdout(helpText(command, path));
    std.process.exit(0);
}

fn usageError(command: *const Command, path: []const u8, message: []const u8) noreturn {
    ui.writeStderr(app.print(
        "{s} {s}\n\n{s}\n\nFor more information, try '--help'.\n",
        .{ ui.paintStderr("error:", .red), message, usageLine(command, path) },
    ));
    std.process.exit(2);
}

fn findSubcommand(command: *const Command, name: []const u8) ?*const Command {
    for (command.subcommands) |*sub| {
        if (app.eql(sub.name, name)) {
            return sub;
        }
    }
    return null;
}

fn findLong(command: *const Command, name: []const u8) ?Flag {
    for (command.flags) |flag| {
        if (app.eql(flag.long, name)) {
            return flag;
        }
    }
    return null;
}

fn findShort(command: *const Command, short: u8) ?Flag {
    for (command.flags) |flag| {
        if (flag.short) |letter| {
            if (letter == short) {
                return flag;
            }
        }
    }
    return null;
}

fn parse(tokens: []const []const u8) Parsed {
    var filtered: std.ArrayList([]const u8) = .empty;
    var passthrough = false;
    for (tokens) |token| {
        if (!passthrough and app.eql(token, "--")) {
            passthrough = true;
        }
        if (!passthrough and app.eql(token, "--json")) {
            ui.json_mode = true;
            continue;
        }
        filtered.append(app.arena, token) catch app.outOfMemory();
    }
    const items = filtered.items;

    var command: *const Command = &root_command;
    var path: []const u8 = "rever";
    var index: usize = 0;
    while (command.subcommands.len > 0) {
        if (index >= items.len) {
            if (command.default_subcommand) |name| {
                command = findSubcommand(command, name).?;
                path = app.print("{s} {s}", .{ path, name });
                break;
            }
            ui.writeStderr(helpText(command, path));
            std.process.exit(2);
        }
        const token = items[index];
        if (app.eql(token, "-h") or app.eql(token, "--help")) {
            printHelp(command, path);
        }
        if (command == &root_command and (app.eql(token, "-V") or app.eql(token, "--version"))) {
            ui.writeStdout("rever " ++ app.version ++ "\n");
            std.process.exit(0);
        }
        if (app.eql(token, "help")) {
            var target = command;
            var target_path = path;
            for (items[index + 1 ..]) |name| {
                const next = findSubcommand(target, name) orelse usageError(command, path, app.print("unrecognized subcommand '{s}'", .{name}));
                target = next;
                target_path = app.print("{s} {s}", .{ target_path, name });
            }
            printHelp(target, target_path);
        }
        const next = findSubcommand(command, token) orelse {
            if (std.mem.startsWith(u8, token, "-")) {
                usageError(command, path, app.print("unexpected argument '{s}' found", .{token}));
            }
            usageError(command, path, app.print("unrecognized subcommand '{s}'", .{token}));
        };
        command = next;
        path = app.print("{s} {s}", .{ path, token });
        index += 1;
    }

    var args: Args = .{};
    var positionals: std.ArrayList([]const u8) = .empty;
    var only_positionals = false;
    while (index < items.len) : (index += 1) {
        const token = items[index];
        if (!only_positionals and app.eql(token, "--")) {
            only_positionals = true;
            continue;
        }
        if (only_positionals or token.len < 2 or token[0] != '-') {
            positionals.append(app.arena, token) catch app.outOfMemory();
            continue;
        }
        if (app.eql(token, "-h") or app.eql(token, "--help")) {
            printHelp(command, path);
        }
        var flag: Flag = undefined;
        var attached: ?[]const u8 = null;
        if (std.mem.startsWith(u8, token, "--")) {
            var name = token[2..];
            if (std.mem.findScalar(u8, name, '=')) |equals| {
                attached = name[equals + 1 ..];
                name = name[0..equals];
            }
            flag = findLong(command, name) orelse usageError(command, path, app.print("unexpected argument '{s}' found", .{token}));
        } else {
            flag = findShort(command, token[1]) orelse usageError(command, path, app.print("unexpected argument '{s}' found", .{token}));
            if (token.len > 2) {
                attached = token[2..];
                if (attached.?[0] == '=') {
                    attached = attached.?[1..];
                }
            }
        }
        if (flag.value) |value_name| {
            var given: []const u8 = undefined;
            if (attached) |inline_value| {
                given = inline_value;
            } else if (index + 1 < items.len) {
                index += 1;
                given = items[index];
            } else {
                usageError(command, path, app.print("a value is required for '--{s} <{s}>' but none was supplied", .{ flag.long, value_name }));
            }
            args.values.put(app.arena, flag.long, given) catch app.outOfMemory();
        } else {
            if (attached != null) {
                usageError(command, path, app.print("unexpected value for '--{s}'", .{flag.long}));
            }
            args.values.put(app.arena, flag.long, "true") catch app.outOfMemory();
        }
    }

    var position: usize = 0;
    for (command.positionals) |positional| {
        if (positional.many) {
            if (position >= positionals.items.len and positional.required) {
                usageError(command, path, app.print("the following required arguments were not provided:\n  <{s}>...", .{positional.name}));
            }
            args.rest = positionals.items[position..];
            position = positionals.items.len;
            continue;
        }
        if (position < positionals.items.len) {
            args.values.put(app.arena, positional.name, positionals.items[position]) catch app.outOfMemory();
            position += 1;
        } else if (positional.required) {
            usageError(command, path, app.print("the following required arguments were not provided:\n  <{s}>", .{positional.name}));
        }
    }
    if (position < positionals.items.len) {
        usageError(command, path, app.print("unexpected argument '{s}' found", .{positionals.items[position]}));
    }

    for (command.flags) |flag| {
        if (flag.default) |default| {
            if (!args.has(flag.long)) {
                args.values.put(app.arena, flag.long, default) catch app.outOfMemory();
            }
        }
    }
    for (command.flags) |flag| {
        if (flag.required and !args.has(flag.long)) {
            usageError(command, path, app.print("the following required arguments were not provided:\n  {s}", .{std.mem.trimStart(u8, flagLabel(flag), " ")}));
        }
    }

    return .{ .command = command, .path = path, .args = args };
}

fn describe(failure: anyerror) []const u8 {
    switch (failure) {
        error.FileNotFound => return "File or folder not found.",
        error.AccessDenied, error.PermissionDenied => return "Permission denied.",
        error.IsDir => return "Expected a file but found a folder.",
        error.NotDir => return "Expected a folder but found a file.",
        error.NoSpaceLeft => return "No space left on the device.",
        error.NameTooLong => return "A file name is too long.",
        error.OutOfMemory => return "Out of memory.",
        else => return app.print("Unexpected error: {s}", .{@errorName(failure)}),
    }
}

pub fn main(init: std.process.Init) void {
    app.io = init.io;
    app.arena = init.arena.allocator();
    app.gpa = init.gpa;
    app.environ = init.environ_map;
    ui.init();

    const argv = init.minimal.args.toSlice(app.arena) catch app.outOfMemory();
    var tokens: std.ArrayList([]const u8) = .empty;
    if (argv.len > 1) {
        for (argv[1..]) |token| {
            tokens.append(app.arena, token) catch app.outOfMemory();
        }
    }
    const parsed = parse(tokens.items);
    const run = parsed.command.run orelse printHelp(parsed.command, parsed.path);
    run(&parsed.args) catch |failure| {
        if (failure == error.Cli) {
            ui.fail(app.error_message);
        }
        ui.fail(describe(failure));
    };
    api.deinit();
}
