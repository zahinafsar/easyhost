use std::time::{SystemTime, UNIX_EPOCH};

use ratatui::Frame;
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span, Text};
use ratatui::widgets::{Block, BorderType, Borders, Cell, Padding, Paragraph, Row, Table};

use super::state::{Action, Hits};
use super::theme;

pub const BUTTON_HEIGHT: u16 = 3;

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Primary,
    Secondary,
    Danger,
}

pub struct Btn {
    pub key: char,
    pub label: String,
    pub kind: Kind,
    pub enabled: bool,
}

impl Btn {
    pub fn new(key: char, label: &str, kind: Kind) -> Btn {
        Btn { key, label: label.to_string(), kind, enabled: true }
    }

    pub fn enabled(mut self, enabled: bool) -> Btn {
        self.enabled = enabled;
        self
    }

    pub fn width(&self) -> u16 {
        (self.label.chars().count() + key_label(self.key).chars().count() + 6) as u16
    }
}

fn key_label(key: char) -> String {
    match key {
        '\n' => "enter".to_string(),
        '\x1b' => "esc".to_string(),
        '\x13' => "ctrl+s".to_string(),
        other => other.to_string(),
    }
}

fn mix(a: u8, b: u8, amount: f32) -> u8 {
    (b as f32 + (a as f32 - b as f32) * amount).round() as u8
}

pub fn blend(color: Color, base: Color, amount: f32) -> Color {
    match (color, base) {
        (Color::Rgb(r, g, b), Color::Rgb(br, bg, bb)) => {
            Color::Rgb(mix(r, br, amount), mix(g, bg, amount), mix(b, bb, amount))
        }
        _ => color,
    }
}

fn button_colors(button: &Btn) -> (Color, Color) {
    if !button.enabled {
        return (theme::MUTED, theme::SURFACE_2);
    }
    match button.kind {
        Kind::Primary => (theme::BG, theme::FG),
        Kind::Secondary => (theme::FG, theme::BUTTON),
        Kind::Danger => (theme::FG, theme::DANGER_FILL),
    }
}

pub fn half_row(width: u16, fill: Color, on: Color, top: bool) -> Line<'static> {
    let mut style = Style::new().fg(on).bg(fill);
    if top {
        style = Style::new().fg(fill).bg(on);
    }
    Line::from(Span::styled("▄".repeat(width as usize), style))
}

pub fn button(frame: &mut Frame, rect: Rect, button: &Btn, on: Color) {
    let (fg, fill) = button_colors(button);
    let style = Style::new().fg(fg).bg(fill);
    let hint = Style::new().fg(blend(fg, fill, 0.5)).bg(fill);
    let mut label = style.add_modifier(Modifier::BOLD);
    if !button.enabled {
        label = style;
    }
    let mut middle = vec![
        Span::styled("  ", style),
        Span::styled(button.label.clone(), label),
        Span::styled("  ", style),
        Span::styled(key_label(button.key), hint),
        Span::styled("  ", style),
    ];
    let used: usize = middle.iter().map(|span| span.width()).sum();
    if (rect.width as usize) > used {
        let extra = rect.width as usize - used;
        middle.insert(0, Span::styled(" ".repeat(extra / 2), style));
        middle.push(Span::styled(" ".repeat(extra - extra / 2), style));
    }
    let lines = vec![half_row(rect.width, fill, on, true), Line::from(middle), half_row(rect.width, fill, on, false)];
    frame.render_widget(Paragraph::new(lines), rect);
}

pub fn buttons_width(list: &[Btn]) -> u16 {
    list.iter().map(|button| button.width() + 1).sum::<u16>().saturating_sub(1)
}

pub fn buttons(frame: &mut Frame, area: Rect, hits: &mut Hits, list: &[Btn], right: bool, on: Color) {
    let mut x = area.x;
    if right {
        x = area.x + area.width.saturating_sub(buttons_width(list));
    }
    for item in list {
        let width = item.width().min((area.x + area.width).saturating_sub(x));
        if width < 4 {
            break;
        }
        let rect = Rect { x, y: area.y, width, height: BUTTON_HEIGHT };
        button(frame, rect, item, on);
        if item.enabled {
            hits.push((rect, Action::Key(item.key)));
        }
        x += width + 1;
    }
}

pub fn card_block(border: Color) -> Block<'static> {
    Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(border).bg(theme::BG))
        .style(theme::base())
        .padding(Padding::new(2, 2, 1, 1))
}

pub fn card(frame: &mut Frame, area: Rect, hits: &mut Hits, title: Line<'static>, actions: &[Btn]) -> Rect {
    card_tone(frame, area, hits, title, actions, theme::BORDER)
}

