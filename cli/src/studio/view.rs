use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Borders, Clear, Padding, Paragraph, Wrap};

use super::pages;
use super::state::{Action, App, Focus, Hits, Modal, NAV, Rotate};
use super::theme;
use super::widgets::{self, BUTTON_HEIGHT, Btn, Kind, half_row};
use crate::api::s;

const SPINNER: [&str; 8] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧"];
const SIDEBAR_WIDTH: u16 = 32;

pub fn spinner(app: &App) -> &'static str {
    spinner_frame(app.frame)
}

pub fn spinner_frame(frame: u64) -> &'static str {
    SPINNER[frame as usize % SPINNER.len()]
}

pub fn draw(frame: &mut Frame, app: &App, hits: &mut Hits) {
    let area = frame.area();
    frame.render_widget(Block::new().style(theme::base()), area);
    if app.modal.is_some() {
        modal(frame, app, area, hits);
        toast(frame, app, area);
        return;
    }
    let [side, main] = Layout::horizontal([Constraint::Length(SIDEBAR_WIDTH), Constraint::Min(30)]).areas(area);
    sidebar(frame, app, side, hits);
    let [body, footer] = Layout::vertical([Constraint::Min(5), Constraint::Length(1)]).areas(main);
    let inner = Rect {
        x: body.x + 3,
        y: body.y + 1,
        width: body.width.saturating_sub(6),
        height: body.height.saturating_sub(2),
    };
    if app.needs_project() {
        widgets::empty(
            frame,
            inner,
            hits,
            "Create your first project",
            "Projects hold your apps, storage and database.",
            Some(Btn::new('n', "New project", Kind::Primary)),
        );
    } else {
        pages::draw(frame, app, inner, hits);
    }
    status_bar(frame, app, footer);
    toast(frame, app, body);
}

pub fn pill(frame: &mut Frame, rect: Rect, text: Line<'static>, fill: Color, on: Color) {
    if rect.y > 0 {
        frame.render_widget(
            Paragraph::new(half_row(rect.width, fill, on, true)),
            Rect { y: rect.y - 1, height: 1, ..rect },
        );
    }
    frame.render_widget(Paragraph::new(text).style(Style::new().bg(fill)), rect);
    frame.render_widget(Paragraph::new(half_row(rect.width, fill, on, false)), Rect { y: rect.y + 1, height: 1, ..rect });
}

fn sidebar(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let block = Block::new()
        .borders(Borders::RIGHT)
        .border_style(Style::new().fg(theme::BORDER))
        .padding(Padding::new(2, 2, 1, 1));
    let inner = block.inner(area);
    frame.render_widget(block, area);
    let nav_height = NAV.len() as u16 * 2 + 1;
    let [logo, nav, _, project, _, user, _, logout] = Layout::vertical([
        Constraint::Length(2),
        Constraint::Length(nav_height),
        Constraint::Min(0),
        Constraint::Length(3),
        Constraint::Length(1),
        Constraint::Length(2),
        Constraint::Length(1),
        Constraint::Length(BUTTON_HEIGHT),
    ])
    .areas(inner);
    frame.render_widget(
        Paragraph::new(Line::from(vec![
            Span::styled(" Reverhost", theme::bold()),
            Span::styled("  studio", theme::muted()),
        ])),
        logo,
    );
    for (index, (label, section)) in NAV.iter().enumerate() {
        let rect = Rect { x: nav.x, y: nav.y + 1 + index as u16 * 2, width: nav.width, height: 1 };
        let active = *section == Some(app.section);
        let cursor = app.focus == Focus::Sidebar && app.nav_index == index;
        let mut style = Style::new().fg(theme::MUTED);
        if active || cursor {
            style = Style::new().fg(theme::FG).add_modifier(Modifier::BOLD);
        }
        let text = Line::from(vec![Span::styled("  ", style), Span::styled(label.to_string(), style)]);
        if active {
            pill(frame, rect, text, theme::SURFACE_3, theme::BG);
        } else if cursor {
            pill(frame, rect, text, theme::SURFACE_2, theme::BG);
        } else {
            frame.render_widget(Paragraph::new(text), rect);
        }
        hits.push((Rect { y: rect.y - 1, height: 3, ..rect }, Action::Nav(index)));
    }
    let mut name = s(&app.project, "name");
    if app.project.is_null() {
        name = "No projects".to_string();
    }
    let switcher = Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(theme::BORDER_STRONG).bg(theme::BG))
        .style(theme::base())
        .padding(Padding::horizontal(1));
    let switcher_inner = switcher.inner(project);
    frame.render_widget(switcher, project);
    let [text_area, key_area] =
        Layout::horizontal([Constraint::Min(4), Constraint::Length(6)]).areas(switcher_inner);
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(name, theme::bold()))),
        text_area,
    );
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled("ctrl+p", theme::muted()))).alignment(Alignment::Right),
        key_area,
    );
    hits.push((project, Action::Project));
    frame.render_widget(
        Paragraph::new(vec![
            Line::from(Span::styled(format!(" {}", s(&app.user, "name")), theme::bold())),
            Line::from(Span::styled(format!(" {}", s(&app.user, "email")), theme::muted())),
        ]),
        user,
    );
    let button = Btn::new('L', "Log out", Kind::Secondary);
    let rect = Rect { width: logout.width, ..logout };
    log_out_button(frame, rect, &button);
    hits.push((rect, Action::Logout));
}

