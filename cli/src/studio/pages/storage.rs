use ratatui::Frame;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::{Constraint, Rect};
use ratatui::text::{Line, Span};

use super::{is_move, pending, step};
use serde_json::Value;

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

fn list_view(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let data = app.get(Load::Buckets);
    let buckets = data.map(|data| list(data, "buckets")).unwrap_or_default();
    let limit = data.map(|data| num(data, "limit")).unwrap_or(0.0) as usize;
    let used = data.map(|data| num(data, "used")).unwrap_or(0.0) as usize;
    let limit_bytes = data.map(|data| num(data, "limitBytes")).unwrap_or(0.0);
    let can_create = data.is_some() && used < limit;
    let mut title = vec![Span::raw("Storage")];
    if data.is_some() {
        title.push(Span::styled(format!("   {used} of {limit} buckets on your plan"), theme::muted()));
    }
    let body = header(
        frame,
        app,
        area,
        hits,
        &["Storage".to_string()],
        Line::from(title),
        vec![Btn::new('n', "New bucket", Kind::Primary).enabled(can_create)],
    );
    if pending(frame, app, body, Load::Buckets) {
        return;
    }
    if buckets.is_empty() {
        widgets::empty(
            frame,
            body,
            hits,
            "No buckets yet",
            "Create an S3 compatible bucket. Files are private until you make the bucket public.",
            Some(Btn::new('n', "New bucket", Kind::Primary).enabled(can_create)),
        );
        return;
    }
    let inner = widgets::card(frame, body, hits, Line::default(), &[]);
    let rows = buckets
        .iter()
        .map(|item| {
            vec![
                Line::from(Span::styled(s(item, "name"), theme::bold())),
                Line::from(Span::styled(App::usage_line(num(item, "sizeBytes"), limit_bytes), theme::muted())),
                Line::from(Span::styled(access_label(item), theme::muted())),
                Line::from(Span::styled(ago(&s(item, "createdAt")), theme::muted())),
            ]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Name", "Size", "Access", "Created"],
            widths: vec![Constraint::Fill(1), Constraint::Length(24), Constraint::Length(10), Constraint::Length(12)],
            rows,
            selected: Some(app.bucket_index),
            list: 0,
        },
    );
}

fn is_public(bucket: &Value) -> bool {
    bucket["public"].as_bool().unwrap_or(false)
}

fn access_label(bucket: &Value) -> &'static str {
    if is_public(bucket) {
        return "Public";
    }
    "Private"
}

fn access_button(bucket: &Value) -> &'static str {
    if is_public(bucket) {
        return "Make private";
    }
    "Make public"
}

fn bucket_name(app: &App) -> String {
    let buckets = app.get(Load::Buckets).map(|data| list(data, "buckets")).unwrap_or_default();
    buckets.iter().find(|item| Some(s(item, "id")) == app.bucket_id).map(|item| s(item, "name")).unwrap_or_default()
}

pub fn draw(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    if !app.bucket_open {
        list_view(frame, app, area, hits);
        return;
    }
    let buckets = app.get(Load::Buckets).map(|data| list(data, "buckets")).unwrap_or_default();
    let bucket = app.current_bucket();
    let name = bucket_name(app);
    let buttons = vec![
        Btn::new('p', access_button(&bucket), Kind::Secondary),
        Btn::new('c', "Connect", Kind::Secondary),
        Btn::new('u', "Upload", Kind::Primary),
        Btn::new('D', "Delete", Kind::Danger),
    ];
    let body = header(frame, app, area, hits, &["Storage".to_string(), name.clone()], Line::from(name), buttons);
    if pending(frame, app, body, Load::Objects) {
        return;
    }
    let s3 = &bucket["s3"];
    let data = app.get(Load::Buckets);
    let used = buckets
        .iter()
        .find(|item| Some(s(item, "id")) == app.bucket_id)
        .map(|item| num(item, "sizeBytes"))
        .unwrap_or(0.0);
    let limit = data.map(|data| num(data, "limitBytes")).unwrap_or(0.0);
    let mut facts = vec![
        ("Used", App::usage_line(used, limit)),
        ("Access", access_label(&bucket).to_string()),
        ("Region", s(s3, "region")),
        ("Endpoint", s(s3, "endpoint")),
    ];
    if is_public(&bucket) {
        facts.push(("Public URL", s(&bucket, "baseUrl")));
    }
    widgets::fact_grid(frame, body, &facts);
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

fn open_selected(app: &mut App) {
    let buckets = app.get(Load::Buckets).map(|data| list(data, "buckets")).unwrap_or_default();
    if let Some(item) = buckets.get(app.bucket_index) {
        let id = s(item, "id");
        app.open_bucket(id);
    }
}

fn list_key(app: &mut App, key: KeyEvent) {
    let data = app.get(Load::Buckets).cloned();
    let buckets = data.as_ref().map(|data| list(data, "buckets")).unwrap_or_default();
    let limit = data.as_ref().map(|data| num(data, "limit")).unwrap_or(0.0) as usize;
    let used = data.as_ref().map(|data| num(data, "used")).unwrap_or(0.0) as usize;
    if is_move(key.code) {
        app.bucket_index = step(app.bucket_index, buckets.len(), key.code);
        return;
    }
    match key.code {
        KeyCode::Enter | KeyCode::Char('l') | KeyCode::Right => open_selected(app),
        KeyCode::Char('n') if data.is_some() && used < limit => {
            app.input("New bucket", &[("Name", "")], Submit::CreateBucket)
        }
        KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
        _ => {}
    }
}

pub fn row(app: &mut App, index: usize) {
    if !app.bucket_open {
        app.bucket_index = index;
        open_selected(app);
        return;
    }
    app.object_index = index;
    activate(app);
}

pub fn key(app: &mut App, key: KeyEvent) {
    if !app.bucket_open {
        list_key(app, key);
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
                app.bucket_open = false;
            }
        }
        KeyCode::Char('u') => app.input("Upload file", &[("File path", "")], Submit::Upload),
        KeyCode::Char('D') => {
            let name = s(&app.current_bucket(), "name");
            app.confirm(
                "Delete bucket",
                &format!("Deleting bucket {name} removes every file in it."),
                Some(name),
                Submit::DeleteBucket,
            );
        }
        KeyCode::Char('p') => {
            let bucket = app.current_bucket();
            if is_public(&bucket) {
                app.confirm(
                    "Make bucket private",
                    "Public file URLs stop working immediately. Files stay readable with the S3 keys and through expiring links.",
                    None,
                    Submit::SetBucketAccess(false),
                );
                return;
            }
            app.confirm(
                "Make bucket public",
                "Anyone with a file's URL will be able to read every file in this bucket. Never keep secrets or private user files in a public bucket.",
                None,
                Submit::SetBucketAccess(true),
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
