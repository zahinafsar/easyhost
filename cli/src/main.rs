mod api;
mod commands;
mod config;
mod error;
mod project;
mod studio;
mod ui;

use clap::{Args, Parser, Subcommand, ValueEnum};

use commands::{apps, auth, billing, build, db, deploy, domains, env, github, members, projects, skill, storage, update};
use error::Result;
use project::Scope;

#[derive(Parser)]
#[command(name = "rever", version, about = "Reverhost from the terminal: deploy apps and manage storage and databases")]
struct Cli {
    #[arg(long, global = true, help = "Print machine-readable JSON")]
    json: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Args)]
struct ProjectArgs {
    #[arg(short, long, value_name = "slug", help = "Project slug (defaults to the linked project)")]
    project: Option<String>,
}

impl ProjectArgs {
    fn scope(&self) -> Scope {
        Scope { project: self.project.clone(), app: None }
    }
}

#[derive(Args)]
struct DbArgs {
    #[arg(short, long, value_name = "slug", help = "Project slug (defaults to the linked project)")]
    project: Option<String>,
    #[arg(long, value_name = "name", help = "Database name (defaults to the only database)")]
    db: Option<String>,
}

impl DbArgs {
    fn scope(&self) -> Scope {
        Scope { project: self.project.clone(), app: None }
    }
}

#[derive(Args)]
struct BucketArgs {
    #[arg(short, long, value_name = "slug", help = "Project slug (defaults to the linked project)")]
    project: Option<String>,
    #[arg(long, value_name = "name", help = "Bucket name (defaults to the only bucket)")]
    bucket: Option<String>,
}

impl BucketArgs {
    fn scope(&self) -> Scope {
        Scope { project: self.project.clone(), app: None }
    }
}

#[derive(Args)]
struct AppArgs {
    #[arg(short, long, value_name = "slug", help = "Project slug (defaults to the linked project)")]
    project: Option<String>,
    #[arg(short, long, value_name = "slug", help = "App slug or ID (defaults to the linked or only app)")]
    app: Option<String>,
}

impl AppArgs {
    fn scope(&self) -> Scope {
        Scope { project: self.project.clone(), app: self.app.clone() }
    }
}

#[derive(Subcommand)]
enum Command {
    #[command(about = "Open the Reverhost dashboard in your terminal")]
    Studio(ProjectArgs),
    #[command(about = "Create an account")]
    Register {
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        email: Option<String>,
        #[arg(long)]
        password: Option<String>,
        #[arg(long, value_name = "url", help = "API URL")]
        api: Option<String>,
    },
    #[command(about = "Log in")]
    Login {
        #[arg(long)]
        email: Option<String>,
        #[arg(long)]
        password: Option<String>,
        #[arg(long, value_name = "url", help = "API URL")]
        api: Option<String>,
    },
    #[command(about = "Log out")]
    Logout,
    #[command(about = "Show the logged in user")]
    Whoami,
    #[command(about = "Verify your email with the 6-digit code")]
    Verify { code: String },
    #[command(about = "Email a new verification code")]
    ResendVerification,
    #[command(about = "Email a password reset link")]
    ForgotPassword {
        #[arg(long)]
        email: Option<String>,
    },
    #[command(subcommand, about = "Manage projects")]
    Projects(ProjectsCommand),
    #[command(about = "Link the current folder to a project")]
    Link(AppArgs),
    #[command(about = "Upload and deploy the app in this folder")]
    Deploy {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, help = "Stream the build log")]
        verbose: bool,
    },
    #[command(about = "Rebuild the latest source (upload or GitHub commit)")]
    Redeploy {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, help = "Stream the build log")]
        verbose: bool,
    },
    #[command(about = "Start a stopped app or wake a sleeping one")]
    Start(AppArgs),
    #[command(about = "Stop the running app")]
    Stop(AppArgs),
    #[command(about = "Show runtime logs")]
    Logs {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, value_name = "lines", default_value = "200", help = "Number of lines")]
        tail: String,
    },
    #[command(subcommand, about = "Deployments and build logs")]
    Deployments(DeploymentsCommand),
    #[command(subcommand, about = "Environment variables (applied on the next deploy)")]
    Env(EnvCommand),
    #[command(subcommand, about = "Build settings: root directory and the Dockerfile every deploy builds with")]
    Build(BuildCommand),
    #[command(subcommand, about = "Custom domains")]
    Domains(DomainsCommand),
    #[command(subcommand, about = "Deploy from a GitHub repository on every push")]
    Github(GithubCommand),
    #[command(subcommand, about = "Manage the apps in a project")]
    Apps(AppsCommand),
    #[command(about = "Plan, usage and your subscription")]
    Billing {
        #[command(subcommand)]
        command: Option<BillingCommand>,
    },
    #[command(subcommand, about = "S3 compatible storage")]
    Storage(StorageCommand),
    #[command(subcommand, about = "Postgres databases")]
    Db(DbCommand),
    #[command(subcommand, about = "Project members and invites")]
    Members(MembersCommand),
    #[command(about = "Accept a project invite")]
    AcceptInvite {
        #[arg(value_name = "token-or-url", help = "Invite link or token from the email")]
        token: String,
    },
    #[command(subcommand, about = "Agent skill")]
    Skill(SkillCommand),
    #[command(about = "Update rever to the latest release")]
    Update {
        #[arg(long, value_name = "version", help = "Install this version instead of the latest")]
        version: Option<String>,
        #[arg(long, help = "Only check whether a newer version exists")]
        check: bool,
    },
}

