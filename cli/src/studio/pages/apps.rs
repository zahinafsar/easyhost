use ratatui::Frame;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Paragraph, Wrap};
use reqwest::Method;
use serde_json::Value;

use super::{is_move, pending, scroll_back, step, tail_lines};
use crate::api::{list, num, s};
use crate::studio::state::{After, App, AppTab, Focus, Hits, Load, Payload, Submit, open_url};
use crate::studio::theme;
use crate::studio::view::header;
use crate::studio::widgets::{self, Btn, Kind, ListTable, ago, badge, host_of, mask, parse_iso, status_badge};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn tabs_for(app: &Value) -> Vec<AppTab> {
    if s(app, "kind") == "AI" {
        return vec![AppTab::Logs, AppTab::Env, AppTab::Domains, AppTab::Settings];
    }
    vec![AppTab::Deployments, AppTab::Logs, AppTab::Env, AppTab::Build, AppTab::Domains, AppTab::Settings]
}

pub fn draw(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    if app.app_id.is_some() {
        detail(frame, app, area, hits);
        return;
    }
    let data = app.get(Load::Apps);
    let apps = data.map(|data| list(data, "apps")).unwrap_or_default();
    let limit = data.map(|data| num(data, "limit")).unwrap_or(0.0) as usize;
    let used = data.map(|data| num(data, "used")).unwrap_or(0.0) as usize;
    let can_create = data.is_some() && used < limit;
    let mut title = vec![Span::raw("Apps")];
    if data.is_some() {
        title.push(Span::styled(format!("   {used} of {limit} apps on your plan"), theme::muted()));
    }
    let body = header(
        frame,
        app,
        area,
        hits,
        &["Apps".to_string()],
        Line::from(title),
        vec![Btn::new('n', "New app", Kind::Primary).enabled(can_create)],
    );
    if pending(frame, app, body, Load::Apps) {
        return;
    }
    if apps.is_empty() {
        widgets::empty(
            frame,
            body,
            hits,
            "No apps yet",
            "Create an app, then deploy it with `rever deploy`.",
            Some(Btn::new('n', "New app", Kind::Primary)),
        );
        return;
    }
    let inner = widgets::card(frame, body, hits, Line::default(), &[]);
    let rows = apps
        .iter()
        .map(|item| {
            let mut name = vec![Span::styled(s(item, "name"), theme::bold())];
            if s(item, "kind") == "AI" {
                name.push(Span::raw("  "));
                name.push(badge("AI", theme::INFO));
            }
            if item["suspended"].as_bool().unwrap_or(false) {
                name.push(Span::raw("  "));
                name.push(badge("Paused", theme::WARNING));
            }
            let last = match list(item, "deployments").first() {
                Some(deployment) => ago(&s(deployment, "createdAt")),
                None => "Never".to_string(),
            };
            vec![
                Line::from(name),
                Line::from(Span::styled(host_of(&s(item, "url")), theme::muted())),
                Line::from(status_badge(&s(item, "status"))),
                Line::from(Span::styled(last, theme::muted())),
                Line::from(Span::styled(ago(&s(item, "updatedAt")), theme::muted())),
            ]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Name", "Domain", "Status", "Last deploy", "Updated"],
            widths: vec![
                Constraint::Fill(2),
                Constraint::Fill(3),
                Constraint::Length(14),
                Constraint::Length(12),
                Constraint::Length(10),
            ],
            rows,
            selected: Some(app.app_index),
            list: 0,
        },
    );
}

fn stoppable_deployment(app: &App) -> Option<String> {
    let data = app.get(Load::AppDetail)?;
    list(data, "deployments")
        .into_iter()
        .find(|deployment| {
            let status = s(deployment, "status");
            if status == "QUEUED" {
                return true;
            }
            status == "BUILDING" && !matches!(s(deployment, "step").as_str(), "STARTING" | "ROUTING" | "DONE")
        })
        .map(|deployment| s(&deployment, "id"))
}