pub fn card_tone(
    frame: &mut Frame,
    area: Rect,
    hits: &mut Hits,
    title: Line<'static>,
    actions: &[Btn],
    border: Color,
) -> Rect {
    let block = card_block(border);
    let inner = block.inner(area);
    frame.render_widget(block, area);
    if title.width() == 0 && actions.is_empty() {
        return inner;
    }
    let title = title.style(theme::bold());
    if actions.is_empty() {
        frame.render_widget(Paragraph::new(title), Rect { y: inner.y + 1, height: 1.min(inner.height), ..inner });
        divider(frame, area, inner.y + BUTTON_HEIGHT, border);
        return shrink_top(inner, BUTTON_HEIGHT + 2);
    }
    let width = buttons_width(actions);
    frame.render_widget(
        Paragraph::new(title),
        Rect { x: inner.x, y: inner.y + 1, width: inner.width.saturating_sub(width + 2), height: 1.min(inner.height) },
    );
    buttons(frame, Rect { height: BUTTON_HEIGHT, ..inner }, hits, actions, true, theme::BG);
    divider(frame, area, inner.y + BUTTON_HEIGHT, border);
    shrink_top(inner, BUTTON_HEIGHT + 2)
}

pub fn divider(frame: &mut Frame, area: Rect, y: u16, color: Color) {
    if area.width < 2 || y + 1 >= area.y + area.height {
        return;
    }
    let style = Style::new().fg(color).bg(theme::BG);
    let right = area.x + area.width - 1;
    let buffer = frame.buffer_mut();
    for x in area.x..=right {
        let mut symbol = "─";
        if x == area.x {
            symbol = "├";
        } else if x == right {
            symbol = "┤";
        }
        if let Some(cell) = buffer.cell_mut((x, y)) {
            cell.set_symbol(symbol).set_style(style);
        }
    }
}

pub fn shrink_top(area: Rect, rows: u16) -> Rect {
    let rows = rows.min(area.height);
    Rect { y: area.y + rows, height: area.height - rows, ..area }
}

pub fn badge(text: &str, color: Color) -> Span<'static> {
    Span::styled(format!(" {text} "), Style::new().fg(color).bg(blend(color, theme::BG, 0.18)))
}

pub fn status_label(status: &str) -> String {
    let lower = status.to_lowercase().replace('_', " ");
    let mut chars = lower.chars();
    match chars.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
        None => String::new(),
    }
}

pub fn status_badge(status: &str) -> Span<'static> {
    badge(&format!("● {}", status_label(status)), theme::status_color(status))
}

pub fn tabs(frame: &mut Frame, area: Rect, hits: &mut Hits, labels: &[&str], active: usize, on: Color) {
    if area.height < 3 {
        return;
    }
    let label_row = area.y + 1;
    let line_row = area.y + 2;
    let line = Style::new().fg(theme::BORDER).bg(on);
    frame.render_widget(
        Paragraph::new(Span::styled("─".repeat(area.width as usize), line)),
        Rect { y: line_row, height: 1, ..area },
    );
    let end = area.x + area.width;
    let mut x = area.x;
    for (index, label) in labels.iter().enumerate() {
        let text = format!("  {label}  ");
        let tab_width = text.chars().count() as u16;
        if x + tab_width > end {
            break;
        }
        let mut style = Style::new().fg(theme::MUTED).bg(on);
        let mut mark = line;
        let mut glyph = "─";
        if index == active {
            style = Style::new().fg(theme::FG).bg(on).add_modifier(Modifier::BOLD);
            mark = Style::new().fg(theme::FG).bg(on);
            glyph = "━";
        }
        let rect = Rect { x, y: label_row, width: tab_width, height: 1 };
        frame.render_widget(Paragraph::new(Span::styled(text, style)), rect);
        frame.render_widget(
            Paragraph::new(Span::styled(glyph.repeat(tab_width as usize), mark)),
            Rect { y: line_row, ..rect },
        );
        hits.push((rect, Action::Tab(index)));
        x += tab_width + 1;
    }
}

pub fn offset_for(selected: usize, height: usize) -> usize {
    if height == 0 || selected < height {
        return 0;
    }
    selected + 1 - height
}

pub struct ListTable<'a> {
    pub header: Vec<&'a str>,
    pub widths: Vec<Constraint>,
    pub rows: Vec<Vec<Line<'static>>>,
    pub selected: Option<usize>,
    pub list: u8,
}