#[derive(Subcommand)]
enum ProjectsCommand {
    #[command(about = "List projects")]
    List,
    #[command(about = "Create a project for apps and shared services")]
    Create {
        name: String,
        #[arg(long, help = "Link the current folder to it")]
        link: bool,
    },
    #[command(about = "Show project details")]
    Info(ProjectArgs),
    #[command(about = "Rename a project")]
    Rename {
        name: String,
        #[command(flatten)]
        scope: ProjectArgs,
    },
    #[command(about = "Delete a project and everything in it")]
    Delete {
        #[command(flatten)]
        scope: ProjectArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum DeploymentsCommand {
    #[command(about = "List recent deployments")]
    List(AppArgs),
    #[command(about = "Show a build log (latest by default)")]
    Log {
        #[arg(value_name = "deploymentId")]
        deployment_id: Option<String>,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Stop a queued or running build (the active one by default)")]
    Stop {
        #[arg(value_name = "deploymentId")]
        deployment_id: Option<String>,
        #[command(flatten)]
        scope: AppArgs,
    },
}

#[derive(Subcommand)]
enum EnvCommand {
    #[command(about = "List variables")]
    List(AppArgs),
    #[command(about = "Set variables")]
    Set {
        #[arg(required = true, value_name = "pairs", help = "KEY=VALUE pairs")]
        pairs: Vec<String>,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Remove variables")]
    Unset {
        #[arg(required = true, value_name = "keys")]
        keys: Vec<String>,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Merge variables from a .env file")]
    Import {
        file: String,
        #[command(flatten)]
        scope: AppArgs,
    },
}

#[derive(Subcommand)]
enum BuildCommand {
    #[command(about = "Show the root directory and Dockerfile")]
    Show(AppArgs),
    #[command(about = "Change the root directory (build context)")]
    Set {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(
            long,
            value_name = "dir",
            help = "Folder with the app, relative to the project root (\"\" for the root)"
        )]
        root_dir: Option<String>,
    },
    #[command(about = "Clear the root directory and Dockerfile")]
    Reset(AppArgs),
    #[command(subcommand, about = "The Dockerfile stored on the app (a Dockerfile in your repo is ignored)")]
    Dockerfile(DockerfileCommand),
}

#[derive(Subcommand)]
enum DockerfileCommand {
    #[command(about = "Print the Dockerfile")]
    Show(AppArgs),
    #[command(about = "Save a Dockerfile")]
    Set {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(short, long, value_name = "path", help = "Dockerfile to upload (\"-\" reads stdin)")]
        file: String,
    },
    #[command(about = "List templates, print one, or save one with --apply")]
    Template {
        #[arg(help = "node, bun, python, go, ruby, php, rust or zig")]
        id: Option<String>,
        #[arg(long, help = "Save the template as the app's Dockerfile")]
        apply: bool,
        #[command(flatten)]
        scope: AppArgs,
    },
}

#[derive(Subcommand)]
enum DomainsCommand {
    #[command(about = "List domains and the DNS target")]
    List(AppArgs),
    #[command(about = "Add a domain")]
    Add {
        hostname: String,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Check DNS and issue HTTPS")]
    Verify {
        hostname: String,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Remove a domain")]
    Remove {
        hostname: String,
        #[command(flatten)]
        scope: AppArgs,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum Toggle {
    On,
    Off,
}

#[derive(Subcommand)]
enum GithubCommand {
    #[command(about = "Show the connected repository and branch")]
    Status(AppArgs),
    #[command(about = "Connect a repository: deploys now and on every push to the branch")]
    Connect {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, value_name = "owner/name", help = "Repository")]
        repo: Option<String>,
        #[arg(long, value_name = "branch", help = "Branch (defaults to the repository's default branch)")]
        branch: Option<String>,
        #[arg(long, help = "Only deploy with `rever github deploy`, not on push")]
        no_auto_deploy: bool,
    },
    #[command(about = "Turn deploy on push on or off")]
    AutoDeploy {
        #[arg(value_enum)]
        state: Toggle,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Build and deploy the newest commit of the branch")]
    Deploy {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, help = "Stream the build log")]
        verbose: bool,
    },
    #[command(about = "Stop deploying from GitHub")]
    Disconnect {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum AppsCommand {
    #[command(about = "List apps in a project")]
    List(ProjectArgs),
    #[command(about = "Create an app")]
    Create {
        name: String,
        #[command(flatten)]
        scope: ProjectArgs,
    },
    #[command(about = "Rename an app")]
    Rename {
        name: String,
        #[command(flatten)]
        scope: AppArgs,
    },
    #[command(about = "Move an app to another project you own")]
    Transfer {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, value_name = "project", help = "Target project slug or ID")]
        to: String,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
    #[command(about = "Delete one app and its deployments")]
    Delete {
        #[command(flatten)]
        scope: AppArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
}

#[derive(Clone, Copy, ValueEnum)]
enum Access {
    Public,
    Private,
}

#[derive(Clone, Copy, ValueEnum)]
enum PaidPlan {
    Pro,
    Enterprise,
}

impl PaidPlan {
    fn id(self) -> &'static str {
        match self {
            PaidPlan::Pro => "PRO",
            PaidPlan::Enterprise => "ENTERPRISE",
        }
    }
}

#[derive(Subcommand)]
enum BillingCommand {
    #[command(about = "Show your plan, limits and usage")]
    Show,
    #[command(about = "Print a checkout link for a paid plan")]
    Upgrade {
        #[arg(value_enum, default_value = "pro", help = "Plan")]
        plan: PaidPlan,
    },
    #[command(about = "Switch your subscription between Pro and Enterprise")]
    Change {
        #[arg(value_enum, help = "Plan")]
        plan: PaidPlan,
    },
    #[command(about = "Print a checkout link to buy AI tokens")]
    Tokens {
        #[arg(help = "Number of tokens")]
        amount: String,
    },
    #[command(about = "Cancel the subscription at the end of the billing period")]
    Cancel,
    #[command(about = "Undo a scheduled cancellation")]
    Resume,
    #[command(about = "Print the link to manage or cancel your subscription")]
    Portal,
}

#[derive(Subcommand)]
enum StorageCommand {
    #[command(about = "Show the bucket and S3 credentials")]
    Info(BucketArgs),
    #[command(about = "List the project's buckets")]
    List(ProjectArgs),
    #[command(about = "Create a bucket in the project")]
    Create {
        name: String,
        #[command(flatten)]
        scope: ProjectArgs,
    },
    #[command(about = "Replace the S3 access keys")]
    RotateKeys(BucketArgs),
    #[command(about = "Make the bucket public (files readable by URL) or private")]
    Access {
        #[arg(value_enum)]
        access: Access,
        #[command(flatten)]
        scope: BucketArgs,
    },
    #[command(about = "List files")]
    Ls {
        prefix: Option<String>,
        #[command(flatten)]
        scope: BucketArgs,
    },
    #[command(about = "Upload files")]
    Upload {
        #[arg(required = true)]
        files: Vec<String>,
        #[arg(long, value_name = "path", help = "Folder, e.g. images/")]
        prefix: Option<String>,
        #[command(flatten)]
        scope: BucketArgs,
    },
    #[command(about = "Download a file")]
    Download {
        key: String,
        output: Option<String>,
        #[command(flatten)]
        scope: BucketArgs,
    },
    #[command(about = "Delete a file")]
    Rm {
        key: String,
        #[command(flatten)]
        scope: BucketArgs,
    },
    #[command(about = "Delete the bucket and all files")]
    Delete {
        #[command(flatten)]
        scope: BucketArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum DbCommand {
    #[command(about = "Show connection strings and tables")]
    Info(DbArgs),
    #[command(about = "List the project's databases")]
    List(ProjectArgs),
    #[command(about = "Create a database in the project")]
    Create {
        name: String,
        #[command(flatten)]
        scope: ProjectArgs,
    },
    #[command(about = "Run SQL")]
    Query {
        sql: Option<String>,
        #[arg(long, value_name = "file", help = "Read SQL from a file")]
        file: Option<String>,
        #[command(flatten)]
        scope: DbArgs,
    },
    #[command(about = "Browse a table")]
    Rows {
        table: String,
        #[arg(long, value_name = "n", default_value = "1", help = "Page")]
        page: String,
        #[command(flatten)]
        scope: DbArgs,
    },
    #[command(about = "Rotate the database password")]
    ResetPassword(DbArgs),
    #[command(about = "Delete the database and its data")]
    Delete {
        #[command(flatten)]
        scope: DbArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum MembersCommand {
    #[command(about = "List the owner, members and pending invites")]
    List(ProjectArgs),
    #[command(about = "Invite someone by email (owner only)")]
    Invite {
        email: String,
        #[command(flatten)]
        scope: ProjectArgs,
    },
    #[command(about = "Revoke a pending invite (owner only)")]
    Revoke {
        email: String,
        #[command(flatten)]
        scope: ProjectArgs,
    },
    #[command(about = "Remove a member (owner only)")]
    Remove {
        email: String,
        #[command(flatten)]
        scope: ProjectArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
    #[command(about = "Leave a project you were invited to")]
    Leave {
        #[command(flatten)]
        scope: ProjectArgs,
        #[arg(long, help = "Confirm")]
        yes: bool,
    },
}

#[derive(Subcommand)]
enum SkillCommand {
    #[command(about = "Install the Reverhost agent skill")]
    Install {
        #[arg(long, value_name = "agent", help = "Target agent: claude, codex or cursor")]
        agent: Option<String>,
        #[arg(long, help = "Install to the agent's home skills folder for all projects")]
        global: bool,
        #[arg(long, help = "Install to the agent's skills folder in the current project")]
        local: bool,
    },
}

fn run(command: Command) -> Result<()> {
    match command {
        Command::Studio(scope) => studio::run(&scope.scope()),
        Command::Register { name, email, password, api } => auth::register(name, email, password, api),
        Command::Login { email, password, api } => auth::login(email, password, api),
        Command::Logout => auth::logout(),
        Command::Whoami => auth::whoami(),
        Command::Verify { code } => auth::verify(code),
        Command::ResendVerification => auth::resend_verification(),
        Command::ForgotPassword { email } => auth::forgot_password(email),
        Command::Projects(command) => match command {
            ProjectsCommand::List => projects::list_projects(),
            ProjectsCommand::Create { name, link } => projects::create_project(name, link),
            ProjectsCommand::Info(scope) => projects::project_info(&scope.scope()),
            ProjectsCommand::Rename { name, scope } => projects::rename_project(name, &scope.scope()),
            ProjectsCommand::Delete { scope, yes } => projects::delete_project(&scope.scope(), yes),
        },
        Command::Link(scope) => projects::link(&scope.scope()),
        Command::Deploy { scope, verbose } => deploy::deploy(&scope.scope(), verbose),
        Command::Redeploy { scope, verbose } => deploy::redeploy(&scope.scope(), verbose),
        Command::Start(scope) => projects::set_running(&scope.scope(), "start"),
        Command::Stop(scope) => projects::set_running(&scope.scope(), "stop"),
        Command::Logs { scope, tail } => projects::logs(&scope.scope(), tail),
        Command::Deployments(command) => match command {
            DeploymentsCommand::List(scope) => deploy::list_deployments(&scope.scope()),
            DeploymentsCommand::Log { deployment_id, scope } => deploy::deployment_log(deployment_id, &scope.scope()),
            DeploymentsCommand::Stop { deployment_id, scope } => deploy::stop_deployment(deployment_id, &scope.scope()),
        },
        Command::Env(command) => match command {
            EnvCommand::List(scope) => env::list_env(&scope.scope()),
            EnvCommand::Set { pairs, scope } => env::set_env(pairs, &scope.scope()),
            EnvCommand::Unset { keys, scope } => env::unset_env(keys, &scope.scope()),
            EnvCommand::Import { file, scope } => env::import_env(file, &scope.scope()),
        },
        Command::Build(command) => match command {
            BuildCommand::Show(scope) => build::show_build(&scope.scope()),
            BuildCommand::Set { scope, root_dir } => build::set_build(&scope.scope(), root_dir),
            BuildCommand::Reset(scope) => build::reset_build(&scope.scope()),
            BuildCommand::Dockerfile(command) => match command {
                DockerfileCommand::Show(scope) => build::show_dockerfile(&scope.scope()),
                DockerfileCommand::Set { scope, file } => build::set_dockerfile(&scope.scope(), file),
                DockerfileCommand::Template { id, apply, scope } => {
                    build::dockerfile_template(id, apply, &scope.scope())
                }
            },
        },
        Command::Github(command) => match command {
            GithubCommand::Status(scope) => github::status(&scope.scope()),
            GithubCommand::Connect { scope, repo, branch, no_auto_deploy } => {
                github::connect(&scope.scope(), repo, branch, no_auto_deploy)
            }
            GithubCommand::AutoDeploy { state, scope } => github::auto_deploy(&scope.scope(), matches!(state, Toggle::On)),
            GithubCommand::Deploy { scope, verbose } => deploy::deploy_from_github(&scope.scope(), verbose),
            GithubCommand::Disconnect { scope, yes } => github::disconnect(&scope.scope(), yes),
        },
        Command::Domains(command) => match command {
            DomainsCommand::List(scope) => domains::list_domains(&scope.scope()),
            DomainsCommand::Add { hostname, scope } => domains::add_domain(hostname, &scope.scope()),
            DomainsCommand::Verify { hostname, scope } => domains::verify_domain(hostname, &scope.scope()),
            DomainsCommand::Remove { hostname, scope } => domains::remove_domain(hostname, &scope.scope()),
        },
        Command::Apps(command) => match command {
            AppsCommand::List(scope) => apps::list_apps(&scope.scope()),
            AppsCommand::Create { name, scope } => apps::create_app(name, &scope.scope()),
            AppsCommand::Rename { name, scope } => apps::rename_app(name, &scope.scope()),
            AppsCommand::Transfer { scope, to, yes } => apps::transfer_app(&scope.scope(), to, yes),
            AppsCommand::Delete { scope, yes } => apps::delete_app(&scope.scope(), yes),
        },
        Command::Billing { command } => match command.unwrap_or(BillingCommand::Show) {
            BillingCommand::Show => billing::show_billing(),
            BillingCommand::Upgrade { plan } => billing::upgrade_billing(plan.id()),
            BillingCommand::Change { plan } => billing::change_plan(plan.id()),
            BillingCommand::Tokens { amount } => billing::buy_tokens(amount),
            BillingCommand::Cancel => billing::cancel_billing(),
            BillingCommand::Resume => billing::resume_billing(),
            BillingCommand::Portal => billing::billing_portal(),
        },
        Command::Storage(command) => match command {
            StorageCommand::Info(scope) => storage::storage_info(&scope.scope(), scope.bucket),
            StorageCommand::List(scope) => storage::list_buckets(&scope.scope()),
            StorageCommand::Create { name, scope } => storage::create_storage(name, &scope.scope()),
            StorageCommand::RotateKeys(scope) => storage::rotate_storage_keys(&scope.scope(), scope.bucket),
            StorageCommand::Access { access, scope } => {
                storage::set_storage_access(matches!(access, Access::Public), &scope.scope(), scope.bucket)
            }
            StorageCommand::Ls { prefix, scope } => storage::list_storage(prefix, &scope.scope(), scope.bucket),
            StorageCommand::Upload { files, prefix, scope } => {
                storage::upload_storage(files, prefix, &scope.scope(), scope.bucket)
            }
            StorageCommand::Download { key, output, scope } => {
                storage::download_storage(key, output, &scope.scope(), scope.bucket)
            }
            StorageCommand::Rm { key, scope } => storage::remove_storage_object(key, &scope.scope(), scope.bucket),
            StorageCommand::Delete { scope, yes } => storage::delete_storage(&scope.scope(), scope.bucket, yes),
        },
        Command::Db(command) => match command {
            DbCommand::Info(scope) => db::database_info(&scope.scope(), scope.db),
            DbCommand::List(scope) => db::list_databases(&scope.scope()),
            DbCommand::Create { name, scope } => db::create_database(name, &scope.scope()),
            DbCommand::Query { sql, file, scope } => db::query_database(sql, file, &scope.scope(), scope.db),
            DbCommand::Rows { table, page, scope } => db::table_rows(table, page, &scope.scope(), scope.db),
            DbCommand::ResetPassword(scope) => db::reset_database_password(&scope.scope(), scope.db),
            DbCommand::Delete { scope, yes } => db::delete_database(&scope.scope(), scope.db, yes),
        },
        Command::Members(command) => match command {
            MembersCommand::List(scope) => members::list_members(&scope.scope()),
            MembersCommand::Invite { email, scope } => members::invite_member(email, &scope.scope()),
            MembersCommand::Revoke { email, scope } => members::revoke_invite(email, &scope.scope()),
            MembersCommand::Remove { email, scope, yes } => members::remove_member(email, &scope.scope(), yes),
            MembersCommand::Leave { scope, yes } => members::leave_project(&scope.scope(), yes),
        },
        Command::AcceptInvite { token } => members::accept_invite(token),
        Command::Skill(SkillCommand::Install { agent, global, local }) => skill::install_skill(agent, global, local),
        Command::Update { version, check } => update::update(version, check),
    }
}

fn main() {
    let cli = Cli::parse();
    ui::set_json_mode(cli.json);
    if let Err(error) = run(cli.command) {
        ui::fail(&error.message);
    }
}
