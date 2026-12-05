use ratatui::Frame;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::layout::{Constraint, Layout, Rect};
use ratatui::style::Style;
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Borders, Cell, Padding, Paragraph, Row, Table};
use serde_json::{Map, Value};

use super::{is_move, pending, step};
use crate::api::{list, num, s};
use crate::studio::state::{Action, App, DbTab, Focus, Hits, Load, Rotate, Submit};
use crate::studio::theme;
use crate::studio::view::header;
use crate::studio::widgets::{self, Btn, Kind, ListTable, badge, offset_for};

const MAX_COLUMN: usize = 28;

fn tables(app: &App) -> Vec<Value> {
    app.get(Load::Database).map(|data| list(data, "tables")).unwrap_or_default()
}

fn cell_text(value: &Value) -> String {
    match value {
        Value::Null => "NULL".to_string(),
        Value::String(text) => text.replace('\n', " "),
        other => other.to_string(),
    }
}

fn clip(text: &str, width: usize) -> String {
    if text.chars().count() <= width {
        return text.to_string();
    }
    let mut clipped: String = text.chars().take(width.saturating_sub(1)).collect();
    clipped.push('…');
    clipped
}

fn column_names(data: &Value) -> Vec<String> {
    list(data, "columns")
        .iter()
        .map(|column| match column {
            Value::String(name) => name.clone(),
            other => s(other, "name"),
        })
        .collect()
}

fn grid(
    frame: &mut Frame,
    area: Rect,
    hits: &mut Hits,
    columns: &[String],
    rows: &[Value],
    selected: Option<(usize, usize)>,
    list_id: u8,
) {
    if columns.is_empty() || area.height < 3 {
        return;
    }
    let widths: Vec<usize> = columns
        .iter()
        .map(|column| {
            let longest = rows.iter().map(|row| cell_text(&row[column]).chars().count()).max().unwrap_or(0);
            longest.max(column.chars().count()).clamp(4, MAX_COLUMN)
        })
        .collect();
    let focus_col = selected.map(|(_, col)| col).unwrap_or(0).min(columns.len() - 1);
    let mut start = 0;
    loop {
        let used: usize = widths[start..=focus_col].iter().map(|width| width + 3).sum();
        if used <= area.width as usize || start == focus_col {
            break;
        }
        start += 1;
    }
    let mut visible = Vec::new();
    let mut used = 0;
    for index in start..columns.len() {
        if used + widths[index] + 3 > area.width as usize && !visible.is_empty() {
            break;
        }
        used += widths[index] + 3;
        visible.push(index);
    }
    let constraints: Vec<Constraint> = visible.iter().map(|index| Constraint::Length(widths[*index] as u16)).collect();
    let header = Row::new(
        visible.iter().map(|index| Cell::from(Span::styled(clip(&columns[*index], widths[*index]), theme::muted()))),
    );
    frame.render_widget(
        Table::new(Vec::<Row>::new(), constraints.clone()).header(header).column_spacing(3),
        Rect { x: area.x + 1, width: area.width.saturating_sub(1), height: 1, ..area },
    );
    frame.render_widget(
        Paragraph::new(Span::styled("─".repeat(area.width as usize), Style::new().fg(theme::BORDER))),
        Rect { y: area.y + 1, height: 1, ..area },
    );
    let body = widgets::shrink_top(area, 2);
    let height = body.height as usize;
    let selected_row = selected.map(|(row, _)| row);
    let offset = offset_for(selected_row.unwrap_or(0), height);
    let mut lines = Vec::new();
    for (position, row) in rows.iter().enumerate().skip(offset).take(height) {
        let cells = visible.iter().map(|index| {
            let value = &row[&columns[*index]];
            let mut style = Style::new().fg(theme::FG);
            if value.is_null() {
                style = theme::muted();
            }
            if selected == Some((position, *index)) {
                style = Style::new().fg(theme::BG).bg(theme::SUCCESS);
            }
            Cell::from(Span::styled(clip(&cell_text(value), widths[*index]), style))
        });
        let mut line = Row::new(cells);
        if selected_row == Some(position) {
            line = line.style(Style::new().bg(theme::SURFACE_3));
        }
        lines.push(line);
        hits.push((Rect { y: body.y + (position - offset) as u16, height: 1, ..body }, Action::Row(list_id, position)));
    }
    frame.render_widget(
        Table::new(lines, constraints).column_spacing(3),
        Rect { x: body.x + 1, width: body.width.saturating_sub(1), ..body },
    );
}