fn detail(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let current = app.current_app();
    let status = s(&current, "status");
    let ai = s(&current, "kind") == "AI";
    let mut buttons = Vec::new();
    if !current.is_null() {
        if !ai {
            buttons.push(Btn::new('d', "Deploy", Kind::Primary));
            buttons.push(Btn::new('R', "Redeploy", Kind::Secondary));
            if stoppable_deployment(app).is_some() {
                buttons.push(Btn::new('X', "Stop build", Kind::Secondary));
            }
        }
        if status == "RUNNING" {
            buttons.push(Btn::new('S', "Stop", Kind::Secondary));
        } else if status == "SLEEPING" {
            buttons.push(Btn::new('s', "Wake", Kind::Secondary));
        } else {
            buttons.push(Btn::new('s', "Start", Kind::Secondary));
        }
        buttons.push(Btn::new('o', "Open", Kind::Secondary));
        buttons.push(Btn::new('D', "Delete", Kind::Danger));
    }
    let mut title = vec![Span::raw(s(&current, "name"))];
    if !current.is_null() {
        title.push(Span::raw("   "));
        title.push(status_badge(&status));
    }
    let body = header(frame, app, area, hits, &["Apps".to_string(), s(&current, "name")], Line::from(title), buttons);
    if pending(frame, app, body, Load::AppDetail) {
        return;
    }
    let Some(data) = app.get(Load::AppDetail) else {
        return;
    };
    let deployments = list(data, "deployments");
    let last = match deployments.first() {
        Some(deployment) => ago(&s(deployment, "createdAt")),
        None => "Never".to_string(),
    };
    let mut kind = "Docker";
    if ai {
        kind = "AI app";
    }
    widgets::fact_grid(
        frame,
        body,
        &[
            ("Domain", host_of(&s(&current, "url"))),
            ("Type", kind.to_string()),
            ("Last deploy", last),
            ("Custom domains", list(data, "domains").len().to_string()),
            ("Updated", ago(&s(&current, "updatedAt"))),
        ],
    );
    let tabs = tabs_for(&current);
    let labels: Vec<&str> = tabs.iter().map(|tab| tab.label()).collect();
    let active = tabs.iter().position(|tab| *tab == app.app_tab).unwrap_or(0);
    widgets::tabs(frame, Rect { y: body.y + 8, height: 3, ..body }, hits, &labels, active, theme::BG);
    let content = widgets::shrink_top(body, 13);
    match tabs.get(active).copied().unwrap_or(AppTab::Logs) {
        AppTab::Deployments => deployments_tab(frame, app, content, hits, &deployments),
        AppTab::Logs => logs_tab(frame, app, content, hits),
        AppTab::Env => env_tab(frame, app, content, hits),
        AppTab::Build => build_tab(frame, app, content, hits, &current),
        AppTab::Domains => domains_tab(frame, app, content, hits, data),
        AppTab::Settings => settings_tab(frame, app, content, hits, &current),
    }
}

