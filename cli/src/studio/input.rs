use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};

use super::pages;
use super::state::{Action, App, Focus, HELP_URL, Load, Modal, NAV, Section, Submit, open_url};

fn byte_at(line: &str, col: usize) -> usize {
    line.char_indices().nth(col).map(|(index, _)| index).unwrap_or(line.len())
}

fn char_len(line: &str) -> usize {
    line.chars().count()
}

fn code_for(key: char) -> KeyCode {
    match key {
        '\n' => KeyCode::Enter,
        '\x1b' => KeyCode::Esc,
        other => KeyCode::Char(other),
    }
}

fn editor_insert(lines: &mut Vec<String>, row: &mut usize, col: &mut usize, text: &str) {
    for (index, part) in text.split('\n').enumerate() {
        if index > 0 {
            let at = byte_at(&lines[*row], *col);
            let rest = lines[*row].split_off(at);
            lines.insert(*row + 1, rest);
            *row += 1;
            *col = 0;
        }
        let clean: String = part.chars().filter(|c| *c != '\r').map(|c| if c == '\t' { ' ' } else { c }).collect();
        let at = byte_at(&lines[*row], *col);
        lines[*row].insert_str(at, &clean);
        *col += char_len(&clean);
    }
}

impl App {
    pub fn on_key(&mut self, key: KeyEvent) {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && key.code == KeyCode::Char('c') {
            self.quit = true;
            return;
        }
        if ctrl && key.code == KeyCode::Char('l') {
            self.repaint = true;
            return;
        }
        if self.modal.is_some() {
            self.modal_key(key);
            return;
        }
        if ctrl && key.code == KeyCode::Char('p') {
            self.open_project_switcher();
            return;
        }
        if (ctrl && key.code == KeyCode::Char('r')) || key.code == KeyCode::F(5) {
            self.repaint = true;
            self.refresh();
            return;
        }
        match key.code {
            KeyCode::Char('q') => {
                self.quit = true;
                return;
            }
            KeyCode::Char('?') => {
                self.modal = Some(Modal::Help);
                return;
            }
            KeyCode::Tab | KeyCode::BackTab => {
                if self.focus == Focus::Sidebar {
                    self.focus = Focus::Main;
                } else {
                    self.focus = Focus::Sidebar;
                }
                return;
            }
            _ => {}
        }
        if self.focus == Focus::Sidebar {
            self.sidebar_key(key.code);
            return;
        }
        if self.needs_project() {
            if key.code == KeyCode::Char('n') {
                self.input("New project", &[("Project name", "")], Submit::NewProject);
            }
            if key.code == KeyCode::Esc || key.code == KeyCode::Left {
                self.focus = Focus::Sidebar;
            }
            return;
        }
        pages::key(self, key);
    }

    pub fn needs_project(&self) -> bool {
        self.project.is_null() && !matches!(self.section, Section::Subscription)
    }

    fn sidebar_key(&mut self, code: KeyCode) {
        match code {
            KeyCode::Up | KeyCode::Char('k') => self.nav_index = self.nav_index.saturating_sub(1),
            KeyCode::Down | KeyCode::Char('j') => self.nav_index = (self.nav_index + 1).min(NAV.len() - 1),
            KeyCode::Enter | KeyCode::Right | KeyCode::Char('l') => self.activate_nav(self.nav_index),
            _ => {}
        }
    }

    fn activate_nav(&mut self, index: usize) {
        match NAV[index].1 {
            Some(section) => {
                self.enter_section(section);
                self.focus = Focus::Main;
            }
            None => open_url(HELP_URL),
        }
    }

    fn refresh(&mut self) {
        self.fetch(Load::Projects);
        match self.section {
            Section::Apps => {
                if self.app_id.is_some() {
                    self.fetch(Load::AppDetail);
                    self.fetch(Load::Deployment);
                    self.fetch(Load::Logs);
                } else {
                    self.fetch(Load::Apps);
                }
            }
            Section::Storage => self.fetch(Load::Buckets),
            Section::Databases => {
                self.fetch(Load::Database);
                self.fetch(Load::Rows);
            }
            Section::Members | Section::Settings => self.fetch(Load::Members),
            Section::Subscription => self.fetch(Load::Billing),
        }
    }

