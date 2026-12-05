use ratatui::Frame;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::{Constraint, Rect};
use ratatui::text::{Line, Span};

use super::{is_move, pending, step};
use crate::api::{list, num, s};
use crate::studio::state::{App, Focus, Hits, Load, Rotate, Submit, open_url};
use crate::studio::theme;
use crate::studio::view::header;
use crate::studio::widgets::{self, Btn, Kind, ListTable, ago, badge};
use crate::ui::format_bytes;

fn objects(app: &App) -> Vec<serde_json::Value> {
    app.get(Load::Objects).map(|data| list(data, "objects")).unwrap_or_default()
}

fn display_name(key: &str, prefix: &str) -> String {
    key.strip_prefix(prefix).unwrap_or(key).to_string()
}

pub fn draw(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let buckets = app.get(Load::Buckets).map(|data| list(data, "buckets")).unwrap_or_default();
    let bucket = app.current_bucket();
    let has_bucket = !buckets.is_empty();
    let mut buttons = Vec::new();
    if has_bucket {
        buttons.push(Btn::new('c', "Connect", Kind::Secondary));
        buttons.push(Btn::new('u', "Upload", Kind::Primary));
        buttons.push(Btn::new('D', "Delete", Kind::Danger));
    }
    let mut title = "Storage".to_string();
    if !s(&bucket, "name").is_empty() {
        title = s(&bucket, "name");
    }
    let body = header(frame, app, area, hits, &["Storage".to_string()], Line::from(title), buttons);
    if pending(frame, app, body, Load::Buckets) {
        return;
    }
    if !has_bucket {
        widgets::empty(
            frame,
            body,
            hits,
            "No storage yet",
            "Create S3 compatible storage for this project. Files are public by URL.",
            Some(Btn::new('c', "Create storage", Kind::Primary)),
        );
        return;
    }
    let s3 = &bucket["s3"];
    let data = app.get(Load::Buckets);
    let used = data.map(|data| num(data, "usedBytes")).unwrap_or(0.0);
    let limit = data.map(|data| num(data, "limitBytes")).unwrap_or(0.0);
    widgets::fact_grid(
        frame,
        body,
        &[
            ("Used", App::usage_line(used, limit)),
            ("Region", s(s3, "region")),
            ("Endpoint", s(s3, "endpoint")),
            ("Public URL", s(&bucket, "baseUrl")),
        ],
    );
    let files = widgets::shrink_top(body, widgets::FACT_GRID_HEIGHT + 2);
    if pending(frame, app, files, Load::Objects) {
        return;
    }
    let mut location = vec![Span::raw("Files")];
    if !app.prefix.is_empty() {
        location.push(Span::styled(format!("   /{}", app.prefix.trim_end_matches('/')), theme::muted()));
    }
    let items = objects(app);
    let selected_file = items.get(app.object_index).is_some_and(|object| !object["isFolder"].as_bool().unwrap_or(false));
    let inner = widgets::card(
        frame,
        files,
        hits,
        Line::from(location),
        &[
            Btn::new('o', "Open", Kind::Secondary).enabled(selected_file),
            Btn::new('y', "Copy link", Kind::Secondary).enabled(selected_file),
            Btn::new('x', "Delete", Kind::Danger).enabled(selected_file),
        ],
    );
    if items.is_empty() {
        widgets::empty(frame, inner, hits, "No files here yet", "Upload a file to this folder.", None);
        return;
    }
    let rows = items
        .iter()
        .map(|object| {
            let name = display_name(&s(object, "key"), &app.prefix);
            if object["isFolder"].as_bool().unwrap_or(false) {
                return vec![
                    Line::from(vec![badge("Folder", theme::INFO), Span::raw("  "), Span::styled(name, theme::bold())]),
                    Line::from(""),
                    Line::from(""),
                ];
            }
            vec![
                Line::from(Span::styled(name, theme::bold())),
                Line::from(Span::styled(format_bytes(num(object, "size")), theme::muted())),
                Line::from(Span::styled(ago(&s(object, "lastModified")), theme::muted())),
            ]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Name", "Size", "Modified"],
            widths: vec![Constraint::Fill(1), Constraint::Length(10), Constraint::Length(12)],
            rows,
            selected: Some(app.object_index),
            list: 0,
        },
    );
}

fn go_to(app: &mut App, prefix: String) {
    app.prefix = prefix;
    app.object_index = 0;
    app.data.remove(&Load::Objects);
    app.loading.remove(&Load::Objects);
    app.fetch(Load::Objects);
}

fn go_up(app: &mut App) -> bool {
    if app.prefix.is_empty() {
        return false;
    }
    let trimmed = app.prefix.trim_end_matches('/');
    let parent = match trimmed.rfind('/') {
        Some(index) => trimmed[..index + 1].to_string(),
        None => String::new(),
    };
    go_to(app, parent);
    true
}

fn activate(app: &mut App) {
    let Some(object) = objects(app).get(app.object_index).cloned() else {
        return;
    };
    if object["isFolder"].as_bool().unwrap_or(false) {
        go_to(app, s(&object, "key"));
        return;
    }
    open_url(&s(&object, "url"));
}

pub fn row(app: &mut App, index: usize) {
    app.object_index = index;
    activate(app);
}

pub fn key(app: &mut App, key: KeyEvent) {
    let has_bucket = app.bucket_id.is_some();
    if !has_bucket {
        match key.code {
            KeyCode::Char('c') if app.get(Load::Buckets).is_some() => {
                app.input("Create storage", &[("Name", "")], Submit::CreateBucket)
            }
            KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
            _ => {}
        }
        return;
    }
    let items = objects(app);
    if is_move(key.code) {
        app.object_index = step(app.object_index, items.len(), key.code);
        return;
    }
    let selected = items.get(app.object_index).cloned();
    let file = selected.filter(|object| !object["isFolder"].as_bool().unwrap_or(false));
    match key.code {
        KeyCode::Enter | KeyCode::Char('l') | KeyCode::Right => activate(app),
        KeyCode::Esc | KeyCode::Backspace | KeyCode::Char('h') | KeyCode::Left => {
            if !go_up(app) {
                app.focus = Focus::Sidebar;
            }
        }
        KeyCode::Char('u') => app.input("Upload file", &[("File path", "")], Submit::Upload),
        KeyCode::Char('D') => {
            let name = s(&app.current_bucket(), "name");
            app.confirm(
                "Delete storage",
                &format!("Deleting storage {name} removes every file in it."),
                Some(name),
                Submit::DeleteBucket,
            );
        }
        KeyCode::Char('c') => {
            let bucket = app.current_bucket();
            let s3 = &bucket["s3"];
            app.secrets(
                "S3 credentials",
                &[
                    ("Endpoint", s(s3, "endpoint"), false),
                    ("Region", s(s3, "region"), false),
                    ("Bucket", s(s3, "bucket"), false),
                    ("Access key ID", s(s3, "accessKeyId"), false),
                    ("Secret access key", s(s3, "secretAccessKey"), true),
                ],
                Rotate::Keys,
            );
        }
        KeyCode::Char('o') => {
            if let Some(object) = &file {
                open_url(&s(object, "url"));
            }
        }
        KeyCode::Char('y') => {
            if let Some(object) = &file {
                let url = s(object, "url");
                app.copy(&url, "Link");
            }
        }
        KeyCode::Char('x') => {
            if let Some(object) = file {
                let key = s(&object, "key");
                app.confirm("Delete file", &format!("Delete {key}?"), None, Submit::DeleteObject(key.clone()));
            }
        }
        _ => {}
    }
}