fn deployments_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits, deployments: &[Value]) {
    if deployments.is_empty() {
        let inner = widgets::card(frame, area, hits, Line::default(), &[]);
        widgets::empty(
            frame,
            inner,
            hits,
            "No deployments yet",
            "Pick your project folder to upload and build it.",
            Some(Btn::new('d', "Deploy from folder", Kind::Primary)),
        );
        return;
    }
    if app.dep_open {
        deployment_log(frame, app, area, hits);
        return;
    }
    let inner = widgets::card(
        frame,
        area,
        hits,
        Line::from("Deployments"),
        &[Btn::new('\n', "View log", Kind::Secondary), Btn::new('c', "Copy ID", Kind::Secondary)],
    );
    let rows = deployments
        .iter()
        .enumerate()
        .map(|(index, deployment)| {
            let mut id = vec![Span::styled(short_id(&s(deployment, "id")), theme::bold())];
            if index == 0 {
                id.push(Span::raw("  "));
                id.push(badge("Latest", theme::INFO));
            }
            let image = s(deployment, "imageTag");
            let image = match image.rsplit(':').next() {
                Some(tag) if !image.is_empty() => short_id(tag),
                _ => "Not built".to_string(),
            };
            vec![
                Line::from(id),
                Line::from(status_badge(&s(deployment, "status"))),
                Line::from(Span::styled(step_label(&s(deployment, "step")), theme::muted())),
                Line::from(Span::styled(ago(&s(deployment, "createdAt")), theme::muted())),
                Line::from(Span::styled(duration(&s(deployment, "startedAt"), &s(deployment, "finishedAt")), theme::muted())),
                Line::from(Span::styled(image, theme::muted())),
            ]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Deployment", "Status", "Step", "Created", "Duration", "Image"],
            widths: vec![
                Constraint::Fill(2),
                Constraint::Length(14),
                Constraint::Fill(2),
                Constraint::Length(12),
                Constraint::Length(12),
                Constraint::Length(12),
            ],
            rows,
            selected: Some(app.dep_index),
            list: 0,
        },
    );
}

fn deployment_log(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let inner = widgets::card(frame, area, hits, Line::default(), &[Btn::new('\x1b', "All deployments", Kind::Secondary)]);
    if pending(frame, app, inner, Load::Deployment) {
        return;
    }
    let log = app.get(Load::Deployment).map(|data| s(&data["deployment"], "log")).unwrap_or_default();
    if log.is_empty() {
        frame.render_widget(Paragraph::new(Span::styled("Waiting for logs...", theme::muted())), inner);
        return;
    }
    frame.render_widget(Paragraph::new(tail_lines(&log, inner.height as usize, app.log_scroll)), inner);
}

fn short_id(id: &str) -> String {
    let chars: Vec<char> = id.chars().collect();
    chars[chars.len().saturating_sub(8)..].iter().collect()
}

fn step_label(step: &str) -> String {
    match step {
        "QUEUED" => "Queued",
        "PREPARING" => "Preparing",
        "INSTALLING" => "Installing",
        "BUILDING" => "Building",
        "STARTING" => "Starting",
        "ROUTING" => "Routing",
        _ => "Done",
    }
    .to_string()
}

fn duration(start: &str, end: &str) -> String {
    let Some(from) = parse_iso(start) else {
        return "Not started".to_string();
    };
    let to = match parse_iso(end) {
        Some(value) => value,
        None => SystemTime::now().duration_since(UNIX_EPOCH).map(|value| value.as_secs() as i64).unwrap_or(from),
    };
    let seconds = (to - from).max(0);
    if seconds < 60 {
        return format!("{seconds}s");
    }
    format!("{}m {}s", seconds / 60, seconds % 60)
}

fn logs_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let inner = widgets::card(
        frame,
        area,
        hits,
        Line::from(vec![Span::raw("Runtime logs"), Span::styled("   last 300 lines", theme::muted())]),
        &[Btn::new('r', "Refresh", Kind::Secondary)],
    );
    if pending(frame, app, inner, Load::Logs) {
        return;
    }
    let text = app.get(Load::Logs).map(|data| s(data, "logs")).unwrap_or_default();
    if text.trim().is_empty() {
        frame.render_widget(Paragraph::new(Span::styled("No logs yet.", theme::muted())), inner);
        return;
    }
    frame.render_widget(Paragraph::new(tail_lines(text.trim_end(), inner.height as usize, app.log_scroll)), inner);
}

