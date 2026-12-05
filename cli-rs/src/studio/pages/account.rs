use ratatui::Frame;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::Paragraph;
use reqwest::Method;
use serde_json::Value;

use super::{is_move, pending, step};
use crate::api::{list, num, s};
use crate::studio::state::{Action, After, App, Focus, Hits, Load, Payload, Submit};
use crate::studio::theme;
use crate::studio::view::header;
use crate::studio::widgets::{self, BUTTON_HEIGHT, Btn, Kind, ListTable, badge, date};
use crate::ui::format_bytes;

enum Person {
    Owner(Value),
    Member(Value),
    Invite(Value),
}

fn people(app: &App) -> Vec<Person> {
    let Some(data) = app.get(Load::Members) else {
        return Vec::new();
    };
    let mut items = vec![Person::Owner(data["owner"].clone())];
    items.extend(list(data, "members").into_iter().map(Person::Member));
    items.extend(list(data, "invites").into_iter().map(Person::Invite));
    items
}

pub fn members(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let owner = app.is_owner();
    let data = app.get(Load::Members);
    let limit = data.map(|data| num(data, "limit")).unwrap_or(0.0) as usize;
    let used = data.map(|data| list(data, "members").len() + list(data, "invites").len()).unwrap_or(0);
    let mut buttons = Vec::new();
    if owner {
        buttons.push(Btn::new('i', "Invite member", Kind::Primary).enabled(data.is_some() && used < limit));
    } else {
        buttons.push(Btn::new('L', "Leave project", Kind::Danger));
    }
    let mut title = vec![Span::raw("Members")];
    if data.is_some() {
        title.push(Span::styled(format!("   {used} of {limit} seats used"), theme::muted()));
    }
    let body = header(frame, app, area, hits, &["Members".to_string()], Line::from(title), buttons);
    if pending(frame, app, body, Load::Members) {
        return;
    }
    let items = people(app);
    let mut actions = Vec::new();
    if owner {
        let removable = matches!(items.get(app.member_index), Some(Person::Member(_)) | Some(Person::Invite(_)));
        let mut label = "Remove";
        if matches!(items.get(app.member_index), Some(Person::Invite(_))) {
            label = "Revoke invite";
        }
        actions.push(Btn::new('x', label, Kind::Danger).enabled(removable));
    }
    let inner = widgets::card(frame, body, hits, Line::from("People"), &actions);
    let rows = items
        .iter()
        .map(|person| match person {
            Person::Owner(user) => vec![
                Line::from(Span::styled(s(user, "name"), theme::bold())),
                Line::from(Span::styled(s(user, "email"), theme::muted())),
                Line::from(badge("Owner", theme::SUCCESS)),
            ],
            Person::Member(user) => vec![
                Line::from(Span::styled(s(user, "name"), theme::bold())),
                Line::from(Span::styled(s(user, "email"), theme::muted())),
                Line::from(badge("Member", theme::MUTED)),
            ],
            Person::Invite(invite) => {
                let mut state = badge(&format!("Invited, expires {}", date(&s(invite, "expiresAt"))), theme::WARNING);
                if invite["expired"].as_bool().unwrap_or(false) {
                    state = badge("Invite expired", theme::DANGER);
                }
                vec![
                    Line::from(Span::styled("Pending invite", theme::muted())),
                    Line::from(Span::styled(s(invite, "email"), theme::muted())),
                    Line::from(state),
                ]
            }
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Name", "Email", "Role"],
            widths: vec![Constraint::Fill(1), Constraint::Fill(2), Constraint::Length(30)],
            rows,
            selected: Some(app.member_index),
            list: 0,
        },
    );
}

pub fn members_key(app: &mut App, key: KeyEvent) {
    let items = people(app);
    if is_move(key.code) {
        app.member_index = step(app.member_index, items.len(), key.code);
        return;
    }
    let owner = app.is_owner();
    match key.code {
        KeyCode::Char('i') if owner => app.input("Invite member", &[("Email", "")], Submit::Invite),
        KeyCode::Char('L') if !owner => {
            let name = s(&app.project, "name");
            app.confirm(
                "Leave project",
                &format!("Leaving {name} removes your access until the owner invites you again."),
                None,
                Submit::Leave,
            );
        }
        KeyCode::Char('x') if owner => match items.get(app.member_index) {
            Some(Person::Member(user)) => {
                let email = s(user, "email");
                app.confirm(
                    "Remove member",
                    &format!("Removing {email} takes away their access to this project."),
                    None,
                    Submit::RemoveMember(s(user, "id")),
                );
            }
            Some(Person::Invite(invite)) => {
                let email = s(invite, "email");
                app.confirm(
                    "Revoke invite",
                    &format!("Revoke the invite for {email}?"),
                    None,
                    Submit::RevokeInvite(s(invite, "id")),
                );
            }
            _ => {}
        },
        KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
        _ => {}
    }
}