fn log_out_button(frame: &mut Frame, rect: Rect, button: &Btn) {
    let fill = theme::BUTTON;
    let style = Style::new().fg(theme::FG).bg(fill).add_modifier(Modifier::BOLD);
    let label = format!("{:^width$}", button.label, width = rect.width as usize);
    frame.render_widget(
        Paragraph::new(vec![
            half_row(rect.width, fill, theme::BG, true),
            Line::from(Span::styled(label, style)),
            half_row(rect.width, fill, theme::BG, false),
        ]),
        rect,
    );
}

fn status_bar(frame: &mut Frame, app: &App, area: Rect) {
    let mut spans = vec![Span::raw("   ")];
    for (key, label) in [
        ("tab", "focus"),
        ("j/k", "move"),
        ("enter", "open"),
        ("esc", "back"),
        ("ctrl+p", "project"),
        ("ctrl+r", "refresh"),
        ("?", "help"),
        ("q", "quit"),
    ] {
        spans.push(Span::styled(key, Style::new().fg(theme::FG)));
        spans.push(Span::styled(format!(" {label}    "), theme::muted()));
    }
    let mut right = Vec::new();
    if !app.loading.is_empty() || app.busy > 0 {
        right.push(Span::styled(format!("{} ", spinner(app)), Style::new().fg(theme::INFO)));
        right.push(Span::styled("Working   ", theme::muted()));
    }
    let [left_area, right_area] = Layout::horizontal([Constraint::Min(0), Constraint::Length(14)]).areas(area);
    frame.render_widget(Paragraph::new(Line::from(spans)), left_area);
    frame.render_widget(Paragraph::new(Line::from(right).right_aligned()), right_area);
}

fn toast(frame: &mut Frame, app: &App, area: Rect) {
    let Some(toast) = &app.toast else {
        return;
    };
    let max = area.width.saturating_sub(6).min(64);
    let length = toast.text.chars().count() as u16;
    let width = (length + 8).min(max).max(24);
    let lines = length / width.saturating_sub(8).max(1) + 1;
    let height = lines + 4;
    let rect = Rect {
        x: area.x + area.width.saturating_sub(width + 3),
        y: area.y + area.height.saturating_sub(height + 1),
        width,
        height,
    };
    let mut color = theme::SUCCESS;
    if toast.error {
        color = theme::DANGER;
    }
    let behind = widgets::backdrop(frame, rect);
    frame.render_widget(Clear, rect);
    frame.render_widget(
        Paragraph::new(Line::from(vec![
            Span::styled("● ", Style::new().fg(color)),
            Span::styled(toast.text.clone(), Style::new().fg(theme::FG)),
        ]))
        .wrap(Wrap { trim: true })
        .block(
            Block::new()
                .borders(Borders::ALL)
                .border_type(BorderType::Rounded)
                .border_style(Style::new().fg(theme::BORDER_STRONG))
                .style(Style::new().bg(theme::SURFACE_2))
                .padding(Padding::new(2, 2, 1, 1)),
        ),
        rect,
    );
    widgets::restore_backdrop(frame, behind);
}