pub fn draw(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let databases = app.get(Load::Databases).map(|data| list(data, "databases")).unwrap_or_default();
    let detail = app.get(Load::Database);
    let database = detail.map(|data| data["database"].clone()).unwrap_or(Value::Null);
    let blocked = database["blocked"].as_bool().unwrap_or(false);
    let mut buttons = Vec::new();
    if !databases.is_empty() {
        buttons.push(Btn::new('c', "Connect", Kind::Secondary));
        buttons.push(Btn::new('D', "Delete", Kind::Danger));
    }
    let mut title = vec![Span::raw("Databases")];
    if !s(&database, "name").is_empty() {
        title = vec![Span::raw(s(&database, "name"))];
    }
    if blocked {
        title.push(Span::raw("   "));
        title.push(badge("Blocked", theme::DANGER));
    }
    let body = header(frame, app, area, hits, &["Databases".to_string()], Line::from(title), buttons);
    if pending(frame, app, body, Load::Databases) {
        return;
    }
    if databases.is_empty() {
        widgets::empty(
            frame,
            body,
            hits,
            "No database yet",
            "Create a Postgres database for this project.",
            Some(Btn::new('c', "Create database", Kind::Primary)),
        );
        return;
    }
    if pending(frame, app, body, Load::Database) {
        return;
    }
    let Some(detail) = detail else {
        return;
    };
    let [facts, _, tabs_row, _, content] = Layout::vertical([
        Constraint::Length(widgets::FACT_GRID_HEIGHT),
        Constraint::Length(1),
        Constraint::Length(3),
        Constraint::Length(1),
        Constraint::Min(6),
    ])
    .areas(body);
    let mut status = "Active";
    if blocked {
        status = "Blocked";
    }
    widgets::fact_grid(
        frame,
        facts,
        &[
            ("Engine", "PostgreSQL".to_string()),
            ("Size", App::usage_line(num(&database, "sizeBytes"), num(&database, "limitBytes"))),
            ("Tables", list(detail, "tables").len().to_string()),
            ("Status", status.to_string()),
        ],
    );
    let mut active = 0;
    if app.db_tab == DbTab::Sql {
        active = 1;
    }
    widgets::tabs(frame, tabs_row, hits, &["Table editor", "SQL console"], active, theme::BG);
    match app.db_tab {
        DbTab::Tables => tables_tab(frame, app, content, hits, blocked),
        DbTab::Sql => sql_tab(frame, app, content, hits),
    }
}

fn tables_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits, blocked: bool) {
    let names = tables(app);
    let [left, right] = Layout::horizontal([Constraint::Length(32), Constraint::Min(20)]).spacing(2).areas(area);
    let inner = widgets::card(frame, left, hits, Line::from("Tables"), &[]);
    if names.is_empty() {
        widgets::empty(frame, inner, hits, "No tables", "Create tables with your migrations or the SQL console.", None);
    } else {
        let rows = names.iter().map(|table| vec![Line::from(Span::styled(s(table, "name"), theme::bold()))]).collect();
        let mut selected = None;
        if app.db_pane == 0 {
            selected = Some(app.table_index);
        }
        widgets::list_table(
            frame,
            inner,
            hits,
            ListTable { header: vec!["Name"], widths: vec![Constraint::Fill(1)], rows, selected, list: 0 },
        );
    }
    let mut title = vec![Span::raw(app.table.clone().unwrap_or_else(|| "Rows".to_string()))];
    let data = app.get(Load::Rows);
    let mut pages = 1;
    if let Some(data) = data {
        let total = num(data, "total") as u64;
        let size = (num(data, "pageSize") as u64).max(1);
        pages = total.div_ceil(size).max(1);
        title.push(Span::styled(format!("   page {} of {pages}, {total} rows", app.page), theme::muted()));
    }
    let mut actions = vec![
        Btn::new('[', "Previous", Kind::Secondary).enabled(app.page > 1),
        Btn::new(']', "Next", Kind::Secondary).enabled(app.page < pages),
        Btn::new('e', "Edit cell", Kind::Secondary).enabled(data.is_some() && !blocked),
    ];
    if blocked && app.table.is_some() {
        actions.push(Btn::new('T', "Truncate", Kind::Danger));
        actions.push(Btn::new('X', "Drop", Kind::Danger));
    }
    let inner = widgets::card(frame, right, hits, Line::from(title), &actions);
    if app.table.is_none() {
        return;
    }
    if pending(frame, app, inner, Load::Rows) {
        return;
    }
    let Some(data) = data else {
        return;
    };
    let rows = list_rows(data);
    if rows.is_empty() {
        widgets::empty(frame, inner, hits, "This table is empty", "Insert rows from your app or the SQL console.", None);
        return;
    }
    let mut selected = None;
    if app.db_pane == 1 {
        selected = Some((app.row_index, app.col_index));
    }
    grid(frame, inner, hits, &column_names(data), &rows, selected, 1);
}