pub fn flush(area: Rect) -> Rect {
    Rect { x: area.x.saturating_sub(2), y: area.y.saturating_sub(1), width: area.width + 4, height: area.height + 2 }
}

pub fn table_header(frame: &mut Frame, area: Rect, header: Row<'static>, widths: Vec<Constraint>) {
    let inset = Rect { x: area.x + 2, width: area.width.saturating_sub(4), height: 1, ..area };
    frame.render_widget(Table::new(Vec::<Row>::new(), widths).header(header).column_spacing(3), inset);
    divider(frame, Rect { x: area.x.saturating_sub(1), width: area.width + 2, ..area }, area.y + 1, theme::BORDER);
}

pub fn list_table(frame: &mut Frame, area: Rect, hits: &mut Hits, table: ListTable) {
    let area = flush(area);
    if area.height < 3 {
        return;
    }
    let inset = Rect { x: area.x + 2, width: area.width.saturating_sub(4), ..area };
    let header = Row::new(table.header.iter().map(|title| Cell::from(Span::styled(title.to_string(), theme::muted()))));
    table_header(frame, area, header, table.widths.clone());
    let body = shrink_top(area, 2);
    let capacity = (body.height / 3) as usize;
    let offset = offset_for(table.selected.unwrap_or(0), capacity);
    let mut rows = Vec::new();
    for (index, cells) in table.rows.into_iter().enumerate().skip(offset).take(capacity) {
        let rect = Rect { y: body.y + ((index - offset) * 3) as u16, height: 3, ..body };
        if table.selected == Some(index) {
            frame.render_widget(Block::new().style(Style::new().bg(theme::SURFACE_3)), rect);
        }
        hits.push((rect, Action::Row(table.list, index)));
        let row = Row::new(cells.into_iter().map(|line| Cell::from(Text::from(vec![Line::default(), line])))).height(3);
        rows.push(row);
    }
    let height = (rows.len() * 3) as u16;
    frame.render_widget(
        Table::new(rows, table.widths).column_spacing(3),
        Rect { x: inset.x, y: body.y, width: inset.width, height },
    );
}

pub fn empty(frame: &mut Frame, area: Rect, hits: &mut Hits, title: &str, text: &str, action: Option<Btn>) {
    let [_, middle, _] =
        Layout::vertical([Constraint::Fill(1), Constraint::Length(8), Constraint::Fill(1)]).areas(area);
    let lines = vec![
        Line::from(Span::styled(title.to_string(), theme::bold())).centered(),
        Line::from(""),
        Line::from(Span::styled(text.to_string(), theme::muted())).centered(),
    ];
    frame.render_widget(Paragraph::new(lines), Rect { height: 3.min(middle.height), ..middle });
    if let Some(item) = action {
        let width = item.width().min(middle.width);
        let rect = Rect { x: middle.x + middle.width.saturating_sub(width) / 2, y: middle.y + 5, width, height: 3 };
        if rect.y + 3 <= area.y + area.height {
            let on = background_at(frame, rect);
            buttons(frame, rect, hits, &[item], false, on);
        }
    }
}

fn background_at(frame: &mut Frame, rect: Rect) -> Color {
    let cell = frame.buffer_mut().cell((rect.x, rect.y));
    match cell.map(|cell| cell.bg) {
        Some(Color::Reset) | None => theme::BG,
        Some(color) => color,
    }
}

pub fn facts(frame: &mut Frame, area: Rect, items: &[(&str, String)]) {
    let mut x = area.x;
    for (label, value) in items {
        let width = (label.chars().count().max(value.chars().count()) + 6) as u16;
        if x >= area.x + area.width {
            break;
        }
        let rect = Rect { x, y: area.y, width: width.min(area.x + area.width - x), height: 2.min(area.height) };
        frame.render_widget(
            Paragraph::new(vec![
                Line::from(Span::styled(label.to_string(), theme::muted())),
                Line::from(Span::styled(value.clone(), theme::bold())),
            ]),
            rect,
        );
        x += width;
    }
}

pub fn backdrop(frame: &mut Frame, rect: Rect) -> Vec<(u16, u16, Color)> {
    let buffer = frame.buffer_mut();
    let mut cells = Vec::new();
    if rect.width == 0 || rect.height == 0 {
        return cells;
    }
    let right = rect.x + rect.width - 1;
    let bottom = rect.y + rect.height - 1;
    for y in rect.y..=bottom {
        for x in rect.x..=right {
            if x != rect.x && x != right && y != rect.y && y != bottom {
                continue;
            }
            let mut color = theme::BG;
            if let Some(cell) = buffer.cell((x, y))
                && cell.bg != Color::Reset
            {
                color = cell.bg;
            }
            cells.push((x, y, color));
        }
    }
    cells
}