fn env_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let rows = app.env_rows();
    let mut reveal = "Reveal";
    if app.reveal {
        reveal = "Hide";
    }
    let mut title = vec![Span::raw("Environment variables")];
    if app.env_draft.is_some() {
        title.push(Span::raw("   "));
        title.push(badge("Unsaved changes", theme::WARNING));
    }
    let inner = widgets::card(
        frame,
        area,
        hits,
        Line::from(title),
        &[
            Btn::new('a', "Add", Kind::Secondary),
            Btn::new('e', "Edit", Kind::Secondary).enabled(!rows.is_empty()),
            Btn::new('x', "Remove", Kind::Secondary).enabled(!rows.is_empty()),
            Btn::new('E', "Edit as .env", Kind::Secondary),
            Btn::new('v', reveal, Kind::Secondary),
            Btn::new('w', "Save", Kind::Primary).enabled(app.env_draft.is_some()),
        ],
    );
    if rows.is_empty() {
        widgets::empty(frame, inner, hits, "No environment variables", "Add variables your app reads at build and run time.", None);
        return;
    }
    let lines = rows
        .iter()
        .map(|(key, value)| {
            let mut shown = mask(value);
            if app.reveal {
                shown = value.clone();
            }
            vec![Line::from(Span::styled(key.clone(), theme::bold())), Line::from(Span::styled(shown, theme::muted()))]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Key", "Value"],
            widths: vec![Constraint::Fill(1), Constraint::Fill(2)],
            rows: lines,
            selected: Some(app.env_index),
            list: 0,
        },
    );
}

fn build_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits, current: &Value) {
    let mut root = s(current, "rootDir");
    if root.is_empty() {
        root = "project root".to_string();
    }
    let [settings, dockerfile] = Layout::vertical([Constraint::Length(10), Constraint::Min(6)]).spacing(1).areas(area);
    let inner = widgets::card(
        frame,
        settings,
        hits,
        Line::from("Build settings"),
        &[Btn::new('r', "Root directory", Kind::Secondary)],
    );
    widgets::facts(frame, inner, &[("Root directory", root)]);
    let inner = widgets::card(
        frame,
        dockerfile,
        hits,
        Line::from("Dockerfile"),
        &[Btn::new('t', "Template", Kind::Secondary), Btn::new('e', "Edit Dockerfile", Kind::Primary)],
    );
    let text = s(current, "dockerfile");
    if text.trim().is_empty() {
        widgets::empty(frame, inner, hits, "No Dockerfile yet", "Start from a template or write one.", None);
        return;
    }
    let lines: Vec<Line> = text
        .split('\n')
        .enumerate()
        .skip(app.build_scroll)
        .map(|(index, line)| {
            Line::from(vec![
                Span::styled(format!("{:>3}   ", index + 1), theme::muted()),
                Span::raw(line.replace('\t', "    ")),
            ])
        })
        .collect();
    frame.render_widget(Paragraph::new(lines), inner);
}

fn domains_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits, data: &Value) {
    let domains = list(data, "domains");
    let target = &data["dnsTarget"];
    let [info, table] = Layout::vertical([Constraint::Length(11), Constraint::Min(6)]).spacing(1).areas(area);
    let inner = widgets::card(frame, info, hits, Line::from("DNS records"), &[]);
    widgets::facts(
        frame,
        inner,
        &[("CNAME record", s(target, "cname")), ("A record for a root domain", s(target, "ip"))],
    );
    let inner = widgets::card(
        frame,
        table,
        hits,
        Line::from("Custom domains"),
        &[
            Btn::new('v', "Verify", Kind::Secondary).enabled(!domains.is_empty()),
            Btn::new('x', "Remove", Kind::Danger).enabled(!domains.is_empty()),
            Btn::new('a', "Add domain", Kind::Primary),
        ],
    );
    if domains.is_empty() {
        widgets::empty(frame, inner, hits, "No custom domains", "Add a domain, point its DNS here, then verify it.", None);
        return;
    }
    let rows = domains
        .iter()
        .map(|domain| {
            vec![
                Line::from(Span::styled(s(domain, "hostname"), theme::bold())),
                Line::from(status_badge(&s(domain, "status"))),
                Line::from(Span::styled(s(domain, "error"), Style::new().fg(theme::DANGER))),
            ]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Hostname", "Status", ""],
            widths: vec![Constraint::Fill(2), Constraint::Length(16), Constraint::Fill(2)],
            rows,
            selected: Some(app.domain_index),
            list: 0,
        },
    );
}