pub fn settings(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let body = header(frame, app, area, hits, &["Settings".to_string()], Line::from("Settings"), Vec::new());
    if !app.is_owner() {
        widgets::empty(frame, body, hits, "Owner only", "Only the project owner can change these settings.", None);
        return;
    }
    let [general, danger] = Layout::vertical([Constraint::Length(13), Constraint::Length(12)]).spacing(1).areas(body);
    let inner = widgets::card(frame, general, hits, Line::from("General"), &[]);
    frame.render_widget(
        Paragraph::new(Span::styled("Project name", theme::bold())),
        Rect { height: 1, ..inner },
    );
    let rename = [Btn::new('n', "Rename", Kind::Primary)];
    let button_width = widgets::buttons_width(&rename);
    let row = Rect { y: inner.y + 1, height: 3, ..inner };
    widgets::value_box(
        frame,
        Rect { width: row.width.saturating_sub(button_width + 2), ..row },
        &s(&app.project, "name"),
        false,
        theme::BG,
    );
    widgets::buttons(frame, row, hits, &rename, true, theme::BG);
    let tone = widgets::blend(theme::DANGER, theme::BG, 0.45);
    let inner = widgets::card_tone(frame, danger, hits, Line::from("Danger zone"), &[], tone);
    let row = Rect { height: 3, ..inner };
    frame.render_widget(
        Paragraph::new(Span::styled("Delete this project", theme::bold())),
        Rect { y: row.y + 1, height: 1, ..row },
    );
    widgets::buttons(frame, row, hits, &[Btn::new('D', "Delete project", Kind::Danger)], true, theme::BG);
}

pub fn settings_key(app: &mut App, key: KeyEvent) {
    if !app.is_owner() {
        if matches!(key.code, KeyCode::Esc | KeyCode::Left) {
            app.focus = Focus::Sidebar;
        }
        return;
    }
    match key.code {
        KeyCode::Char('n') => {
            let name = s(&app.project, "name");
            app.input("Rename project", &[("Project name", name.as_str())], Submit::RenameProject);
        }
        KeyCode::Char('D') => {
            let slug = s(&app.project, "slug");
            app.confirm(
                "Delete project",
                &format!("Deleting {slug} removes all apps, deployments, storage and database."),
                Some(slug),
                Submit::DeleteProject,
            );
        }
        KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
        _ => {}
    }
}

fn limit_text(bytes: f64) -> String {
    format_bytes(bytes)
}

fn plan_lines(plan: &Value) -> Vec<Line<'static>> {
    let mut sleep = "Apps never sleep".to_string();
    if let Some(minutes) = plan["sleepAfterMinutes"].as_u64() {
        sleep = format!("Apps sleep after {minutes} min idle");
    }
    let item = |text: String| {
        Line::from(vec![Span::styled("•  ", Style::new().fg(theme::SUCCESS)), Span::raw(text)])
    };
    vec![
        item(format!("{} projects", s(plan, "projects"))),
        item(format!("{} apps per project", s(plan, "apps"))),
        item(format!("{} database per project", limit_text(num(plan, "dbBytes")))),
        item(format!("{} storage per project", limit_text(num(plan, "storageBytes")))),
        item(format!("{} builds per day", s(plan, "buildsPerDay"))),
        item(sleep),
    ]
}

fn price_line(plan: &Value) -> Line<'static> {
    Line::from(vec![
        Span::styled(format!("${}", s(plan, "price")), theme::bold()),
        Span::styled(" / month", theme::muted()),
    ])
}

fn subscription_state(data: &Value) -> (bool, bool, bool) {
    let subscription = &data["subscription"];
    let has = subscription.is_object();
    let status = s(subscription, "status");
    let active = has && (status == "ACTIVE" || status == "PAST_DUE");
    let ending = active && subscription["endsAt"].is_string();
    (has, active, ending)
}