pub fn restore_backdrop(frame: &mut Frame, cells: Vec<(u16, u16, Color)>) {
    let buffer = frame.buffer_mut();
    for (x, y, color) in cells {
        if let Some(cell) = buffer.cell_mut((x, y)) {
            cell.set_bg(color);
        }
    }
}

pub const FACT_GRID_HEIGHT: u16 = 6;

pub fn fact_grid(frame: &mut Frame, area: Rect, items: &[(&str, String)]) {
    if items.is_empty() {
        return;
    }
    let rect = Rect { height: FACT_GRID_HEIGHT.min(area.height), ..area };
    let block = Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(theme::BORDER).bg(theme::BG))
        .style(theme::base());
    let inner = block.inner(rect);
    frame.render_widget(block, rect);
    let columns = Layout::horizontal(vec![Constraint::Fill(1); items.len()]).split(inner);
    let line = Style::new().fg(theme::BORDER);
    for (index, (column, (label, value))) in columns.iter().zip(items.iter()).enumerate() {
        let mut left = 2;
        if index > 0 {
            left = 3;
            let buffer = frame.buffer_mut();
            if let Some(cell) = buffer.cell_mut((column.x, rect.y)) {
                cell.set_symbol("┬").set_style(line);
            }
            if let Some(cell) = buffer.cell_mut((column.x, rect.y + rect.height.saturating_sub(1))) {
                cell.set_symbol("┴").set_style(line);
            }
            for y in inner.y..inner.y + inner.height {
                if let Some(cell) = buffer.cell_mut((column.x, y)) {
                    cell.set_symbol("│").set_style(line);
                }
            }
        }
        let text = Rect {
            x: column.x + left,
            y: inner.y + 1,
            width: column.width.saturating_sub(left + 1),
            height: 2.min(inner.height.saturating_sub(1)),
        };
        frame.render_widget(
            Paragraph::new(vec![
                Line::from(Span::styled(label.to_string(), theme::muted())),
                Line::from(Span::styled(value.clone(), theme::bold())),
            ]),
            text,
        );
    }
}

pub fn input_box(frame: &mut Frame, rect: Rect, value: &str, focused: bool, on: Color) {
    let mut border = theme::BORDER_STRONG;
    if focused {
        border = theme::SUCCESS;
    }
    let block = Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(border).bg(on))
        .style(Style::new().fg(theme::FG).bg(on))
        .padding(Padding::horizontal(1));
    let inner = block.inner(rect);
    frame.render_widget(block, rect);
    let room = (inner.width as usize).saturating_sub(1);
    let count = value.chars().count();
    let mut text: String = value.to_string();
    if count > room {
        text = value.chars().skip(count - room).collect();
    }
    let mut spans = vec![Span::raw(text)];
    if focused {
        spans.push(Span::styled("▏", Style::new().fg(theme::SUCCESS)));
    }
    frame.render_widget(Paragraph::new(Line::from(spans)), inner);
}

pub fn value_box(frame: &mut Frame, rect: Rect, value: &str, selected: bool, on: Color) {
    let mut border = theme::BORDER_STRONG;
    if selected {
        border = theme::SUCCESS;
    }
    let block = Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(border).bg(on))
        .style(Style::new().fg(theme::FG).bg(on))
        .padding(Padding::horizontal(1));
    let inner = block.inner(rect);
    frame.render_widget(block, rect);
    let room = inner.width as usize;
    let mut text: String = value.to_string();
    if value.chars().count() > room && room > 1 {
        text = value.chars().take(room - 1).collect();
        text.push('…');
    }
    frame.render_widget(Paragraph::new(Span::styled(text, Style::new().fg(theme::FG))), inner);
}

pub fn mask(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    "•".repeat(value.chars().count().min(32))
}

pub fn mask_url(value: &str) -> String {
    let Some(scheme_end) = value.find("://") else {
        return mask(value);
    };
    let rest = &value[scheme_end + 3..];
    let (Some(colon), Some(at)) = (rest.find(':'), rest.find('@')) else {
        return value.to_string();
    };
    if colon > at {
        return value.to_string();
    }
    format!("{}{}:{}{}", &value[..scheme_end + 3], &rest[..colon], "•".repeat(12), &rest[at..])
}