fn list_rows(data: &Value) -> Vec<Value> {
    list(data, "rows")
}

fn sql_tab(frame: &mut Frame, app: &App, area: Rect, hits: &mut Hits) {
    let [editor, result] = Layout::vertical([Constraint::Length(14), Constraint::Min(6)]).spacing(1).areas(area);
    let inner = widgets::card(
        frame,
        editor,
        hits,
        Line::from("Query"),
        &[
            Btn::new('e', "Edit query", Kind::Secondary),
            Btn::new('r', "Run", Kind::Primary).enabled(!app.sql.trim().is_empty()),
        ],
    );
    let box_style = Block::new()
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::new().fg(theme::BORDER_STRONG).bg(theme::BG))
        .style(Style::new().bg(theme::SURFACE_2))
        .padding(Padding::horizontal(1));
    let text_area = box_style.inner(inner);
    frame.render_widget(box_style, inner);
    let mut text: Vec<Line> = app.sql.split('\n').map(|line| Line::from(line.to_string())).collect();
    if app.sql.trim().is_empty() {
        text = vec![Line::from(Span::styled("select * from your_table limit 10;", theme::muted()))];
    }
    frame.render_widget(Paragraph::new(text), text_area);
    let mut summary = vec![Span::raw("Result")];
    if let Some(output) = &app.sql_result {
        let mut detail = format!("   {} {}", s(output, "command"), s(output, "rowCount"));
        if output["truncated"].as_bool().unwrap_or(false) {
            detail = format!("{detail}, output truncated");
        }
        summary.push(Span::styled(detail, theme::muted()));
    }
    let inner = widgets::card(frame, result, hits, Line::from(summary), &[]);
    let Some(output) = &app.sql_result else {
        widgets::empty(frame, inner, hits, "No result yet", "Write a query, then run it.", None);
        return;
    };
    let columns = column_names(output);
    let rows = list(output, "rows");
    grid(frame, inner, hits, &columns, &rows, None, 2);
}

fn select_table(app: &mut App, index: usize) {
    let Some(table) = tables(app).get(index).map(|table| s(table, "name")) else {
        return;
    };
    app.table_index = index;
    if app.table.as_deref() != Some(table.as_str()) {
        app.table = Some(table);
        app.page = 1;
        app.row_index = 0;
        app.col_index = 0;
        app.data.remove(&Load::Rows);
        app.loading.remove(&Load::Rows);
        app.fetch(Load::Rows);
    }
}

fn load_page(app: &mut App, page: u64) {
    app.page = page;
    app.row_index = 0;
    app.data.remove(&Load::Rows);
    app.loading.remove(&Load::Rows);
    app.fetch(Load::Rows);
}

pub fn tab(app: &mut App, index: usize) {
    if index == 1 {
        app.db_tab = DbTab::Sql;
    } else {
        app.db_tab = DbTab::Tables;
    }
}

pub fn row(app: &mut App, list_id: u8, index: usize) {
    if list_id == 0 {
        select_table(app, index);
        app.db_pane = 0;
        return;
    }
    if list_id == 1 {
        app.db_pane = 1;
        app.row_index = index;
    }
}

fn edit_cell(app: &mut App) {
    let Some(data) = app.get(Load::Rows).cloned() else {
        return;
    };
    let rows = list_rows(&data);
    let columns = column_names(&data);
    let (Some(row), Some(column)) = (rows.get(app.row_index), columns.get(app.col_index)) else {
        return;
    };
    let primary: Vec<String> =
        data["primaryKey"].as_array().map(|keys| keys.iter().filter_map(|key| key.as_str().map(String::from)).collect()).unwrap_or_default();
    if primary.is_empty() {
        app.notify("This table has no primary key, so its cells can't be edited here", true);
        return;
    }
    let mut key = Map::new();
    for name in &primary {
        key.insert(name.clone(), row[name].clone());
    }
    let current = cell_text(&row[column]);
    app.input(&format!("Edit {column}"), &[("Value", current.as_str())], Submit::EditCell(Value::Object(key), column.clone()));
}