fn centered(area: Rect, width: u16, height: u16) -> Rect {
    let width = width.min(area.width.saturating_sub(2));
    let height = height.min(area.height.saturating_sub(2));
    Rect { x: area.x + (area.width - width) / 2, y: area.y + (area.height - height) / 2, width, height }
}

const DIALOG_HEAD: u16 = 6;
const DIALOG_FOOT: u16 = 8;
const DIALOG_PLAIN_FOOT: u16 = 2;

struct Dialog {
    body: Rect,
    footer: Rect,
}

fn dialog(frame: &mut Frame, rect: Rect, title: &str, footer: bool) -> Dialog {
    let block = Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(theme::BORDER_STRONG).bg(theme::BG))
        .style(theme::base());
    frame.render_widget(Clear, rect);
    frame.render_widget(block, rect);
    let x = rect.x + 4;
    let width = rect.width.saturating_sub(8);
    let bottom = rect.y + rect.height;
    frame.render_widget(
        Paragraph::new(Span::styled(title.to_string(), theme::bold())),
        Rect { x, y: rect.y + 2, width, height: 1 },
    );
    widgets::divider(frame, rect, rect.y + 4, theme::BORDER);
    let top = rect.y + DIALOG_HEAD;
    let mut end = bottom.saturating_sub(DIALOG_PLAIN_FOOT);
    let mut buttons = Rect { x, y: bottom, width, height: 0 };
    if footer {
        end = bottom.saturating_sub(DIALOG_FOOT);
        widgets::divider(frame, rect, end + 1, theme::BORDER);
        buttons = Rect { x, y: end + 3, width, height: BUTTON_HEIGHT };
    }
    Dialog { body: Rect { x, y: top, width, height: end.saturating_sub(top) }, footer: buttons }
}

fn dialog_size(body: u16, footer: bool) -> u16 {
    if footer {
        return body + DIALOG_HEAD + DIALOG_FOOT;
    }
    body + DIALOG_HEAD + DIALOG_PLAIN_FOOT
}

fn dialog_buttons(frame: &mut Frame, row: Rect, hits: &mut Hits, ok: &str, kind: Kind, ok_key: char) {
    let list = [Btn::new('\x1b', "Cancel", Kind::Secondary), Btn::new(ok_key, ok, kind)];
    let mut scratch = Vec::new();
    widgets::buttons(frame, row, &mut scratch, &list, true, theme::BG);
    for (rect, action) in scratch {
        let mapped = match action {
            Action::Key('\x1b') => Action::Cancel,
            _ => Action::Ok,
        };
        hits.push((rect, mapped));
    }
}