pub fn host_of(url: &str) -> String {
    url.trim_start_matches("https://").trim_start_matches("http://").trim_end_matches('/').to_string()
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let mut year = year;
    if month <= 2 {
        year -= 1;
    }
    let mut shifted = year;
    if year < 0 {
        shifted = year - 399;
    }
    let era = shifted / 400;
    let yoe = year - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn parse_iso(value: &str) -> Option<i64> {
    let number = |range: std::ops::Range<usize>| value.get(range).and_then(|part| part.parse::<i64>().ok());
    let days = days_from_civil(number(0..4)?, number(5..7)?, number(8..10)?);
    Some(days * 86400 + number(11..13)? * 3600 + number(14..16)? * 60 + number(17..19)?)
}

pub fn ago(value: &str) -> String {
    let Some(then) = parse_iso(value) else {
        return String::new();
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|duration| duration.as_secs() as i64).unwrap_or(then);
    let seconds = (now - then).max(0);
    if seconds < 60 {
        return "just now".to_string();
    }
    if seconds < 3600 {
        return format!("{}m ago", seconds / 60);
    }
    if seconds < 86400 {
        return format!("{}h ago", seconds / 3600);
    }
    if seconds < 86400 * 30 {
        return format!("{}d ago", seconds / 86400);
    }
    value.get(0..10).unwrap_or(value).to_string()
}

pub fn date(value: &str) -> String {
    value.get(0..10).unwrap_or(value).to_string()
}

fn is_box_char(symbol: &str) -> bool {
    symbol.chars().next().is_some_and(|c| ('\u{2500}'..='\u{257F}').contains(&c))
}

fn is_blank(symbol: &str) -> bool {
    symbol.trim().is_empty()
}

pub fn hover(frame: &mut Frame, hits: &Hits, mouse: Option<(u16, u16)>) {
    let Some((column, row)) = mouse else {
        return;
    };
    let found = hits.iter().rev().find(|(rect, _)| {
        column >= rect.x && column < rect.x + rect.width && row >= rect.y && row < rect.y + rect.height
    });
    let Some((rect, action)) = found else {
        return;
    };
    let rect = rect.intersection(frame.area());
    if rect.is_empty() || rect.height > 3 {
        return;
    }
    let buffer = frame.buffer_mut();
    let Some(corner) = buffer.cell((rect.x, rect.y)) else {
        return;
    };
    if is_box_char(corner.symbol()) {
        for y in rect.y..rect.y + rect.height {
            for x in rect.x..rect.x + rect.width {
                if let Some(cell) = buffer.cell_mut((x, y))
                    && is_box_char(cell.symbol())
                    && (cell.fg == theme::BORDER || cell.fg == theme::BORDER_STRONG)
                {
                    cell.fg = theme::MUTED;
                }
            }
        }
        return;
    }
    let middle = rect.y + rect.height / 2;
    let fill = buffer.cell((rect.x + rect.width / 2, middle)).map(|cell| cell.bg).unwrap_or(theme::BG);
    if fill != theme::BG && fill != Color::Reset {
        let lighter = blend(theme::FG, fill, 0.1);
        for y in rect.y..rect.y + rect.height {
            for x in rect.x..rect.x + rect.width {
                if let Some(cell) = buffer.cell_mut((x, y)) {
                    if cell.bg == fill {
                        cell.bg = lighter;
                    }
                    if cell.fg == fill {
                        cell.fg = lighter;
                    }
                }
            }
        }
        return;
    }
    let pill = rect.height == 3 && !matches!(action, Action::Row(..));
    for y in rect.y..rect.y + rect.height {
        for x in rect.x..rect.x + rect.width {
            let Some(cell) = buffer.cell_mut((x, y)) else {
                continue;
            };
            let edge = y == rect.y || y == rect.y + rect.height - 1;
            if pill && edge {
                if cell.symbol() == "▄" {
                    if y == rect.y && (cell.fg == theme::BG || cell.fg == Color::Reset) {
                        cell.fg = theme::SURFACE_2;
                    } else if y != rect.y && (cell.bg == theme::BG || cell.bg == Color::Reset) {
                        cell.bg = theme::SURFACE_2;
                    }
                } else if is_blank(cell.symbol()) && (cell.bg == theme::BG || cell.bg == Color::Reset) {
                    cell.set_symbol("▄");
                    if y == rect.y {
                        cell.fg = theme::SURFACE_2;
                        cell.bg = theme::BG;
                    } else {
                        cell.fg = theme::BG;
                        cell.bg = theme::SURFACE_2;
                    }
                }
            } else if cell.bg == theme::BG || cell.bg == Color::Reset {
                cell.bg = theme::SURFACE_2;
            }
        }
    }
}
