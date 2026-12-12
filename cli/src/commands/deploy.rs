use std::io::Write;
use std::path::Path;
use std::thread::sleep;
use std::time::{Duration, Instant};

use console::style;
use flate2::Compression;
use flate2::write::GzEncoder;
use ignore::WalkBuilder;
use indicatif::{ProgressBar, ProgressStyle};
use reqwest::Method;
use reqwest::blocking::multipart::{Form, Part};
use serde_json::{Value, json};

use crate::api::{self, Body, list, s};
use crate::commands::build::ensure_dockerfile;
use crate::error::Result;
use crate::project::{Scope, resolve_app, resolve_app_detail};
use crate::ui;

const IGNORED_DIRS: &[&str] = &[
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
];

const IGNORED_FILES: &[&str] = &[".DS_Store", ".reverhost.json"];

const STEP_ORDER: &[&str] = &["QUEUED", "PREPARING", "INSTALLING", "BUILDING", "STARTING", "ROUTING", "DONE"];

pub fn step_labels(step: &str) -> (&'static str, &'static str) {
    match step {
        "QUEUED" => ("Waiting in queue", "Waited in queue"),
        "PREPARING" => ("Preparing environment", "Prepared environment"),
        "INSTALLING" => ("Installing dependencies", "Installed dependencies"),
        "BUILDING" => ("Building app", "Built app"),
        "STARTING" => ("Starting app", "Started app"),
        "ROUTING" => ("Going live", "Routed traffic"),
        _ => ("Working", "Done"),
    }
}

pub fn is_ignored(name: &str) -> bool {
    if IGNORED_DIRS.contains(&name) {
        return true;
    }
    if IGNORED_FILES.contains(&name) || name.ends_with(".tsbuildinfo") {
        return true;
    }
    name.starts_with(".env") && name != ".env.example"
}

pub fn pack_source(cwd: &Path) -> Result<Vec<u8>> {
    let mut builder = tar::Builder::new(GzEncoder::new(Vec::new(), Compression::default()));
    builder.mode(tar::HeaderMode::Deterministic);
    builder.follow_symlinks(false);
    let walker = WalkBuilder::new(cwd)
        .standard_filters(false)
        .git_ignore(true)
        .git_exclude(true)
        .parents(true)
        .require_git(false)
        .follow_links(false)
        .sort_by_file_name(|a, b| a.cmp(b))
        .filter_entry(|entry| !is_ignored(&entry.file_name().to_string_lossy()))
        .build();
    for entry in walker {
        let entry = entry?;
        if entry.depth() == 0 {
            continue;
        }
        let full = entry.path();
        let path = full.strip_prefix(cwd)?;
        let Some(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            builder.append_dir(path, full)?;
        } else if kind.is_file() || kind.is_symlink() {
            builder.append_path_with_name(full, path)?;
        }
    }
    Ok(builder.into_inner()?.finish()?)
}

fn seconds(since: Instant) -> String {
    format!("{}s", since.elapsed().as_secs_f64().round())
}

fn persist(symbol: String, text: &str) {
    eprintln!("{symbol} {text}");
}

fn persist_success(text: &str) {
    persist(style("✔").green().for_stderr().to_string(), text);
}

struct Spinner {
    bar: ProgressBar,
}

impl Spinner {
    fn start(text: &str) -> Spinner {
        let bar = ProgressBar::new_spinner();
        bar.set_style(
            ProgressStyle::with_template("{spinner:.cyan} {msg}").unwrap_or_else(|_| ProgressStyle::default_spinner()),
        );
        bar.set_message(text.to_string());
        bar.enable_steady_tick(Duration::from_millis(80));
        Spinner { bar }
    }

    fn set_text(&self, text: &str) {
        self.bar.set_message(text.to_string());
    }

    fn succeed(&self, text: &str) {
        self.bar.finish_and_clear();
        persist_success(text);
    }

    fn fail(&self, text: &str) {
        self.bar.finish_and_clear();
        persist(style("✖").red().for_stderr().to_string(), text);
    }

    fn warn(&self, text: &str) {
        self.bar.finish_and_clear();
        persist(style("⚠").yellow().for_stderr().to_string(), text);
    }
}

fn with_spinner<T>(text: &str, done: impl FnOnce(&T) -> String, task: impl FnOnce() -> Result<T>) -> Result<T> {
    let spinner = Spinner::start(text);
    let started = Instant::now();
    match task() {
        Ok(result) => {
            spinner.succeed(&format!("{} {}", done(&result), style(seconds(started)).dim().for_stderr()));
            Ok(result)
        }
        Err(error) => {
            spinner.fail(text);
            Err(error)
        }
    }
}

