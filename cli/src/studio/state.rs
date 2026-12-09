use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::time::{Duration, Instant};

use ratatui::layout::Rect;
use reqwest::Method;
use reqwest::blocking::multipart::{Form, Part};
use serde_json::{Map, Value, json};

use crate::api::{self, Body, encode_component, list, query, s};
use crate::commands::deploy::{is_ignored, pack_source};
use crate::commands::env::parse_dotenv;
use crate::error::{CliError, Result};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Load {
    Me,
    Projects,
    Apps,
    AppDetail,
    Deployment,
    Logs,
    Templates,
    Buckets,
    Objects,
    Databases,
    Database,
    Rows,
    Members,
    Billing,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Section {
    Apps,
    Storage,
    Databases,
    Members,
    Settings,
    Subscription,
}

pub const NAV: [(&str, Option<Section>); 7] = [
    ("Apps", Some(Section::Apps)),
    ("Storage", Some(Section::Storage)),
    ("Databases", Some(Section::Databases)),
    ("Members", Some(Section::Members)),
    ("Settings", Some(Section::Settings)),
    ("Subscription", Some(Section::Subscription)),
    ("Help & Support", None),
];

pub const HELP_URL: &str = "https://reverhost.com/contact";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AppTab {
    Deployments,
    Logs,
    Env,
    Build,
    Domains,
    Settings,
}

impl AppTab {
    pub fn label(self) -> &'static str {
        match self {
            AppTab::Deployments => "Deployments",
            AppTab::Logs => "Runtime logs",
            AppTab::Env => "Environment",
            AppTab::Build => "Build",
            AppTab::Domains => "Domains",
            AppTab::Settings => "Settings",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum DbTab {
    Tables,
    Sql,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    Sidebar,
    Main,
}

#[derive(Clone, Debug)]
pub enum Action {
    Nav(usize),
    Project,
    Logout,
    Key(char),
    Tab(usize),
    Row(u8, usize),
    Field(usize),
    Pick(usize),
    Ok,
    Cancel,
}

pub type Hits = Vec<(Rect, Action)>;

pub enum After {
    Nothing,
    OpenUrl,
    BackToApps,
    ProjectCreated,
    ProjectGone,
    Query,
    Deployment,
    Template(String),
    EnvSaved,
    BucketDeleted,
    DatabaseDeleted,
    BucketCreated,
    DatabaseCreated,
}

pub enum Tag {
    Load(Load),
    Mutation { message: String, reload: Vec<Load>, after: After },
}

pub struct Reply {
    pub generation: u64,
    pub tag: Tag,
    pub result: Result<Value>,
}

pub enum Payload {
    None,
    Json(Value),
    Upload { file: PathBuf, prefix: String },
    Source(PathBuf),
}

#[derive(Clone)]
pub enum Submit {
    SwitchProject,
    NewProject,
    RenameProject,
    DeleteProject,
    Logout,
    NewApp,
    NewAppTemplate(String),
    DeleteApp,
    RenameApp,
    TransferApp,
    EnvAdd,
    EnvEdit(String),
    EnvRemove(String),
    EnvText,
    RootDir,
    Dockerfile,
    Template,
    AddDomain,
    RemoveDomain(String),
    CreateBucket,
    Upload,
    DeleteObject(String),
    RotateKeys,
    SetBucketAccess(bool),
    DeleteBucket,
    CreateDatabase,
    EditCell(Value, String),
    RunSql,
    ClearTable(String),
    ResetPassword,
    DeleteDatabase,
    Invite,
    RemoveMember(String),
    RevokeInvite(String),
    Leave,
    CancelPlan,
    ChangePlan(String),
    DeployBrowse(PathBuf),
    DeployPath,
}

pub struct Field {
    pub label: String,
    pub value: String,
}

pub enum Modal {
    Input { title: String, fields: Vec<Field>, focus: usize, submit: Submit },
    Editor { title: String, lines: Vec<String>, row: usize, col: usize, submit: Submit },
    Confirm { title: String, text: String, expect: Option<String>, typed: String, submit: Submit },
    Select { title: String, options: Vec<(String, String)>, index: usize, submit: Submit, action: Option<SelectAction> },
    Secrets { title: String, items: Vec<Secret>, index: usize, reveal: bool, rotate: Rotate },
    Help,
}

pub struct SelectAction {
    pub key: char,
    pub label: String,
    pub value: String,
}

pub struct Secret {
    pub label: String,
    pub value: String,
    pub hidden: bool,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Rotate {
    Keys,
    Password,
}

pub struct Toast {
    pub text: String,
    pub error: bool,
    pub at: Instant,
}

pub struct App {
    pub tx: Sender<Reply>,
    pub generation: u64,
    pub user: Value,
    pub projects: Vec<Value>,
    pub project: Value,
    pub section: Section,
    pub nav_index: usize,
    pub focus: Focus,
    pub data: HashMap<Load, Value>,
    pub loading: HashSet<Load>,
    pub errors: HashMap<Load, String>,
    pub busy: usize,
    pub modal: Option<Modal>,
    pub toast: Option<Toast>,
    pub hits: Hits,
    pub quit: bool,
    pub repaint: bool,
    pub logged_out: bool,
    pub frame: u64,
    pub mouse: Option<(u16, u16)>,
    pub last_poll: Instant,
    pub app_index: usize,
    pub app_id: Option<String>,
    pub app_tab: AppTab,
    pub dep_index: usize,
    pub dep_id: Option<String>,
    pub dep_open: bool,
    pub log_scroll: usize,
    pub env_draft: Option<Vec<(String, String)>>,
    pub env_index: usize,
    pub domain_index: usize,
    pub build_scroll: usize,
    pub reveal: bool,
    pub bucket_id: Option<String>,
    pub prefix: String,
    pub object_index: usize,
    pub db_id: Option<String>,
    pub db_open: bool,
    pub db_index: usize,
    pub bucket_open: bool,
    pub bucket_index: usize,
    pub db_tab: DbTab,
    pub db_pane: u8,
    pub table_index: usize,
    pub table: Option<String>,
    pub page: u64,
    pub row_index: usize,
    pub col_index: usize,
    pub sql: String,
    pub sql_result: Option<Value>,
    pub member_index: usize,
    pub deploy_dir: Option<PathBuf>,
}

fn perform(method: Method, path: String, payload: Payload, project: Option<String>) -> Result<Value> {
    let body = match payload {
        Payload::None => Body::Empty,
        Payload::Json(value) => Body::Json(value),
        Payload::Upload { file, prefix } => {
            let bytes = std::fs::read(&file)
                .map_err(|error| CliError::new(format!("Could not read {}: {error}", file.display())))?;
            let name = file.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
            let mut form =
                Form::new().part("file", Part::bytes(bytes).file_name(name).mime_str("application/octet-stream")?);
            if !prefix.is_empty() {
                form = form.text("prefix", prefix);
            }
            Body::Form(form)
        }
        Payload::Source(dir) => {
            if !dir.is_dir() {
                return Err(CliError::new(format!("{} is not a folder", dir.display())));
            }
            let archive = pack_source(&dir)?;
            let part = Part::bytes(archive).file_name("app.tgz").mime_str("application/octet-stream")?;
            Body::Form(Form::new().part("file", part))
        }
    };
    api::call(method, &path, body, project.as_deref())
}

pub fn open_url(url: &str) {
    if url.is_empty() {
        return;
    }
    let mut command = if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else if cfg!(target_os = "windows") {
        let mut command = std::process::Command::new("cmd");
        command.args(["/C", "start", ""]);
        command
    } else {
        std::process::Command::new("xdg-open")
    };
    let _ = command
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

fn base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in input.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(n >> 6) as usize & 63] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[n as usize & 63] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn short_path(path: &Path) -> String {
    if let Some(home) = dirs::home_dir()
        && let Ok(rest) = path.strip_prefix(&home)
    {
        if rest.as_os_str().is_empty() {
            return "~".to_string();
        }
        return format!("~/{}", rest.display());
    }
    path.display().to_string()
}

fn subfolders(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| !name.starts_with('.') && !is_ignored(name))
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names
}

fn expand_home(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/")
        && let Some(home) = dirs::home_dir()
    {
        return home.join(rest);
    }
    PathBuf::from(path)
}

pub fn is_active(status: &str) -> bool {
    status == "QUEUED" || status == "BUILDING" || status == "DEPLOYING"
}

impl App {
    pub fn new(tx: Sender<Reply>, user: Value, projects: Vec<Value>, project: Value) -> App {
        App {
            tx,
            generation: 0,
            user,
            projects,
            project,
            section: Section::Apps,
            nav_index: 0,
            focus: Focus::Main,
            data: HashMap::new(),
            loading: HashSet::new(),
            errors: HashMap::new(),
            busy: 0,
            modal: None,
            toast: None,
            hits: Vec::new(),
            quit: false,
            repaint: false,
            logged_out: false,
            frame: 0,
            mouse: None,
            last_poll: Instant::now(),
            app_index: 0,
            app_id: None,
            app_tab: AppTab::Deployments,
            dep_index: 0,
            dep_id: None,
            dep_open: false,
            log_scroll: 0,
            env_draft: None,
            env_index: 0,
            domain_index: 0,
            build_scroll: 0,
            reveal: false,
            bucket_id: None,
            bucket_open: false,
            bucket_index: 0,
            db_open: false,
            db_index: 0,
            prefix: String::new(),
            object_index: 0,
            db_id: None,
            db_tab: DbTab::Tables,
            db_pane: 0,
            table_index: 0,
            table: None,
            page: 1,
            row_index: 0,
            col_index: 0,
            sql: String::new(),
            sql_result: None,
            member_index: 0,
            deploy_dir: None,
        }
    }

    pub fn pid(&self) -> Option<String> {
        self.project["id"].as_str().map(String::from)
    }

    pub fn is_owner(&self) -> bool {
        s(&self.project, "role") == "owner"
    }

    pub fn get(&self, load: Load) -> Option<&Value> {
        self.data.get(&load)
    }

    pub fn notify(&mut self, text: impl Into<String>, error: bool) {
        self.toast = Some(Toast { text: text.into(), error, at: Instant::now() });
    }

    pub fn copy(&mut self, text: &str, label: &str) {
        let mut stdout = std::io::stdout();
        let _ = write!(stdout, "\x1b]52;c;{}\x07", base64(text.as_bytes()));
        let _ = stdout.flush();
        self.notify(format!("{label} copied"), false);
    }

    fn spawn(&self, tag: Tag, method: Method, path: String, payload: Payload) {
        let tx = self.tx.clone();
        let generation = self.generation;
        let project = self.pid();
        std::thread::spawn(move || {
            let result = perform(method, path, payload, project);
            let _ = tx.send(Reply { generation, tag, result });
        });
    }

    fn path_for(&self, load: Load) -> Option<String> {
        let project = self.pid();
        match load {
            Load::Me => Some("/auth/me".to_string()),
            Load::Projects => Some("/projects".to_string()),
            Load::Apps => project.map(|_| "/apps".to_string()),
            Load::AppDetail => self.app_id.as_ref().map(|id| format!("/apps/{id}")),
            Load::Deployment => match (&self.app_id, &self.dep_id) {
                (Some(app), Some(deployment)) => Some(format!("/apps/{app}/deployments/{deployment}")),
                _ => None,
            },
            Load::Logs => self.app_id.as_ref().map(|id| format!("/apps/{id}/logs?tail=300")),
            Load::Templates => Some("/apps/dockerfile-templates".to_string()),
            Load::Buckets => project.map(|_| "/storage/buckets".to_string()),
            Load::Objects => self
                .bucket_id
                .as_ref()
                .map(|id| format!("/storage/buckets/{id}/objects?{}", query(&[("prefix", &self.prefix)]))),
            Load::Databases => project.map(|_| "/databases".to_string()),
            Load::Database => self.db_id.as_ref().map(|id| format!("/databases/{id}")),
            Load::Rows => match (&self.db_id, &self.table) {
                (Some(id), Some(table)) => {
                    Some(format!("/databases/{id}/tables/{}/rows?page={}", encode_component(table), self.page))
                }
                _ => None,
            },
            Load::Members => project.map(|_| "/members".to_string()),
            Load::Billing => Some("/billing".to_string()),
        }
    }

    pub fn fetch(&mut self, load: Load) {
        if self.loading.contains(&load) {
            return;
        }
        let Some(path) = self.path_for(load) else {
            return;
        };
        self.loading.insert(load);
        self.spawn(Tag::Load(load), Method::GET, path, Payload::None);
    }

    fn refetch(&mut self, load: Load) {
        self.loading.remove(&load);
        self.fetch(load);
    }

    pub fn mutate(&mut self, method: Method, path: String, payload: Payload, message: &str, reload: Vec<Load>, after: After) {
        self.busy += 1;
        self.spawn(Tag::Mutation { message: message.to_string(), reload, after }, method, path, payload);
    }

    pub fn handle(&mut self, reply: Reply) {
        match reply.tag {
            Tag::Load(load) => {
                if reply.generation != self.generation {
                    return;
                }
                self.loading.remove(&load);
                match reply.result {
                    Ok(value) => {
                        self.errors.remove(&load);
                        self.data.insert(load, value);
                        self.loaded(load);
                    }
                    Err(error) => {
                        self.errors.insert(load, error.message);
                    }
                }
            }
            Tag::Mutation { message, reload, after } => {
                self.busy = self.busy.saturating_sub(1);
                match reply.result {
                    Ok(value) => {
                        let mut text = message;
                        if text.is_empty() {
                            text = s(&value, "message");
                        }
                        if !text.is_empty() {
                            self.notify(text, false);
                        }
                        self.after(after, &value);
                        if reply.generation == self.generation {
                            for load in reload {
                                self.refetch(load);
                            }
                        }
                    }
                    Err(error) => self.notify(error.message, true),
                }
            }
        }
    }

    fn loaded(&mut self, load: Load) {
        let value = self.data.get(&load).cloned().unwrap_or(Value::Null);
        match load {
            Load::Me => self.user = value["user"].clone(),
            Load::Projects => {
                self.projects = list(&value, "projects");
                let current = s(&self.project, "id");
                match self.projects.iter().find(|project| s(project, "id") == current).cloned() {
                    Some(project) => self.project = project,
                    None => {
                        let next = self.projects.first().cloned().unwrap_or(Value::Null);
                        self.switch_project(next);
                    }
                }
            }
            Load::Apps => {
                let count = list(&value, "apps").len();
                self.app_index = self.app_index.min(count.saturating_sub(1));
            }
            Load::AppDetail => {
                let deployments = list(&value, "deployments");
                let known = self.dep_id.as_ref().is_some_and(|id| deployments.iter().any(|item| &s(item, "id") == id));
                if !known {
                    self.dep_index = 0;
                    self.dep_id = deployments.first().map(|item| s(item, "id"));
                    self.data.remove(&Load::Deployment);
                    self.fetch(Load::Deployment);
                }
                self.domain_index = self.domain_index.min(list(&value, "domains").len().saturating_sub(1));
            }
            Load::Buckets => {
                let buckets = list(&value, "buckets");
                self.bucket_index = self.bucket_index.min(buckets.len().saturating_sub(1));
                let exists = self.bucket_id.as_ref().is_some_and(|id| buckets.iter().any(|bucket| &s(bucket, "id") == id));
                if self.bucket_open && !exists {
                    self.bucket_open = false;
                    self.bucket_id = None;
                    self.data.remove(&Load::Objects);
                }
            }
            Load::Objects => {
                let count = list(&value, "objects").len();
                self.object_index = self.object_index.min(count.saturating_sub(1));
            }
            Load::Databases => {
                let databases = list(&value, "databases");
                self.db_index = self.db_index.min(databases.len().saturating_sub(1));
                let exists = self.db_id.as_ref().is_some_and(|id| databases.iter().any(|database| &s(database, "id") == id));
                if self.db_open && !exists {
                    self.db_open = false;
                    self.db_id = None;
                    self.table = None;
                    self.data.remove(&Load::Database);
                    self.data.remove(&Load::Rows);
                }
            }
            Load::Database => {
                let tables = list(&value, "tables");
                let known = self.table.as_ref().is_some_and(|name| tables.iter().any(|item| &s(item, "name") == name));
                if !known {
                    self.table_index = 0;
                    self.table = tables.first().map(|item| s(item, "name"));
                    self.page = 1;
                    self.row_index = 0;
                    self.col_index = 0;
                    self.data.remove(&Load::Rows);
                    self.fetch(Load::Rows);
                }
            }
            Load::Members => {
                let count = 1 + list(&value, "members").len() + list(&value, "invites").len();
                self.member_index = self.member_index.min(count - 1);
            }
            _ => {}
        }
    }

    fn after(&mut self, after: After, value: &Value) {
        match after {
            After::Nothing => {}
            After::OpenUrl => open_url(&s(value, "url")),
            After::BackToApps => {
                self.app_id = None;
                self.data.remove(&Load::AppDetail);
                self.refetch(Load::Apps);
            }
            After::ProjectCreated => {
                let project = value["project"].clone();
                self.projects.push(project.clone());
                self.switch_project(project);
            }
            After::ProjectGone => {
                let current = s(&self.project, "id");
                self.projects.retain(|project| s(project, "id") != current);
                let next = self.projects.first().cloned().unwrap_or(Value::Null);
                self.switch_project(next);
            }
            After::Query => self.sql_result = Some(value["result"].clone()),
            After::Deployment => {
                self.app_tab = AppTab::Deployments;
                self.dep_index = 0;
                self.dep_id = value["deployment"]["id"].as_str().map(String::from);
                self.dep_open = true;
                self.log_scroll = 0;
                self.data.remove(&Load::Deployment);
                self.refetch(Load::Deployment);
            }
            After::Template(content) => {
                let id = s(&value["app"], "id");
                if !id.is_empty() {
                    self.mutate(
                        Method::PUT,
                        format!("/apps/{id}/build"),
                        Payload::Json(json!({ "dockerfile": content })),
                        "Dockerfile saved",
                        vec![Load::Apps],
                        After::Nothing,
                    );
                }
            }
            After::EnvSaved => self.env_draft = None,
            After::BucketCreated => self.open_bucket(s(&value["bucket"], "id")),
            After::DatabaseCreated => self.open_database(s(&value["database"], "id")),
            After::BucketDeleted => {
                self.bucket_open = false;
                self.bucket_id = None;
                self.data.remove(&Load::Objects);
            }
            After::DatabaseDeleted => {
                self.db_open = false;
                self.db_id = None;
                self.table = None;
                self.data.remove(&Load::Database);
                self.data.remove(&Load::Rows);
            }
        }
    }

    pub fn switch_project(&mut self, project: Value) {
        self.generation += 1;
        self.project = project;
        let keep = [Load::Me, Load::Projects, Load::Billing, Load::Templates];
        self.data.retain(|load, _| keep.contains(load));
        self.loading.retain(|load| keep.contains(load));
        self.errors.clear();
        self.app_id = None;
        self.app_index = 0;
        self.dep_id = None;
        self.env_draft = None;
        self.bucket_id = None;
        self.bucket_open = false;
        self.bucket_index = 0;
        self.prefix.clear();
        self.object_index = 0;
        self.db_id = None;
        self.db_open = false;
        self.db_index = 0;
        self.table = None;
        self.sql_result = None;
        self.member_index = 0;
        self.enter_section(self.section);
    }

    pub fn enter_section(&mut self, section: Section) {
        self.section = section;
        self.reveal = false;
        match section {
            Section::Apps => {
                self.app_id = None;
                self.refetch(Load::Apps);
                self.fetch(Load::Templates);
            }
            Section::Storage => {
                self.bucket_open = false;
                self.refetch(Load::Buckets);
            }
            Section::Databases => {
                self.db_open = false;
                self.refetch(Load::Databases);
            }
            Section::Members | Section::Settings => self.refetch(Load::Members),
            Section::Subscription => self.refetch(Load::Billing),
        }
    }

    pub fn open_bucket(&mut self, id: String) {
        if id.is_empty() {
            return;
        }
        self.bucket_id = Some(id);
        self.bucket_open = true;
        self.prefix.clear();
        self.object_index = 0;
        self.reveal = false;
        self.data.remove(&Load::Objects);
        self.refetch(Load::Objects);
    }

    pub fn open_database(&mut self, id: String) {
        if id.is_empty() {
            return;
        }
        self.db_id = Some(id);
        self.db_open = true;
        self.table = None;
        self.sql_result = None;
        self.reveal = false;
        self.data.remove(&Load::Database);
        self.data.remove(&Load::Rows);
        self.refetch(Load::Database);
    }

    pub fn open_app(&mut self, id: String) {
        self.app_id = Some(id);
        self.app_tab = AppTab::Deployments;
        self.dep_id = None;
        self.dep_open = false;
        self.dep_index = 0;
        self.env_draft = None;
        self.env_index = 0;
        self.domain_index = 0;
        self.log_scroll = 0;
        self.build_scroll = 0;
        self.reveal = false;
        self.data.remove(&Load::AppDetail);
        self.data.remove(&Load::Deployment);
        self.data.remove(&Load::Logs);
        self.refetch(Load::AppDetail);
    }

    pub fn poll(&mut self) {
        if self.last_poll.elapsed() < Duration::from_secs(2) {
            return;
        }
        self.last_poll = Instant::now();
        if self.section == Section::Apps && self.app_id.is_none() {
            let building = self
                .get(Load::Apps)
                .is_some_and(|data| list(data, "apps").iter().any(|app| is_active(&s(app, "status"))));
            if building {
                self.fetch(Load::Apps);
            }
        }
        if self.section == Section::Apps && self.app_id.is_some() {
            let building = self
                .get(Load::AppDetail)
                .is_some_and(|data| list(data, "deployments").iter().any(|item| is_active(&s(item, "status"))));
            if building {
                self.fetch(Load::AppDetail);
            }
            let following = self.get(Load::Deployment).is_none_or(|data| is_active(&s(&data["deployment"], "status")));
            if following && self.dep_open && self.app_tab == AppTab::Deployments {
                self.fetch(Load::Deployment);
            }
        }
    }

    pub fn current_app(&self) -> Value {
        self.get(Load::AppDetail).map(|data| data["app"].clone()).unwrap_or(Value::Null)
    }

    pub fn env_rows(&self) -> Vec<(String, String)> {
        if let Some(draft) = &self.env_draft {
            return draft.clone();
        }
        let app = self.current_app();
        let Some(env) = app["env"].as_object() else {
            return Vec::new();
        };
        env.iter().map(|(key, value)| (key.clone(), value.as_str().unwrap_or_default().to_string())).collect()
    }

    pub fn current_bucket(&self) -> Value {
        self.get(Load::Objects).map(|data| data["bucket"].clone()).unwrap_or(Value::Null)
    }

    pub fn templates(&self) -> Vec<Value> {
        self.get(Load::Templates).map(|data| list(data, "templates")).unwrap_or_default()
    }

    pub fn input(&mut self, title: &str, labels: &[(&str, &str)], submit: Submit) {
        let fields =
            labels.iter().map(|(label, value)| Field { label: label.to_string(), value: value.to_string() }).collect();
        self.modal = Some(Modal::Input { title: title.to_string(), fields, focus: 0, submit });
    }

    pub fn secrets(&mut self, title: &str, items: &[(&str, String, bool)], rotate: Rotate) {
        let items = items
            .iter()
            .map(|(label, value, hidden)| Secret { label: label.to_string(), value: value.clone(), hidden: *hidden })
            .collect();
        self.modal = Some(Modal::Secrets { title: title.to_string(), items, index: 0, reveal: false, rotate });
    }

    pub fn confirm_rotate(&mut self, rotate: Rotate) {
        match rotate {
            Rotate::Keys => self.confirm(
                "Rotate keys",
                "The current access key stops working immediately. Apps using it must be updated.",
                None,
                Submit::RotateKeys,
            ),
            Rotate::Password => self.confirm(
                "Reset password",
                "The current connection string stops working immediately. Apps using it must be updated.",
                None,
                Submit::ResetPassword,
            ),
        }
    }

    pub fn confirm(&mut self, title: &str, text: &str, expect: Option<String>, submit: Submit) {
        self.modal =
            Some(Modal::Confirm { title: title.to_string(), text: text.to_string(), expect, typed: String::new(), submit });
    }

    pub fn select(&mut self, title: &str, options: Vec<(String, String)>, submit: Submit) {
        self.modal = Some(Modal::Select { title: title.to_string(), options, index: 0, submit, action: None });
    }

    pub fn deploy_picker(&mut self) {
        let dir = match self.deploy_dir.clone() {
            Some(dir) => dir,
            None => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
        };
        self.browse(dir);
    }

    fn browse(&mut self, dir: PathBuf) {
        let mut options = vec![("Type a path".to_string(), "type".to_string())];
        if dir.parent().is_some() {
            options.push(("..".to_string(), "up".to_string()));
        }
        for name in subfolders(&dir) {
            options.push((format!("{name}/"), format!("dir:{name}")));
        }
        let title = format!("Deploy from {}", short_path(&dir));
        let action = SelectAction { key: 'd', label: "Deploy folder".to_string(), value: "deploy".to_string() };
        self.modal = Some(Modal::Select {
            title,
            options,
            index: 0,
            submit: Submit::DeployBrowse(dir),
            action: Some(action),
        });
    }

    fn deploy_from(&mut self, dir: PathBuf) {
        let Some(id) = self.app_id.clone() else {
            return;
        };
        self.deploy_dir = Some(dir.clone());
        self.notify(format!("Uploading {}", short_path(&dir)), false);
        self.mutate(
            Method::POST,
            format!("/apps/{id}/deploy"),
            Payload::Source(dir),
            "Deployment queued",
            vec![Load::AppDetail],
            After::Deployment,
        );
    }

    pub fn editor(&mut self, title: &str, text: &str, submit: Submit) {
        let mut lines: Vec<String> = text.split('\n').map(String::from).collect();
        if lines.is_empty() {
            lines.push(String::new());
        }
        self.modal = Some(Modal::Editor { title: title.to_string(), lines, row: 0, col: 0, submit });
    }

    pub fn open_project_switcher(&mut self) {
        let mut options: Vec<(String, String)> = self
            .projects
            .iter()
            .map(|project| {
                let mut label = s(project, "name");
                if s(project, "id") == s(&self.project, "id") {
                    label = format!("{label}  (current)");
                }
                (label, s(project, "id"))
            })
            .collect();
        options.push(("New project".to_string(), "__new__".to_string()));
        self.select("Switch project", options, Submit::SwitchProject);
    }

    fn app_path(&self, suffix: &str) -> Option<String> {
        self.app_id.as_ref().map(|id| format!("/apps/{id}{suffix}"))
    }

    pub fn save_env(&mut self) {
        let (Some(path), Some(draft)) = (self.app_path("/env"), self.env_draft.clone()) else {
            return;
        };
        let mut env = Map::new();
        for (key, value) in draft {
            env.insert(key, Value::String(value));
        }
        self.mutate(
            Method::PUT,
            path,
            Payload::Json(json!({ "env": env })),
            "",
            vec![Load::AppDetail],
            After::EnvSaved,
        );
    }

    fn set_env(&mut self, key: String, value: String) {
        let mut rows = self.env_rows();
        match rows.iter_mut().find(|(existing, _)| *existing == key) {
            Some(row) => row.1 = value,
            None => rows.push((key, value)),
        }
        self.env_draft = Some(rows);
    }

    pub fn submit(&mut self, submit: Submit, values: Vec<String>) {
        let first = values.first().cloned().unwrap_or_default();
        let value = first.trim().to_string();
        let project = s(&self.project, "id");
        match submit {
            Submit::SwitchProject => {
                if value == "__new__" {
                    self.input("New project", &[("Project name", "")], Submit::NewProject);
                    return;
                }
                if let Some(next) = self.projects.iter().find(|item| s(item, "id") == value).cloned() {
                    self.switch_project(next);
                }
            }
            Submit::NewProject => self.mutate(
                Method::POST,
                "/projects".to_string(),
                Payload::Json(json!({ "name": value })),
                "Project created",
                Vec::new(),
                After::ProjectCreated,
            ),
            Submit::RenameProject => self.mutate(
                Method::PUT,
                format!("/projects/{project}"),
                Payload::Json(json!({ "name": value })),
                "Project renamed",
                vec![Load::Projects],
                After::Nothing,
            ),
            Submit::DeleteProject => self.mutate(
                Method::DELETE,
                format!("/projects/{project}"),
                Payload::None,
                "Project deleted",
                Vec::new(),
                After::ProjectGone,
            ),
            Submit::Logout => {
                let _ = crate::config::clear_config();
                self.logged_out = true;
                self.quit = true;
            }
            Submit::NewApp => {
                if value.is_empty() {
                    return;
                }
                let mut options = vec![("No template".to_string(), String::new())];
                for template in self.templates() {
                    options.push((format!("{}  {}", s(&template, "group"), s(&template, "label")), s(&template, "id")));
                }
                self.select("Dockerfile template", options, Submit::NewAppTemplate(value));
            }
            Submit::NewAppTemplate(name) => {
                let content = self
                    .templates()
                    .iter()
                    .find(|template| !value.is_empty() && s(template, "id") == value)
                    .map(|template| s(template, "content"));
                let after = match content {
                    Some(content) => After::Template(content),
                    None => After::Nothing,
                };
                self.mutate(
                    Method::POST,
                    "/apps".to_string(),
                    Payload::Json(json!({ "name": name })),
                    "App created",
                    vec![Load::Apps],
                    after,
                );
            }
            Submit::DeleteApp => {
                if let Some(path) = self.app_path("") {
                    self.mutate(Method::DELETE, path, Payload::None, "App deleted", Vec::new(), After::BackToApps);
                }
            }
            Submit::RenameApp => {
                if let Some(path) = self.app_path("") {
                    self.mutate(
                        Method::PUT,
                        path,
                        Payload::Json(json!({ "name": value })),
                        "App renamed",
                        vec![Load::AppDetail, Load::Apps],
                        After::Nothing,
                    );
                }
            }
            Submit::TransferApp => {
                if let Some(path) = self.app_path("/transfer") {
                    self.mutate(
                        Method::POST,
                        path,
                        Payload::Json(json!({ "projectId": value })),
                        "",
                        Vec::new(),
                        After::BackToApps,
                    );
                }
            }
            Submit::EnvAdd => {
                let key = value;
                let entry = values.get(1).cloned().unwrap_or_default();
                if !key.is_empty() {
                    self.set_env(key, entry);
                }
            }
            Submit::EnvEdit(key) => self.set_env(key, first),
            Submit::EnvRemove(key) => {
                let mut rows = self.env_rows();
                rows.retain(|(existing, _)| *existing != key);
                self.env_index = self.env_index.min(rows.len().saturating_sub(1));
                self.env_draft = Some(rows);
            }
            Submit::EnvText => {
                let parsed = parse_dotenv(&first);
                let rows = parsed
                    .into_iter()
                    .map(|(key, value)| (key, value.as_str().unwrap_or_default().to_string()))
                    .collect();
                self.env_draft = Some(rows);
            }
            Submit::RootDir => {
                if let Some(path) = self.app_path("/build") {
                    self.mutate(
                        Method::PUT,
                        path,
                        Payload::Json(json!({ "rootDir": value })),
                        "",
                        vec![Load::AppDetail],
                        After::Nothing,
                    );
                }
            }
            Submit::Dockerfile => {
                if let Some(path) = self.app_path("/build") {
                    self.mutate(
                        Method::PUT,
                        path,
                        Payload::Json(json!({ "dockerfile": first })),
                        "",
                        vec![Load::AppDetail],
                        After::Nothing,
                    );
                }
            }
            Submit::Template => {
                let content = self.templates().iter().find(|template| s(template, "id") == value).map(|t| s(t, "content"));
                if let Some(content) = content {
                    self.editor("Dockerfile", &content, Submit::Dockerfile);
                }
            }
            Submit::AddDomain => {
                if let Some(path) = self.app_path("/domains") {
                    self.mutate(
                        Method::POST,
                        path,
                        Payload::Json(json!({ "hostname": value })),
                        "Domain added",
                        vec![Load::AppDetail],
                        After::Nothing,
                    );
                }
            }
            Submit::RemoveDomain(id) => {
                if let Some(path) = self.app_path(&format!("/domains/{id}")) {
                    self.mutate(Method::DELETE, path, Payload::None, "", vec![Load::AppDetail], After::Nothing);
                }
            }
            Submit::CreateBucket => self.mutate(
                Method::POST,
                "/storage/buckets".to_string(),
                Payload::Json(json!({ "name": value })),
                "Bucket created",
                vec![Load::Buckets],
                After::BucketCreated,
            ),
            Submit::Upload => {
                if let Some(id) = self.bucket_id.clone() {
                    self.mutate(
                        Method::POST,
                        format!("/storage/buckets/{id}/objects"),
                        Payload::Upload { file: expand_home(&value), prefix: self.prefix.clone() },
                        "Uploaded",
                        vec![Load::Objects],
                        After::Nothing,
                    );
                }
            }
            Submit::DeleteObject(key) => {
                if let Some(id) = self.bucket_id.clone() {
                    self.mutate(
                        Method::DELETE,
                        format!("/storage/buckets/{id}/objects?{}", query(&[("key", &key)])),
                        Payload::None,
                        "File deleted",
                        vec![Load::Objects],
                        After::Nothing,
                    );
                }
            }
            Submit::RotateKeys => {
                if let Some(id) = self.bucket_id.clone() {
                    self.mutate(
                        Method::POST,
                        format!("/storage/buckets/{id}/rotate-keys"),
                        Payload::None,
                        "Keys rotated. The old keys no longer work.",
                        vec![Load::Objects],
                        After::Nothing,
                    );
                }
            }
            Submit::SetBucketAccess(public) => {
                if let Some(id) = self.bucket_id.clone() {
                    let mut message = "Bucket is now private";
                    if public {
                        message = "Bucket is now public";
                    }
                    self.mutate(
                        Method::PATCH,
                        format!("/storage/buckets/{id}"),
                        Payload::Json(json!({ "public": public })),
                        message,
                        vec![Load::Objects, Load::Buckets],
                        After::Nothing,
                    );
                }
            }
            Submit::DeleteBucket => {
                if let Some(id) = self.bucket_id.clone() {
                    self.mutate(
                        Method::DELETE,
                        format!("/storage/buckets/{id}"),
                        Payload::None,
                        "Bucket deleted",
                        vec![Load::Buckets],
                        After::BucketDeleted,
                    );
                }
            }
            Submit::CreateDatabase => self.mutate(
                Method::POST,
                "/databases".to_string(),
                Payload::Json(json!({ "name": value })),
                "Database created",
                vec![Load::Databases],
                After::DatabaseCreated,
            ),
            Submit::EditCell(key, column) => {
                let (Some(id), Some(table)) = (self.db_id.clone(), self.table.clone()) else {
                    return;
                };
                let mut cell = Value::String(first.clone());
                if first == "NULL" {
                    cell = Value::Null;
                }
                self.mutate(
                    Method::PATCH,
                    format!("/databases/{id}/tables/{}/rows", encode_component(&table)),
                    Payload::Json(json!({ "key": key, "column": column, "value": cell })),
                    "",
                    vec![Load::Rows],
                    After::Nothing,
                );
            }
            Submit::RunSql => {
                self.sql = first.clone();
                let Some(id) = self.db_id.clone() else {
                    return;
                };
                if value.is_empty() {
                    return;
                }
                self.mutate(
                    Method::POST,
                    format!("/databases/{id}/query"),
                    Payload::Json(json!({ "sql": first })),
                    "",
                    vec![Load::Database],
                    After::Query,
                );
            }
            Submit::ClearTable(mode) => {
                let (Some(id), Some(table)) = (self.db_id.clone(), self.table.clone()) else {
                    return;
                };
                self.mutate(
                    Method::POST,
                    format!("/databases/{id}/tables/{}/clear", encode_component(&table)),
                    Payload::Json(json!({ "mode": mode })),
                    "",
                    vec![Load::Database, Load::Rows],
                    After::Nothing,
                );
            }
            Submit::ResetPassword => {
                if let Some(id) = self.db_id.clone() {
                    self.mutate(
                        Method::POST,
                        format!("/databases/{id}/reset-password"),
                        Payload::None,
                        "Password reset. Update DATABASE_URL in your apps and redeploy.",
                        vec![Load::Database],
                        After::Nothing,
                    );
                }
            }
            Submit::DeleteDatabase => {
                if let Some(id) = self.db_id.clone() {
                    self.mutate(
                        Method::DELETE,
                        format!("/databases/{id}"),
                        Payload::None,
                        "Database deleted",
                        vec![Load::Databases],
                        After::DatabaseDeleted,
                    );
                }
            }
            Submit::Invite => self.mutate(
                Method::POST,
                "/members/invites".to_string(),
                Payload::Json(json!({ "email": value })),
                "",
                vec![Load::Members],
                After::Nothing,
            ),
            Submit::RemoveMember(id) => self.mutate(
                Method::DELETE,
                format!("/members/{id}"),
                Payload::None,
                "",
                vec![Load::Members],
                After::Nothing,
            ),
            Submit::RevokeInvite(id) => self.mutate(
                Method::DELETE,
                format!("/members/invites/{id}"),
                Payload::None,
                "",
                vec![Load::Members],
                After::Nothing,
            ),
            Submit::Leave => {
                let me = s(&self.user, "id");
                self.mutate(Method::DELETE, format!("/members/{me}"), Payload::None, "", Vec::new(), After::ProjectGone);
            }
            Submit::CancelPlan => self.mutate(
                Method::POST,
                "/billing/cancel".to_string(),
                Payload::None,
                "The subscription is cancelled and stays active until the end of the billing period.",
                vec![Load::Billing],
                After::Nothing,
            ),
            Submit::ChangePlan(plan) => self.mutate(
                Method::POST,
                "/billing/change".to_string(),
                Payload::Json(json!({ "plan": plan })),
                "Plan switched. The new limits apply now.",
                vec![Load::Billing],
                After::Nothing,
            ),
            Submit::DeployBrowse(dir) => {
                if value == "deploy" {
                    self.deploy_from(dir);
                } else if value == "type" {
                    let current = dir.display().to_string();
                    self.input("Deploy from folder", &[("Folder", current.as_str())], Submit::DeployPath);
                } else if value == "up" {
                    let parent = dir.parent().map(Path::to_path_buf).unwrap_or(dir);
                    self.browse(parent);
                } else if let Some(name) = value.strip_prefix("dir:") {
                    self.browse(dir.join(name));
                }
            }
            Submit::DeployPath => {
                if value.is_empty() {
                    return;
                }
                self.deploy_from(expand_home(&value));
            }
        }
    }

    pub fn usage_line(used: f64, limit: f64) -> String {
        format!("{} of {}", crate::ui::format_bytes(used), crate::ui::format_bytes(limit))
    }
}