pub fn subscription(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let data = app.get(Load::Billing);
    let mut buttons = Vec::new();
    if let Some(data) = data
        && subscription_state(data).0
    {
        buttons.push(Btn::new('m', "Manage billing", Kind::Secondary));
    }
    let body = header(frame, app, area, hits, &["Subscription".to_string()], Line::from("Subscription"), buttons);
    if pending(frame, app, body, Load::Billing) {
        return;
    }
    let Some(data) = data else {
        return;
    };
    let (_, active, ending) = subscription_state(data);
    let plan = &data["plan"];
    let subscription = &data["subscription"];
    let mut top = 0;
    if s(subscription, "status") == "PAST_DUE" {
        frame.render_widget(
            Paragraph::new(Line::from(vec![
                badge("Payment failed", theme::DANGER),
                Span::styled(
                    "   Update your payment method in Manage billing to keep Pro.",
                    Style::new().fg(theme::DANGER),
                ),
            ])),
            Rect { height: 1, ..body },
        );
        top = 2;
    }
    let area = widgets::shrink_top(body, top);
    let [plans, usage] = Layout::vertical([Constraint::Length(23), Constraint::Min(8)]).spacing(1).areas(area);
    let [free, pro] = Layout::horizontal([Constraint::Fill(1), Constraint::Fill(1)]).spacing(2).areas(plans);
    for (rect, key) in [(free, "free"), (pro, "pro")] {
        let card = &data["plans"][key];
        let current = s(card, "id") == s(plan, "id");
        let mut title = vec![Span::raw(s(card, "name"))];
        if current {
            title.push(Span::raw("   "));
            title.push(badge("Current plan", theme::SUCCESS));
        }
        let mut border = theme::BORDER;
        if current {
            border = widgets::blend(theme::SUCCESS, theme::BG, 0.5);
        }
        let inner = widgets::card_tone(frame, rect, hits, Line::from(title), &[], border);
        let mut lines = vec![price_line(card), Line::from("")];
        lines.extend(plan_lines(card));
        frame.render_widget(Paragraph::new(lines), inner);
        if key != "pro" {
            continue;
        }
        let mut note = String::new();
        let action;
        if !active {
            action = Btn::new('u', "Upgrade to Pro", Kind::Primary);
        } else if ending {
            note = format!("Cancelled, ends {}", date(&s(subscription, "endsAt")));
            action = Btn::new('r', "Resume subscription", Kind::Secondary);
        } else {
            if let Some(renews) = subscription["renewsAt"].as_str() {
                note = format!("Renews {}", date(renews));
            }
            action = Btn::new('c', "Cancel subscription", Kind::Secondary);
        }
        let footer = Rect { y: inner.y + inner.height.saturating_sub(BUTTON_HEIGHT), height: BUTTON_HEIGHT, ..inner };
        widgets::divider(frame, rect, footer.y.saturating_sub(2), border);
        if note.is_empty() {
            let block = Rect { y: footer.y, height: BUTTON_HEIGHT, ..footer };
            widgets::button(frame, block, &action, theme::BG);
            hits.push((block, Action::Key(action.key)));
        } else {
            frame.render_widget(
                Paragraph::new(Span::styled(note, theme::muted())),
                Rect { y: footer.y + 1, height: 1, ..footer },
            );
            widgets::buttons(frame, footer, hits, &[action], true, theme::BG);
        }
    }
    let inner = widgets::card(frame, usage, hits, Line::from("Usage by project"), &[]);
    let projects = list(data, "projects");
    let rows = projects
        .iter()
        .map(|project| {
            let used = &project["usage"];
            let mut state = Line::from(badge("Active", theme::SUCCESS));
            if !project["allowed"].as_bool().unwrap_or(false) {
                state = Line::from(badge("Paused", theme::WARNING));
            }
            vec![
                Line::from(Span::styled(s(project, "name"), theme::bold())),
                Line::from(format!("{} / {}", s(used, "apps"), s(plan, "apps"))),
                Line::from(App::usage_line(num(used, "dbBytes"), num(plan, "dbBytes"))),
                Line::from(App::usage_line(num(used, "storageBytes"), num(plan, "storageBytes"))),
                state,
            ]
        })
        .collect();
    widgets::list_table(
        frame,
        inner,
        hits,
        ListTable {
            header: vec!["Project", "Apps", "Database", "Storage", "Status"],
            widths: vec![
                Constraint::Fill(2),
                Constraint::Length(8),
                Constraint::Length(22),
                Constraint::Length(22),
                Constraint::Length(10),
            ],
            rows,
            selected: None,
            list: 0,
        },
    );
}

pub fn subscription_key(app: &mut App, key: KeyEvent) {
    let Some(data) = app.get(Load::Billing).cloned() else {
        return;
    };
    let (has, active, ending) = subscription_state(&data);
    match key.code {
        KeyCode::Char('u') if !active => app.mutate(
            Method::POST,
            "/billing/checkout".to_string(),
            Payload::None,
            "Finish checkout in your browser",
            vec![Load::Billing],
            After::OpenUrl,
        ),
        KeyCode::Char('c') if active && !ending => app.confirm(
            "Cancel Pro",
            "Pro stays active until the end of the billing period, then the project falls back to Free.",
            None,
            Submit::CancelPlan,
        ),
        KeyCode::Char('r') if ending => app.mutate(
            Method::POST,
            "/billing/resume".to_string(),
            Payload::None,
            "Pro is active again and will renew.",
            vec![Load::Billing],
            After::Nothing,
        ),
        KeyCode::Char('m') if has => app.mutate(
            Method::GET,
            "/billing/portal".to_string(),
            Payload::None,
            "Opening billing in your browser",
            Vec::new(),
            After::OpenUrl,
        ),
        KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
        _ => {}
    }
}