fn is_noise(line: &str) -> bool {
    if line.starts_with(" ---> ") || line.starts_with("Removed intermediate") {
        return true;
    }
    if line.starts_with("npm notice") || line.starts_with("npm warn") || line.contains("returned a non-zero code") {
        return true;
    }
    let Some(rest) = line.strip_prefix("Step ") else {
        return false;
    };
    let Some((counts, _)) = rest.split_once(" : ") else {
        return false;
    };
    let Some((current, total)) = counts.split_once('/') else {
        return false;
    };
    let digits = |text: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_digit());
    digits(current) && digits(total)
}

fn error_tail(text: &str, lines: usize) -> String {
    let kept: Vec<&str> = text.split('\n').filter(|line| !line.trim().is_empty() && !is_noise(line)).collect();
    let start = kept.len().saturating_sub(lines);
    kept[start..].join("\n")
}

fn queue_label(position: &Value) -> String {
    let active = step_labels("QUEUED").0;
    match position.as_u64() {
        Some(count) if count > 0 => format!("{active} ({count} ahead)"),
        _ => active.to_string(),
    }
}

#[derive(PartialEq)]
enum FollowResult {
    Live,
    Failed,
    Superseded,
    Canceled,
}

fn finish_step(spinner: &Option<Spinner>, step: &Option<String>, started: Instant) {
    let (Some(spinner), Some(step)) = (spinner, step) else {
        return;
    };
    if step != "DONE" {
        spinner.succeed(&format!("{} {}", step_labels(step).1, style(seconds(started)).dim().for_stderr()));
    }
}

fn write_log(chunk: &str) {
    let painted = style(chunk).dim();
    if ui::is_json_mode() {
        eprint!("{}", painted.for_stderr());
        let _ = std::io::stderr().flush();
        return;
    }
    print!("{}", painted.for_stdout());
    let _ = std::io::stdout().flush();
}

fn follow_deployment(app_id: &str, deployment_id: &str, verbose: bool) -> Result<FollowResult> {
    let mut printed = 0usize;
    let mut step: Option<String> = None;
    let mut step_started = Instant::now();
    let mut spinner: Option<Spinner> = None;

    loop {
        let data = api::get(&format!("/apps/{app_id}/deployments/{deployment_id}"))?;
        let deployment = &data["deployment"];
        let text = s(deployment, "log");
        let status = s(deployment, "status");
        let current = s(deployment, "step");

        if verbose && text.len() > printed {
            write_log(text.get(printed..).unwrap_or(""));
            printed = text.len();
        }

        if status == "SUPERSEDED" {
            if let Some(spinner) = &spinner {
                spinner.warn("Replaced by a newer deploy");
            }
            return Ok(FollowResult::Superseded);
        }

        if status == "CANCELED" {
            if let Some(spinner) = &spinner {
                spinner.warn("Build stopped");
            }
            return Ok(FollowResult::Canceled);
        }

        if status == "FAILED" {
            if let (Some(spinner), Some(step)) = (&spinner, &step)
                && step != "DONE"
            {
                spinner.fail(step_labels(step).0);
            }
            if !verbose {
                ui::info(&format!("\n{}\n", ui::faint(&error_tail(&text, 25))));
            }
            return Ok(FollowResult::Failed);
        }

        if !verbose && step.as_deref() != Some(current.as_str()) {
            finish_step(&spinner, &step, step_started);
            if let Some(previous) = &step {
                let from = STEP_ORDER.iter().position(|item| item == previous);
                let to = STEP_ORDER.iter().position(|item| *item == current);
                if let (Some(from), Some(to)) = (from, to)
                    && to > from + 1
                {
                    for item in &STEP_ORDER[from + 1..to] {
                        if *item != "DONE" {
                            persist_success(step_labels(item).1);
                        }
                    }
                }
            }
            step = Some(current.clone());
            step_started = Instant::now();
            spinner = None;
            if current != "DONE" {
                spinner = Some(Spinner::start(step_labels(&current).0));
            }
        }

        if let Some(spinner) = &spinner
            && status == "QUEUED"
        {
            spinner.set_text(&queue_label(&deployment["queuePosition"]));
        }

        if status == "RUNNING" {
            finish_step(&spinner, &step, step_started);
            return Ok(FollowResult::Live);
        }

        sleep(Duration::from_millis(1500));
    }
}

fn warn_missing_env(app: &Value, cwd: &Path) {
    let empty = app["env"].as_object().map(|env| env.is_empty()).unwrap_or(true);
    if empty && cwd.join(".env").exists() {
        ui::warn(".env files are not uploaded. Set variables with `rever env set KEY=VALUE` and redeploy.");
    }
}

fn finish(app: &Value, deployment_id: &str, url: &str, result: FollowResult, cwd: Option<&Path>) {
    if result == FollowResult::Superseded {
        ui::output(&json!({ "deploymentId": deployment_id, "status": "SUPERSEDED" }), || {
            ui::warn("A newer deploy for this project was queued, so this one was skipped.")
        });
        return;
    }
    if result == FollowResult::Canceled {
        ui::output(&json!({ "deploymentId": deployment_id, "status": "CANCELED" }), || {
            ui::warn("The build was stopped. The app keeps running its current version.")
        });
        return;
    }
    if result == FollowResult::Failed {
        if let Some(cwd) = cwd {
            warn_missing_env(app, cwd);
        }
        ui::fail(&format!(
            "Deployment {deployment_id} failed. See the full build log with `rever deployments log {deployment_id}`."
        ));
    }
    ui::output(&json!({ "deploymentId": deployment_id, "status": "RUNNING", "url": url }), || {
        ui::success(&format!("\nLive at {}", ui::bold(url)))
    });
}