fn settings_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits, current: &Value) {
    let [name, transfer] = Layout::vertical([Constraint::Length(10), Constraint::Length(10)]).spacing(1).areas(area);
    let inner =
        widgets::card(frame, name, hits, Line::from("App name"), &[Btn::new('n', "Rename", Kind::Secondary)]);
    widgets::facts(frame, inner, &[("Name", s(current, "name")), ("Slug", s(current, "slug"))]);
    let inner = widgets::card(
        frame,
        transfer,
        hits,
        Line::from("Transfer"),
        &[Btn::new('t', "Transfer", Kind::Secondary).enabled(app.is_owner())],
    );
    frame.render_widget(
        Paragraph::new(Span::styled(
            "Move this app with its deployments, environment and domains to another project you own.",
            theme::muted(),
        ))
        .wrap(Wrap { trim: true }),
        inner,
    );
}

fn select_deployment(app: &mut App, index: usize) {
    let deployments = app.get(Load::AppDetail).map(|data| list(data, "deployments")).unwrap_or_default();
    let Some(deployment) = deployments.get(index) else {
        return;
    };
    app.dep_index = index;
    let id = s(deployment, "id");
    if app.dep_id.as_deref() != Some(id.as_str()) {
        app.dep_id = Some(id);
        app.log_scroll = 0;
        app.data.remove(&Load::Deployment);
        app.loading.remove(&Load::Deployment);
        app.fetch(Load::Deployment);
    }
}

pub fn tab(app: &mut App, index: usize) {
    if app.app_id.is_none() {
        return;
    }
    let tabs = tabs_for(&app.current_app());
    let Some(tab) = tabs.get(index).copied() else {
        return;
    };
    app.app_tab = tab;
    app.log_scroll = 0;
    app.reveal = false;
    match tab {
        AppTab::Logs => {
            app.data.remove(&Load::Logs);
            app.fetch(Load::Logs);
        }
        AppTab::Deployments => app.fetch(Load::Deployment),
        AppTab::Build => app.fetch(Load::Templates),
        _ => {}
    }
}

pub fn row(app: &mut App, list_id: u8, index: usize) {
    if app.app_id.is_none() {
        app.app_index = index;
        open_selected(app);
        return;
    }
    if list_id != 0 {
        return;
    }
    match app.app_tab {
        AppTab::Deployments => {
            select_deployment(app, index);
            app.dep_open = true;
        }
        AppTab::Env => app.env_index = index,
        AppTab::Domains => app.domain_index = index,
        _ => {}
    }
}

fn open_selected(app: &mut App) {
    let apps = app.get(Load::Apps).map(|data| list(data, "apps")).unwrap_or_default();
    if let Some(item) = apps.get(app.app_index) {
        let id = s(item, "id");
        app.open_app(id);
    }
}

pub fn key(app: &mut App, key: KeyEvent) {
    if app.app_id.is_some() {
        detail_key(app, key);
        return;
    }
    let data = app.get(Load::Apps).cloned();
    let apps = data.as_ref().map(|data| list(data, "apps")).unwrap_or_default();
    let limit = data.as_ref().map(|data| num(data, "limit")).unwrap_or(0.0) as usize;
    let used = data.as_ref().map(|data| num(data, "used")).unwrap_or(0.0) as usize;
    if is_move(key.code) {
        app.app_index = step(app.app_index, apps.len(), key.code);
        return;
    }
    match key.code {
        KeyCode::Enter | KeyCode::Char('l') | KeyCode::Right => open_selected(app),
        KeyCode::Char('n') if data.is_some() && used < limit => {
            app.input("New app", &[("App name", "")], Submit::NewApp)
        }
        KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
        _ => {}
    }
}