pub fn key(app: &mut App, key: KeyEvent) {
    if app.db_id.is_none() {
        match key.code {
            KeyCode::Char('c') if app.get(Load::Databases).is_some() => {
                app.input("Create database", &[("Name", "")], Submit::CreateDatabase)
            }
            KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
            _ => {}
        }
        return;
    }
    let database = app.get(Load::Database).map(|data| data["database"].clone()).unwrap_or(Value::Null);
    let blocked = database["blocked"].as_bool().unwrap_or(false);
    match key.code {
        KeyCode::Char('1') => {
            tab(app, 0);
            return;
        }
        KeyCode::Char('2') => {
            tab(app, 1);
            return;
        }
        KeyCode::Char('D') => {
            let name = s(&database, "name");
            app.confirm(
                "Delete database",
                &format!("Deleting database {name} removes all of its data."),
                Some(name),
                Submit::DeleteDatabase,
            );
            return;
        }
        KeyCode::Char('c') => {
            app.secrets(
                "Connection",
                &[
                    ("Database URL", s(&database, "connectionString"), true),
                    ("Direct URL for migrations", s(&database, "directConnectionString"), true),
                    ("Shadow database URL", s(&database, "shadowConnectionString"), true),
                ],
                Rotate::Password,
            );
            return;
        }
        _ => {}
    }
    if app.db_tab == DbTab::Sql {
        match key.code {
            KeyCode::Char('e') | KeyCode::Enter => {
                let sql = app.sql.clone();
                app.editor("SQL", &sql, Submit::RunSql);
            }
            KeyCode::Char('r') => {
                let sql = app.sql.clone();
                app.submit(Submit::RunSql, vec![sql]);
            }
            KeyCode::Esc => app.focus = Focus::Sidebar,
            _ => {}
        }
        return;
    }
    let pages = app
        .get(Load::Rows)
        .map(|data| (num(data, "total") as u64).div_ceil((num(data, "pageSize") as u64).max(1)).max(1))
        .unwrap_or(1);
    match key.code {
        KeyCode::Char('[') if app.page > 1 => {
            load_page(app, app.page - 1);
            return;
        }
        KeyCode::Char(']') if app.page < pages => {
            load_page(app, app.page + 1);
            return;
        }
        KeyCode::Char('T') if blocked && app.table.is_some() => {
            let table = app.table.clone().unwrap_or_default();
            app.confirm(
                "Truncate table",
                &format!("Remove every row from {table}? The table itself stays."),
                Some(table),
                Submit::ClearTable("truncate".to_string()),
            );
            return;
        }
        KeyCode::Char('X') if blocked && app.table.is_some() => {
            let table = app.table.clone().unwrap_or_default();
            app.confirm(
                "Drop table",
                &format!("Drop {table} and all of its rows?"),
                Some(table),
                Submit::ClearTable("drop".to_string()),
            );
            return;
        }
        _ => {}
    }
    if app.db_pane == 0 {
        let count = tables(app).len();
        if is_move(key.code) {
            let index = step(app.table_index, count, key.code);
            select_table(app, index);
            return;
        }
        match key.code {
            KeyCode::Enter | KeyCode::Right | KeyCode::Char('l') if app.table.is_some() => {
                app.db_pane = 1;
            }
            KeyCode::Esc | KeyCode::Left => app.focus = Focus::Sidebar,
            _ => {}
        }
        return;
    }
    let data = app.get(Load::Rows).cloned().unwrap_or(Value::Null);
    let rows = list_rows(&data).len();
    let columns = column_names(&data).len();
    if is_move(key.code) {
        app.row_index = step(app.row_index, rows, key.code);
        return;
    }
    match key.code {
        KeyCode::Left | KeyCode::Char('h') => {
            if app.col_index == 0 {
                app.db_pane = 0;
            } else {
                app.col_index -= 1;
            }
        }
        KeyCode::Right | KeyCode::Char('l') => app.col_index = (app.col_index + 1).min(columns.saturating_sub(1)),
        KeyCode::Char('e') | KeyCode::Enter if !blocked => edit_cell(app),
        KeyCode::Esc => app.db_pane = 0,
        _ => {}
    }
}