pub fn deploy(scope: &Scope, verbose: bool) -> Result<()> {
    let cwd = std::env::current_dir()?;
    let app = ensure_dockerfile(resolve_app(scope, true)?)?;
    let app_id = s(&app, "id");
    ui::info(&format!("\nDeploying {}\n", ui::bold(&s(&app, "name"))));

    let archive = with_spinner("Packaging source", |_| "Packaged source".to_string(), || pack_source(&cwd))?;

    let (data, _) = with_spinner(
        "Uploading",
        |result: &(Value, String)| format!("Uploaded {}", result.1),
        || {
            let size = format!("{:.1} MB", archive.len() as f64 / 1024.0 / 1024.0);
            let part = Part::bytes(archive).file_name("app.tgz").mime_str("application/octet-stream")?;
            let form = Form::new().part("file", part);
            let data = api::call(Method::POST, &format!("/apps/{app_id}/deploy"), Body::Form(form), None)?;
            Ok((data, size))
        },
    )?;

    let deployment_id = s(&data["deployment"], "id");
    let result = follow_deployment(&app_id, &deployment_id, verbose)?;
    finish(&app, &deployment_id, &s(&data, "url"), result, Some(&cwd));
    Ok(())
}

pub fn redeploy(scope: &Scope, verbose: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let app_id = s(&app, "id");
    ui::info(&format!("\nRedeploying {}\n", ui::bold(&s(&app, "name"))));

    let data = with_spinner(
        "Queueing redeploy",
        |_| "Queued redeploy".to_string(),
        || api::post(&format!("/apps/{app_id}/redeploy")),
    )?;

    let deployment_id = s(&data["deployment"], "id");
    let result = follow_deployment(&app_id, &deployment_id, verbose)?;
    finish(&app, &deployment_id, &s(&data, "url"), result, None);
    Ok(())
}

pub fn deploy_from_github(scope: &Scope, verbose: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let app_id = s(&app, "id");
    ui::info(&format!("\nDeploying {} from GitHub\n", ui::bold(&s(&app, "name"))));

    let data = with_spinner(
        "Fetching the latest commit",
        |_| "Queued deploy".to_string(),
        || api::post(&format!("/apps/{app_id}/github/deploy")),
    )?;

    let deployment_id = s(&data["deployment"], "id");
    let result = follow_deployment(&app_id, &deployment_id, verbose)?;
    finish(&app, &deployment_id, &s(&data, "url"), result, None);
    Ok(())
}

pub fn list_deployments(scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let deployments = list(&detail, "deployments");
    ui::output(&json!({ "deployments": deployments }), || {
        if deployments.is_empty() {
            ui::info("No deployments yet. Run `rever deploy`.");
            return;
        }
        for deployment in &deployments {
            ui::info(&format!(
                "{}  {} {}",
                s(deployment, "id"),
                ui::pad_end(&s(deployment, "status"), 10),
                ui::faint(&s(deployment, "createdAt"))
            ));
        }
    });
    Ok(())
}

pub fn deployment_log(deployment_id: Option<String>, scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let latest = list(&detail, "deployments").first().map(|deployment| s(deployment, "id"));
    let Some(id) = deployment_id.or(latest) else {
        ui::fail("No deployments yet. Run `rever deploy`.");
    };
    let data = api::get(&format!("/apps/{}/deployments/{id}", s(&detail["app"], "id")))?;
    let deployment = &data["deployment"];
    ui::output(&json!({ "deployment": deployment }), || {
        ui::dim(&format!("{} {}", s(deployment, "id"), s(deployment, "status")));
        let log = s(deployment, "log");
        if log.is_empty() {
            ui::raw("No build log yet.\n");
        } else {
            ui::raw(&log);
        }
    });
    Ok(())
}

pub fn stop_deployment(deployment_id: Option<String>, scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let active = list(&detail, "deployments")
        .into_iter()
        .find(|deployment| {
            let status = s(deployment, "status");
            status == "QUEUED" || status == "BUILDING"
        })
        .map(|deployment| s(&deployment, "id"));
    let Some(id) = deployment_id.or(active) else {
        ui::fail("No build is queued or running.");
    };
    let data = api::post(&format!("/apps/{}/deployments/{id}/cancel", s(&detail["app"], "id")))?;
    ui::output(&json!({ "deploymentId": id, "status": s(&data["deployment"], "status") }), || {
        ui::success(&format!("Stopped build {id}"))
    });
    Ok(())
}