fn detail_key(app: &mut App, key: KeyEvent) {
    let current = app.current_app();
    let id = s(&current, "id");
    let tabs = tabs_for(&current);
    let active = tabs.iter().position(|tab| *tab == app.app_tab).unwrap_or(0);
    match key.code {
        KeyCode::Esc | KeyCode::Backspace if app.app_tab == AppTab::Deployments && app.dep_open => {
            app.dep_open = false;
            app.log_scroll = 0;
            return;
        }
        KeyCode::Esc | KeyCode::Backspace => {
            app.app_id = None;
            app.fetch(Load::Apps);
            return;
        }
        KeyCode::Char(c @ '1'..='9') => {
            tab(app, c as usize - '1' as usize);
            return;
        }
        KeyCode::Char(']') | KeyCode::Right => {
            tab(app, (active + 1) % tabs.len());
            return;
        }
        KeyCode::Char('[') | KeyCode::Left => {
            tab(app, (active + tabs.len() - 1) % tabs.len());
            return;
        }
        _ => {}
    }
    if current.is_null() {
        return;
    }
    let ai = s(&current, "kind") == "AI";
    let status = s(&current, "status");
    match key.code {
        KeyCode::Char('d') if !ai => {
            app.deploy_picker();
            return;
        }
        KeyCode::Char('R') if !ai => {
            app.mutate(
                Method::POST,
                format!("/apps/{id}/redeploy"),
                Payload::None,
                "Redeploy queued",
                vec![Load::AppDetail],
                After::Deployment,
            );
            return;
        }
        KeyCode::Char('X') if !ai => {
            if let Some(deployment) = stoppable_deployment(app) {
                app.mutate(
                    Method::POST,
                    format!("/apps/{id}/deployments/{deployment}/cancel"),
                    Payload::None,
                    "Build stopped",
                    vec![Load::AppDetail, Load::Deployment],
                    After::Nothing,
                );
            }
            return;
        }
        KeyCode::Char('s') if status != "RUNNING" => {
            app.mutate(
                Method::POST,
                format!("/apps/{id}/start"),
                Payload::None,
                "App started",
                vec![Load::AppDetail],
                After::Nothing,
            );
            return;
        }
        KeyCode::Char('S') if status == "RUNNING" => {
            app.mutate(
                Method::POST,
                format!("/apps/{id}/stop"),
                Payload::None,
                "App stopped",
                vec![Load::AppDetail],
                After::Nothing,
            );
            return;
        }
        KeyCode::Char('o') => {
            open_url(&s(&current, "url"));
            return;
        }
        KeyCode::Char('D') => {
            let slug = s(&current, "slug");
            app.confirm(
                "Delete app",
                &format!("Deleting {slug} removes this app, its deployments and domains."),
                Some(slug),
                Submit::DeleteApp,
            );
            return;
        }
        _ => {}
    }
    match app.app_tab {
        AppTab::Deployments => {
            if app.dep_open {
                if is_move(key.code) || matches!(key.code, KeyCode::PageUp | KeyCode::PageDown) {
                    app.log_scroll = scroll_back(app.log_scroll, key.code);
                }
                return;
            }
            if is_move(key.code) {
                let count = app.get(Load::AppDetail).map(|data| list(data, "deployments").len()).unwrap_or(0);
                let index = step(app.dep_index, count, key.code);
                select_deployment(app, index);
                return;
            }
            match key.code {
                KeyCode::Enter => {
                    select_deployment(app, app.dep_index);
                    app.dep_open = app.dep_id.is_some();
                    app.log_scroll = 0;
                }
                KeyCode::Char('c') => {
                    if let Some(id) = app.dep_id.clone() {
                        app.copy(&id, "Deployment ID");
                    }
                }
                _ => {}
            }
        }
        AppTab::Logs => {
            if is_move(key.code) {
                app.log_scroll = scroll_back(app.log_scroll, key.code);
            }
            if key.code == KeyCode::Char('r') {
                app.log_scroll = 0;
                app.fetch(Load::Logs);
            }
        }
        AppTab::Env => env_key(app, key.code),
        AppTab::Build => match key.code {
            KeyCode::Up | KeyCode::Char('k') => app.build_scroll = app.build_scroll.saturating_sub(1),
            KeyCode::Down | KeyCode::Char('j') => app.build_scroll += 1,
            KeyCode::Char('r') => {
                let root = s(&current, "rootDir");
                app.input("Root directory", &[("Root directory", root.as_str())], Submit::RootDir);
            }
            KeyCode::Char('t') => {
                let options =
                    app.templates().iter().map(|t| (format!("{}  {}", s(t, "group"), s(t, "label")), s(t, "id"))).collect();
                app.select("Dockerfile template", options, Submit::Template);
            }
            KeyCode::Char('e') | KeyCode::Enter => {
                let dockerfile = s(&current, "dockerfile");
                app.editor("Dockerfile", &dockerfile, Submit::Dockerfile);
            }
            _ => {}
        },
        AppTab::Domains => {
            let domains = app.get(Load::AppDetail).map(|data| list(data, "domains")).unwrap_or_default();
            if is_move(key.code) {
                app.domain_index = step(app.domain_index, domains.len(), key.code);
                return;
            }
            let selected = domains.get(app.domain_index).cloned();
            match (key.code, selected) {
                (KeyCode::Char('a'), _) => app.input("Add domain", &[("Hostname", "")], Submit::AddDomain),
                (KeyCode::Char('v'), Some(domain)) => app.mutate(
                    Method::POST,
                    format!("/apps/{id}/domains/{}/verify", s(&domain, "id")),
                    Payload::None,
                    "",
                    vec![Load::AppDetail],
                    After::Nothing,
                ),
                (KeyCode::Char('x'), Some(domain)) => app.confirm(
                    "Remove domain",
                    &format!("Remove {} from this app?", s(&domain, "hostname")),
                    None,
                    Submit::RemoveDomain(s(&domain, "id")),
                ),
                _ => {}
            }
        }
        AppTab::Settings => match key.code {
            KeyCode::Char('n') => {
                let name = s(&current, "name");
                app.input("Rename app", &[("App name", name.as_str())], Submit::RenameApp);
            }
            KeyCode::Char('t') if app.is_owner() => {
                let here = s(&app.project, "id");
                let options: Vec<(String, String)> = app
                    .projects
                    .iter()
                    .filter(|project| s(project, "id") != here && s(project, "role") == "owner")
                    .map(|project| (s(project, "name"), s(project, "id")))
                    .collect();
                if options.is_empty() {
                    app.notify("You have no other project to transfer this app to", true);
                    return;
                }
                app.select("Transfer to project", options, Submit::TransferApp);
            }
            _ => {}
        },
    }
}

fn env_key(app: &mut App, code: KeyCode) {
    let rows = app.env_rows();
    if is_move(code) {
        app.env_index = step(app.env_index, rows.len(), code);
        return;
    }
    let selected = rows.get(app.env_index).cloned();
    match (code, selected) {
        (KeyCode::Char('a'), _) => app.input("Add variable", &[("Key", ""), ("Value", "")], Submit::EnvAdd),
        (KeyCode::Char('e') | KeyCode::Enter, Some((key, value))) => {
            app.input(&format!("Edit {key}"), &[("Value", value.as_str())], Submit::EnvEdit(key.clone()))
        }
        (KeyCode::Char('x'), Some((key, _))) => app.submit(Submit::EnvRemove(key), Vec::new()),
        (KeyCode::Char('E'), _) => {
            let text: Vec<String> = rows.iter().map(|(key, value)| format!("{key}={value}")).collect();
            app.editor(".env", &text.join("\n"), Submit::EnvText);
        }
        (KeyCode::Char('v'), _) => app.reveal = !app.reveal,
        (KeyCode::Char('w'), _) => app.save_env(),
        _ => {}
    }
}