    pub fn on_mouse(&mut self, mouse: MouseEvent) {
        self.mouse = Some((mouse.column, mouse.row));
        match mouse.kind {
            MouseEventKind::Down(MouseButton::Left) => {
                let found = self.hits.iter().rev().find(|(rect, _)| {
                    mouse.column >= rect.x
                        && mouse.column < rect.x + rect.width
                        && mouse.row >= rect.y
                        && mouse.row < rect.y + rect.height
                });
                if let Some((_, action)) = found {
                    let action = action.clone();
                    self.act(action);
                }
            }
            MouseEventKind::ScrollDown => self.on_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE)),
            MouseEventKind::ScrollUp => self.on_key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE)),
            _ => {}
        }
    }

    fn act(&mut self, action: Action) {
        let modal_action = matches!(action, Action::Field(_) | Action::Pick(_) | Action::Ok | Action::Cancel);
        if self.modal.is_some() && !modal_action {
            if let Action::Key(key) = action {
                self.modal_key(KeyEvent::new(code_for(key), KeyModifiers::NONE));
            }
            return;
        }
        match action {
            Action::Nav(index) => {
                self.nav_index = index;
                self.activate_nav(index);
            }
            Action::Project => self.open_project_switcher(),
            Action::Logout => {
                self.confirm("Log out", "Log out of Reverhost on this computer?", None, Submit::Logout)
            }
            Action::Key(key) => {
                self.focus = Focus::Main;
                self.on_key(KeyEvent::new(code_for(key), KeyModifiers::NONE));
            }
            Action::Tab(index) => {
                self.focus = Focus::Main;
                pages::tab(self, index);
            }
            Action::Row(list, index) => {
                self.focus = Focus::Main;
                pages::row(self, list, index);
            }
            Action::Field(index) => {
                match &mut self.modal {
                    Some(Modal::Input { focus, .. }) => *focus = index,
                    Some(Modal::Secrets { index: current, .. }) => *current = index,
                    _ => {}
                }
            }
            Action::Pick(index) => {
                if let Some(Modal::Select { index: current, .. }) = &mut self.modal {
                    *current = index;
                }
                self.modal_submit();
            }
            Action::Ok => self.modal_submit(),
            Action::Cancel => self.modal = None,
        }
    }

    pub fn on_paste(&mut self, text: &str) {
        match &mut self.modal {
            Some(Modal::Input { fields, focus, .. }) => {
                let clean: String = text.chars().filter(|c| *c != '\n' && *c != '\r').collect();
                if let Some(field) = fields.get_mut(*focus) {
                    field.value.push_str(&clean);
                }
            }
            Some(Modal::Editor { lines, row, col, .. }) => editor_insert(lines, row, col, text),
            Some(Modal::Confirm { expect: Some(_), typed, .. }) => typed.push_str(text.trim()),
            _ => {}
        }
    }

    fn modal_submit(&mut self) {
        let Some(modal) = self.modal.take() else {
            return;
        };
        match modal {
            Modal::Input { fields, submit, .. } => {
                let values = fields.into_iter().map(|field| field.value).collect();
                self.submit(submit, values);
            }
            Modal::Editor { lines, submit, .. } => self.submit(submit, vec![lines.join("\n")]),
            Modal::Confirm { title, text, expect, typed, submit } => {
                if let Some(expected) = &expect
                    && typed.trim() != expected
                {
                    self.modal = Some(Modal::Confirm { title, text, expect, typed, submit });
                    return;
                }
                self.submit(submit, Vec::new());
            }
            Modal::Select { options, index, submit, .. } => {
                if let Some((_, value)) = options.get(index) {
                    let value = value.clone();
                    self.submit(submit, vec![value]);
                }
            }
            Modal::Secrets { .. } | Modal::Help => {}
        }
    }

    fn modal_key(&mut self, key: KeyEvent) {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        if key.code == KeyCode::Esc {
            self.modal = None;
            return;
        }
        let mut submit = false;
        let mut chosen = false;
        let mut close = false;
        let mut copy = None;
        let mut rotate = None;
        match &mut self.modal {
            Some(Modal::Help) => close = true,
            Some(Modal::Secrets { items, index, reveal, rotate: kind, .. }) => match key.code {
                KeyCode::Up | KeyCode::Char('k') | KeyCode::BackTab => *index = index.saturating_sub(1),
                KeyCode::Down | KeyCode::Char('j') | KeyCode::Tab => {
                    *index = (*index + 1).min(items.len().saturating_sub(1))
                }
                KeyCode::Char('v') => *reveal = !*reveal,
                KeyCode::Char('c') | KeyCode::Enter => {
                    if let Some(item) = items.get(*index) {
                        copy = Some((item.value.clone(), item.label.clone()));
                    }
                }
                KeyCode::Char('r') => rotate = Some(*kind),
                _ => {}
            },
            Some(Modal::Select { options, index, action, .. }) => match key.code {
                KeyCode::Char(c) if action.as_ref().is_some_and(|action| action.key == c) => chosen = true,
                KeyCode::Up | KeyCode::Char('k') => *index = index.saturating_sub(1),
                KeyCode::Down | KeyCode::Char('j') => *index = (*index + 1).min(options.len().saturating_sub(1)),
                KeyCode::Enter => submit = true,
                _ => {}
            },
            Some(Modal::Confirm { expect, typed, .. }) => match key.code {
                KeyCode::Enter => submit = true,
                KeyCode::Char('y') if expect.is_none() => submit = true,
                KeyCode::Char('n') if expect.is_none() => close = true,
                KeyCode::Backspace => {
                    typed.pop();
                }
                KeyCode::Char(c) if expect.is_some() && !ctrl => typed.push(c),
                _ => {}
            },
            Some(Modal::Input { fields, focus, .. }) => match key.code {
                KeyCode::Enter => submit = true,
                KeyCode::Tab | KeyCode::Down => *focus = (*focus + 1) % fields.len().max(1),
                KeyCode::BackTab | KeyCode::Up => *focus = (*focus + fields.len().max(1) - 1) % fields.len().max(1),
                KeyCode::Backspace => {
                    if let Some(field) = fields.get_mut(*focus) {
                        field.value.pop();
                    }
                }
                KeyCode::Char(c) if !ctrl => {
                    if let Some(field) = fields.get_mut(*focus) {
                        field.value.push(c);
                    }
                }
                _ => {}
            },
            Some(Modal::Editor { lines, row, col, .. }) => {
                if ctrl && key.code == KeyCode::Char('s') {
                    submit = true;
                } else {
                    match key.code {
                        KeyCode::Up => {
                            *row = row.saturating_sub(1);
                            *col = (*col).min(char_len(&lines[*row]));
                        }
                        KeyCode::Down => {
                            *row = (*row + 1).min(lines.len() - 1);
                            *col = (*col).min(char_len(&lines[*row]));
                        }
                        KeyCode::PageUp => {
                            *row = row.saturating_sub(10);
                            *col = (*col).min(char_len(&lines[*row]));
                        }
                        KeyCode::PageDown => {
                            *row = (*row + 10).min(lines.len() - 1);
                            *col = (*col).min(char_len(&lines[*row]));
                        }
                        KeyCode::Left => {
                            if *col > 0 {
                                *col -= 1;
                            } else if *row > 0 {
                                *row -= 1;
                                *col = char_len(&lines[*row]);
                            }
                        }
                        KeyCode::Right => {
                            if *col < char_len(&lines[*row]) {
                                *col += 1;
                            } else if *row + 1 < lines.len() {
                                *row += 1;
                                *col = 0;
                            }
                        }
                        KeyCode::Home => *col = 0,
                        KeyCode::End => *col = char_len(&lines[*row]),
                        KeyCode::Enter => editor_insert(lines, row, col, "\n"),
                        KeyCode::Tab => editor_insert(lines, row, col, "    "),
                        KeyCode::Backspace => {
                            if *col > 0 {
                                let at = byte_at(&lines[*row], *col - 1);
                                lines[*row].remove(at);
                                *col -= 1;
                            } else if *row > 0 {
                                let current = lines.remove(*row);
                                *row -= 1;
                                *col = char_len(&lines[*row]);
                                lines[*row].push_str(&current);
                            }
                        }
                        KeyCode::Delete => {
                            if *col < char_len(&lines[*row]) {
                                let at = byte_at(&lines[*row], *col);
                                lines[*row].remove(at);
                            } else if *row + 1 < lines.len() {
                                let next = lines.remove(*row + 1);
                                lines[*row].push_str(&next);
                            }
                        }
                        KeyCode::Char(c) if !ctrl => editor_insert(lines, row, col, &c.to_string()),
                        _ => {}
                    }
                }
            }
            None => {}
        }
        if close {
            self.modal = None;
        }
        if submit {
            self.modal_submit();
        }
        if chosen
            && let Some(Modal::Select { submit, action: Some(action), .. }) = self.modal.take()
        {
            self.submit(submit, vec![action.value]);
        }
        if let Some((value, label)) = copy {
            self.copy(&value, &label);
        }
        if let Some(kind) = rotate {
            self.confirm_rotate(kind);
        }
    }
}
