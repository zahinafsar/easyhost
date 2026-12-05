mod account;
mod apps;
mod database;
mod storage;

use ratatui::Frame;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::Rect;
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Paragraph, Wrap};

use crate::studio::state::{App, Hits, Load, Section};
use crate::studio::theme;
use crate::studio::view::spinner;

pub fn draw(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    match app.section {
        Section::Apps => apps::draw(frame, app, area, hits),
        Section::Storage => storage::draw(frame, app, area, hits),
        Section::Databases => database::draw(frame, app, area, hits),
        Section::Members => account::members(frame, app, area, hits),
        Section::Settings => account::settings(frame, app, area, hits),
        Section::Subscription => account::subscription(frame, app, area, hits),
    }
}

pub fn key(app: &mut App, key: KeyEvent) {
    match app.section {
        Section::Apps => apps::key(app, key),
        Section::Storage => storage::key(app, key),
        Section::Databases => database::key(app, key),
        Section::Members => account::members_key(app, key),
        Section::Settings => account::settings_key(app, key),
        Section::Subscription => account::subscription_key(app, key),
    }
}

pub fn tab(app: &mut App, index: usize) {
    match app.section {
        Section::Apps => apps::tab(app, index),
        Section::Databases => database::tab(app, index),
        _ => {}
    }
}

pub fn row(app: &mut App, list: u8, index: usize) {
    match app.section {
        Section::Apps => apps::row(app, list, index),
        Section::Storage => storage::row(app, index),
        Section::Databases => database::row(app, list, index),
        Section::Members => app.member_index = index,
        _ => {}
    }
}

pub fn pending(frame: &mut Frame, app: &App, area: Rect, load: Load) -> bool {
    if app.get(load).is_some() {
        return false;
    }
    let line = match app.errors.get(&load) {
        Some(error) => Line::from(Span::styled(error.clone(), Style::new().fg(theme::DANGER))),
        None => Line::from(vec![
            Span::styled(format!("{} ", spinner(app)), Style::new().fg(theme::INFO)),
            Span::styled("Loading", theme::muted()),
        ]),
    };
    let rect = Rect { x: area.x, y: area.y + area.height / 3, width: area.width, height: 2 };
    frame.render_widget(Paragraph::new(line.centered()).wrap(Wrap { trim: true }), rect);
    true
}

pub fn step(index: usize, len: usize, code: KeyCode) -> usize {
    if len == 0 {
        return 0;
    }
    let last = len - 1;
    match code {
        KeyCode::Up | KeyCode::Char('k') => index.saturating_sub(1),
        KeyCode::Down | KeyCode::Char('j') => (index + 1).min(last),
        KeyCode::PageUp => index.saturating_sub(10),
        KeyCode::PageDown => (index + 10).min(last),
        KeyCode::Home | KeyCode::Char('g') => 0,
        KeyCode::End | KeyCode::Char('G') => last,
        _ => index.min(last),
    }
}

pub fn is_move(code: KeyCode) -> bool {
    matches!(
        code,
        KeyCode::Up
            | KeyCode::Down
            | KeyCode::Char('k')
            | KeyCode::Char('j')
            | KeyCode::PageUp
            | KeyCode::PageDown
            | KeyCode::Home
            | KeyCode::End
            | KeyCode::Char('g')
            | KeyCode::Char('G')
    )
}

pub fn scroll_back(scroll: usize, code: KeyCode) -> usize {
    match code {
        KeyCode::Up | KeyCode::Char('k') => scroll + 1,
        KeyCode::Down | KeyCode::Char('j') => scroll.saturating_sub(1),
        KeyCode::PageUp => scroll + 10,
        KeyCode::PageDown => scroll.saturating_sub(10),
        KeyCode::Home | KeyCode::Char('g') => usize::MAX / 2,
        KeyCode::End | KeyCode::Char('G') => 0,
        _ => scroll,
    }
}

pub fn tail_lines(text: &str, height: usize, back: usize) -> Vec<Line<'static>> {
    let lines: Vec<&str> = text.split('\n').collect();
    let end = lines.len().saturating_sub(back.min(lines.len().saturating_sub(height)));
    let start = end.saturating_sub(height);
    lines[start..end].iter().map(|line| Line::from(Span::styled(line.replace('\t', "    "), Style::new().fg(theme::FG)))).collect()
}