fn modal(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let Some(modal) = &app.modal else {
        return;
    };
    match modal {
        Modal::Input { title, fields, focus, .. } => {
            let height = dialog_size(fields.len() as u16 * 5 - 1, true);
            let parts = dialog(frame, centered(area, 72, height), title, true);
            let inner = parts.body;
            for (index, field) in fields.iter().enumerate() {
                let y = inner.y + index as u16 * 5;
                frame.render_widget(
                    Paragraph::new(Span::styled(field.label.clone(), theme::bold())),
                    Rect { y, height: 1, ..inner },
                );
                let rect = Rect { y: y + 1, height: 3, ..inner };
                widgets::input_box(frame, rect, &field.value, index == *focus, theme::BG);
                hits.push((rect, Action::Field(index)));
            }
            dialog_buttons(frame, parts.footer, hits, "Save", Kind::Primary, '\n');
        }
        Modal::Confirm { title, text, expect, typed, .. } => {
            let mut body = 3;
            if expect.is_some() {
                body += 5;
            }
            let parts = dialog(frame, centered(area, 72, dialog_size(body, true)), title, true);
            let inner = parts.body;
            frame.render_widget(
                Paragraph::new(Span::styled(text.clone(), theme::muted())).wrap(Wrap { trim: true }),
                Rect { height: 3.min(inner.height), ..inner },
            );
            let mut kind = Kind::Primary;
            let mut ok_key = 'y';
            if let Some(expected) = expect {
                kind = Kind::Danger;
                ok_key = '\n';
                frame.render_widget(
                    Paragraph::new(Line::from(vec![
                        Span::styled("Type ", theme::muted()),
                        Span::styled(expected.clone(), theme::bold()),
                        Span::styled(" to confirm", theme::muted()),
                    ])),
                    Rect { y: inner.y + 4, height: 1, ..inner },
                );
                widgets::input_box(frame, Rect { y: inner.y + 5, height: 3, ..inner }, typed, true, theme::BG);
            }
            dialog_buttons(frame, parts.footer, hits, "Confirm", kind, ok_key);
        }
        Modal::Select { title, options, index, action, .. } => {
            let footer = action.is_some();
            let height = dialog_size(options.len() as u16 * 2 + 1, footer).min(area.height.saturating_sub(4));
            let parts = dialog(frame, centered(area, 72, height), title, footer);
            if let Some(action) = action {
                let list = [Btn::new('\x1b', "Cancel", Kind::Secondary), Btn::new(action.key, &action.label, Kind::Primary)];
                let mut scratch = Vec::new();
                widgets::buttons(frame, parts.footer, &mut scratch, &list, true, theme::BG);
                for (rect, hit) in scratch {
                    let mut mapped = hit;
                    if matches!(mapped, Action::Key('\x1b')) {
                        mapped = Action::Cancel;
                    }
                    hits.push((rect, mapped));
                }
            }
            let inner = parts.body;
            let inner = Rect { x: inner.x.saturating_sub(2), width: inner.width + 4, ..inner };
            let visible = (inner.height.saturating_sub(1) / 2) as usize;
            let offset = widgets::offset_for(*index, visible);
            for (position, (label, _)) in options.iter().enumerate().skip(offset).take(visible) {
                let rect = Rect { y: inner.y + 1 + (position - offset) as u16 * 2, height: 1, ..inner };
                let mut style = Style::new().fg(theme::MUTED);
                if position == *index {
                    style = Style::new().fg(theme::FG).add_modifier(Modifier::BOLD);
                }
                let text = Line::from(Span::styled(format!("  {label}"), style));
                if position == *index {
                    pill(frame, rect, text, theme::TAB_ACTIVE, theme::BG);
                } else {
                    frame.render_widget(Paragraph::new(text), rect);
                }
                hits.push((Rect { y: rect.y.saturating_sub(1), height: 3, ..rect }, Action::Pick(position)));
            }
        }
        Modal::Editor { title, lines, row, col, .. } => {
            let rect = centered(area, area.width * 9 / 10, area.height * 9 / 10);
            let parts = dialog(frame, rect, title, true);
            let text_area = parts.body;
            let editor = Block::new()
                .borders(Borders::ALL)
                .border_type(BorderType::Rounded)
                .border_style(Style::new().fg(theme::SUCCESS).bg(theme::BG))
                .style(theme::base())
                .padding(Padding::new(1, 1, 0, 0));
            let text_inner = editor.inner(text_area);
            frame.render_widget(editor, text_area);
            let height = text_inner.height as usize;
            let offset = widgets::offset_for(*row, height);
            let gutter = 6;
            let room = (text_inner.width as usize).saturating_sub(gutter + 1);
            let shift = col.saturating_sub(room.saturating_sub(1));
            let mut rendered = Vec::new();
            for (index, line) in lines.iter().enumerate().skip(offset).take(height) {
                let number = Span::styled(format!("{:>3}   ", index + 1), theme::muted());
                let chars: Vec<char> = line.chars().skip(shift).collect();
                if index != *row {
                    rendered.push(Line::from(vec![number, Span::raw(chars.into_iter().take(room).collect::<String>())]));
                    continue;
                }
                let at = col - shift;
                let before: String = chars.iter().take(at).collect();
                let cursor: String = chars.get(at).map(|c| c.to_string()).unwrap_or_else(|| " ".to_string());
                let after: String = chars.iter().skip(at + 1).take(room.saturating_sub(at + 1)).collect();
                rendered.push(Line::from(vec![
                    number,
                    Span::raw(before),
                    Span::styled(cursor, Style::new().fg(theme::BG).bg(theme::SUCCESS)),
                    Span::raw(after),
                ]));
            }
            frame.render_widget(Paragraph::new(rendered), text_inner);
            dialog_buttons(frame, parts.footer, hits, "Save", Kind::Primary, '\x13');
        }
        Modal::Secrets { title, items, index, reveal, rotate } => {
            let height = dialog_size(items.len() as u16 * 5 - 1, true);
            let parts = dialog(frame, centered(area, 100, height), title, true);
            let inner = parts.body;
            for (position, item) in items.iter().enumerate() {
                let y = inner.y + position as u16 * 5;
                frame.render_widget(
                    Paragraph::new(Span::styled(item.label.clone(), theme::bold())),
                    Rect { y, height: 1, ..inner },
                );
                let mut shown = item.value.clone();
                if item.hidden && !*reveal {
                    shown = widgets::mask_url(&item.value);
                }
                let rect = Rect { y: y + 1, height: 3, ..inner };
                widgets::value_box(frame, rect, &shown, position == *index, theme::BG);
                hits.push((rect, Action::Field(position)));
            }
            let mut show = "Show";
            if *reveal {
                show = "Hide";
            }
            let mut rotate_label = "Rotate keys";
            if *rotate == Rotate::Password {
                rotate_label = "Reset password";
            }
            widgets::buttons(
                frame,
                parts.footer,
                hits,
                &[
                    Btn::new('v', show, Kind::Secondary),
                    Btn::new('r', rotate_label, Kind::Secondary),
                    Btn::new('c', "Copy", Kind::Primary),
                ],
                true,
                theme::BG,
            );
        }
        Modal::Help => {
            let keys = [
                ("tab", "Switch between sidebar and page"),
                ("j / k, arrows", "Move the selection"),
                ("enter", "Open the selected item"),
                ("esc", "Go back or close a dialog"),
                ("1-6, [ ]", "Switch tabs"),
                ("ctrl+p", "Switch project"),
                ("ctrl+r, F5", "Refresh"),
                ("ctrl+l", "Redraw the screen"),
                ("ctrl+s", "Save in the editor"),
                ("letters", "Each button shows its key"),
                ("q, ctrl+c", "Quit"),
            ];
            let inner = dialog(frame, centered(area, 72, dialog_size(keys.len() as u16 * 2 - 1, false)), "Keyboard", false).body;
            let lines: Vec<Line> = keys
                .iter()
                .flat_map(|(key, text)| {
                    [
                        Line::from(vec![
                            Span::styled(format!("{key:<18}"), theme::bold()),
                            Span::styled(*text, theme::muted()),
                        ]),
                        Line::from(""),
                    ]
                })
                .collect();
            frame.render_widget(Paragraph::new(lines), inner);
            hits.push((inner, Action::Cancel));
        }
    }
}

pub fn header(
    frame: &mut Frame,
    app: &App,
    area: Rect,
    hits: &mut Hits,
    crumbs: &[String],
    title: Line<'static>,
    list: Vec<Btn>,
) -> Rect {
    let mut parts = vec![s(&app.project, "name")];
    parts.extend(crumbs.iter().cloned());
    parts.retain(|part| !part.is_empty());
    frame.render_widget(
        Paragraph::new(Span::styled(parts.join("  /  "), theme::muted())),
        Rect { height: 1, ..area },
    );
    let row = Rect { y: area.y + 2, height: BUTTON_HEIGHT, ..area };
    let title_width = row.width.saturating_sub(widgets::buttons_width(&list) + 2);
    frame.render_widget(
        Paragraph::new(title.style(theme::bold())),
        Rect { y: row.y + 1, width: title_width, height: 1, ..row },
    );
    widgets::buttons(frame, row, hits, &list, true, theme::BG);
    widgets::shrink_top(area, BUTTON_HEIGHT + 4)
}
