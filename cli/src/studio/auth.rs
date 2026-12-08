use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use ratatui::layout::{Alignment, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, BorderType, Borders, Paragraph};
use ratatui::crossterm::event::{
    self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};
use ratatui::{DefaultTerminal, Frame};
use reqwest::Method;
use serde_json::{Value, json};

use super::state::{Action, Hits, open_url};
use super::theme;
use super::view::spinner_frame;
use super::widgets::{self, BUTTON_HEIGHT, Btn, Kind};
use crate::api::{self, s};
use crate::config;
use crate::error::{CliError, Result};

const TERMS_URL: &str = "https://reverhost.com/terms";
const PRIVACY_URL: &str = "https://reverhost.com/privacy";
const CARD_WIDTH: u16 = 68;

#[derive(Clone, Copy, PartialEq)]
enum Screen {
    Login,
    Register,
    Verify,
    Forgot,
    Sent,
}

#[derive(Clone, Copy, PartialEq)]
enum FieldKey {
    Name,
    Email,
    Password,
    Code,
}

#[derive(Clone, Copy, PartialEq)]
enum Link {
    Forgot,
    SignUp,
    LogIn,
    Resend,
    LogOut,
    Terms,
    Privacy,
}

#[derive(Clone, Copy, PartialEq)]
enum Item {
    Field(FieldKey),
    Agree,
    Submit,
    Link(Link),
}

#[derive(Clone, Copy, PartialEq)]
enum Job {
    Login,
    Register,
    Verify,
    Resend,
    Forgot,
}

struct Seg {
    text: String,
    style: Style,
    item: Option<usize>,
}

enum Part {
    Title(String),
    Text(String, Style),
    Gap,
    Row { left: Vec<Seg>, right: Vec<Seg>, center: bool },
    Input(FieldKey, usize),
    Button(String, usize),
    Divider,
}

struct Auth {
    screen: Screen,
    focus: usize,
    name: String,
    email: String,
    password: String,
    code: String,
    agree: bool,
    busy: Option<Job>,
    error: String,
    notice: String,
    user: Value,
    api_url: String,
    frame: u64,
    mouse: Option<(u16, u16)>,
    hits: Hits,
    quit: bool,
    done: Option<Value>,
    tx: Sender<(Job, Result<Value>)>,
    rx: Receiver<(Job, Result<Value>)>,
}

fn is_verified(user: &Value) -> bool {
    user["verified"].as_bool().unwrap_or(false)
}

fn items(screen: Screen) -> Vec<Item> {
    match screen {
        Screen::Login => vec![
            Item::Field(FieldKey::Email),
            Item::Field(FieldKey::Password),
            Item::Submit,
            Item::Link(Link::Forgot),
            Item::Link(Link::SignUp),
        ],
        Screen::Register => vec![
            Item::Field(FieldKey::Name),
            Item::Field(FieldKey::Email),
            Item::Field(FieldKey::Password),
            Item::Agree,
            Item::Link(Link::Terms),
            Item::Link(Link::Privacy),
            Item::Submit,
            Item::Link(Link::LogIn),
        ],
        Screen::Verify => vec![
            Item::Field(FieldKey::Code),
            Item::Submit,
            Item::Link(Link::Resend),
            Item::Link(Link::LogOut),
        ],
        Screen::Forgot => vec![Item::Field(FieldKey::Email), Item::Submit, Item::Link(Link::LogIn)],
        Screen::Sent => vec![Item::Link(Link::LogIn)],
    }
}

fn part_height(part: &Part) -> u16 {
    match part {
        Part::Input(..) | Part::Button(..) => 3,
        _ => 1,
    }
}

impl Auth {
    fn new(user: Option<Value>) -> Result<Auth> {
        let (tx, rx) = mpsc::channel();
        let mut api_url = config::read_config()?.api_url;
        if api_url.ends_with('/') {
            api_url.pop();
        }
        let mut auth = Auth {
            screen: Screen::Login,
            focus: 0,
            name: String::new(),
            email: String::new(),
            password: String::new(),
            code: String::new(),
            agree: false,
            busy: None,
            error: String::new(),
            notice: String::new(),
            user: Value::Null,
            api_url,
            frame: 0,
            mouse: None,
            hits: Vec::new(),
            quit: false,
            done: None,
            tx,
            rx,
        };
        if let Some(user) = user {
            auth.user = user;
            auth.screen = Screen::Verify;
        }
        Ok(auth)
    }

    fn items(&self) -> Vec<Item> {
        items(self.screen)
    }

    fn index_of(&self, item: Item) -> usize {
        self.items().iter().position(|candidate| *candidate == item).unwrap_or(0)
    }

    fn focused(&self) -> Option<Item> {
        self.items().get(self.focus).copied()
    }

    fn go(&mut self, screen: Screen) {
        self.screen = screen;
        self.focus = 0;
        self.error.clear();
        self.notice.clear();
        self.password.clear();
        self.code.clear();
    }

    fn field_mut(&mut self, key: FieldKey) -> &mut String {
        match key {
            FieldKey::Name => &mut self.name,
            FieldKey::Email => &mut self.email,
            FieldKey::Password => &mut self.password,
            FieldKey::Code => &mut self.code,
        }
    }

    fn field(&self, key: FieldKey) -> String {
        match key {
            FieldKey::Name => self.name.clone(),
            FieldKey::Email => self.email.clone(),
            FieldKey::Password => "•".repeat(self.password.chars().count()),
            FieldKey::Code => self.code.clone(),
        }
    }

    fn type_text(&mut self, text: &str) {
        let Some(Item::Field(key)) = self.focused() else {
            return;
        };
        for c in text.chars() {
            if c == '\n' || c == '\r' {
                continue;
            }
            if key == FieldKey::Code && (!c.is_ascii_digit() || self.code.len() >= 6) {
                continue;
            }
            self.field_mut(key).push(c);
        }
    }

    fn spawn(&mut self, job: Job, method: Method, path: &str, body: Value) {
        self.busy = Some(job);
        self.error.clear();
        self.notice.clear();
        let tx = self.tx.clone();
        let path = path.to_string();
        std::thread::spawn(move || {
            let result = api::send(method, &path, body);
            let _ = tx.send((job, result));
        });
    }

    fn submit(&mut self) {
        if self.busy.is_some() {
            return;
        }
        match self.screen {
            Screen::Login => {
                if self.email.trim().is_empty() || self.password.is_empty() {
                    self.error = "Enter your email and password.".to_string();
                    return;
                }
                if let Err(error) = config::write_config(&self.api_url, None) {
                    self.error = error.message;
                    return;
                }
                let body = json!({ "email": self.email.trim(), "password": self.password });
                self.spawn(Job::Login, Method::POST, "/auth/login", body);
            }
            Screen::Register => {
                if self.name.trim().is_empty() || self.email.trim().is_empty() || self.password.is_empty() {
                    self.error = "Fill in your name, email and password.".to_string();
                    return;
                }
                if !self.agree {
                    self.error = "Agree to the Terms and Conditions and Privacy Policy to continue.".to_string();
                    return;
                }
                if let Err(error) = config::write_config(&self.api_url, None) {
                    self.error = error.message;
                    return;
                }
                let body = json!({ "name": self.name.trim(), "email": self.email.trim(), "password": self.password });
                self.spawn(Job::Register, Method::POST, "/auth/register", body);
            }
            Screen::Verify => {
                if self.code.len() != 6 {
                    self.error = "Enter the 6-digit code.".to_string();
                    return;
                }
                let body = json!({ "code": self.code });
                self.spawn(Job::Verify, Method::POST, "/auth/verify-email", body);
            }
            Screen::Forgot => {
                if self.email.trim().is_empty() {
                    self.error = "Enter your email.".to_string();
                    return;
                }
                let body = json!({ "email": self.email.trim() });
                self.spawn(Job::Forgot, Method::POST, "/auth/forgot-password", body);
            }
            Screen::Sent => self.go(Screen::Login),
        }
    }

    fn follow(&mut self, link: Link) {
        match link {
            Link::Forgot => self.go(Screen::Forgot),
            Link::SignUp => self.go(Screen::Register),
            Link::LogIn => self.go(Screen::Login),
            Link::Terms => open_url(TERMS_URL),
            Link::Privacy => open_url(PRIVACY_URL),
            Link::Resend => {
                if self.busy.is_none() {
                    self.spawn(Job::Resend, Method::POST, "/auth/resend-verification", json!({}));
                }
            }
            Link::LogOut => {
                let _ = config::clear_config();
                self.user = Value::Null;
                self.go(Screen::Login);
            }
        }
    }

    fn activate(&mut self, item: Item) {
        match item {
            Item::Field(_) | Item::Submit => self.submit(),
            Item::Agree => self.agree = !self.agree,
            Item::Link(link) => self.follow(link),
        }
    }

    fn signed_in(&mut self, data: &Value) {
        let token = s(data, "token");
        if let Err(error) = config::write_config(&self.api_url, Some(&token)) {
            self.error = error.message;
            return;
        }
        let user = data["user"].clone();
        if is_verified(&user) {
            self.done = Some(user);
            return;
        }
        self.user = user;
        self.go(Screen::Verify);
    }

    fn handle(&mut self, job: Job, result: Result<Value>) {
        self.busy = None;
        let data = match result {
            Ok(data) => data,
            Err(error) => {
                self.error = error.message;
                return;
            }
        };
        match job {
            Job::Login | Job::Register => self.signed_in(&data),
            Job::Verify => {
                let mut user = self.user.clone();
                user["verified"] = Value::Bool(true);
                self.done = Some(user);
            }
            Job::Resend => {
                self.code.clear();
                self.notice = s(&data, "message");
            }
            Job::Forgot => {
                self.go(Screen::Sent);
                self.notice = s(&data, "message");
            }
        }
    }

    fn on_key(&mut self, key: KeyEvent) {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        if ctrl && key.code == KeyCode::Char('c') {
            self.quit = true;
            return;
        }
        let count = self.items().len().max(1);
        match key.code {
            KeyCode::Esc => {
                if self.screen == Screen::Login {
                    self.quit = true;
                } else if self.screen != Screen::Verify {
                    self.go(Screen::Login);
                }
            }
            KeyCode::Tab | KeyCode::Down => self.focus = (self.focus + 1) % count,
            KeyCode::BackTab | KeyCode::Up => self.focus = (self.focus + count - 1) % count,
            KeyCode::Enter => {
                if let Some(item) = self.focused() {
                    self.activate(item);
                }
            }
            KeyCode::Backspace => {
                if let Some(Item::Field(key)) = self.focused() {
                    self.field_mut(key).pop();
                }
            }
            KeyCode::Char(' ') if matches!(self.focused(), Some(Item::Agree)) => self.agree = !self.agree,
            KeyCode::Char(c) if !ctrl => self.type_text(&c.to_string()),
            _ => {}
        }
    }

    fn on_mouse(&mut self, mouse: MouseEvent) {
        self.mouse = Some((mouse.column, mouse.row));
        if mouse.kind != MouseEventKind::Down(MouseButton::Left) {
            return;
        }
        let found = self.hits.iter().rev().find(|(rect, _)| {
            mouse.column >= rect.x
                && mouse.column < rect.x + rect.width
                && mouse.row >= rect.y
                && mouse.row < rect.y + rect.height
        });
        if let Some((_, Action::Field(index))) = found {
            let index = *index;
            self.focus = index;
            if let Some(item) = self.items().get(index).copied()
                && !matches!(item, Item::Field(_))
            {
                self.activate(item);
            }
        }
    }

    fn link(&self, text: &str, link: Link) -> Seg {
        let index = self.index_of(Item::Link(link));
        let mut style = Style::new().fg(theme::FG).add_modifier(Modifier::UNDERLINED);
        if self.focus == index {
            style = Style::new().fg(theme::SUCCESS).add_modifier(Modifier::UNDERLINED | Modifier::BOLD);
        }
        Seg { text: text.to_string(), style, item: Some(index) }
    }

    fn muted_link(&self, text: &str, link: Link) -> Seg {
        let mut seg = self.link(text, link);
        if self.focus != seg.item.unwrap_or(usize::MAX) {
            seg.style = Style::new().fg(theme::MUTED).add_modifier(Modifier::UNDERLINED);
        }
        seg
    }

    fn plain(text: &str, style: Style) -> Seg {
        Seg { text: text.to_string(), style, item: None }
    }

    fn label(&self, text: &str, key: FieldKey, aside: Option<Seg>) -> Vec<Part> {
        let mut right = Vec::new();
        if let Some(seg) = aside {
            right.push(seg);
        }
        vec![
            Part::Row { left: vec![Auth::plain(text, theme::bold())], right, center: false },
            Part::Input(key, self.index_of(Item::Field(key))),
            Part::Gap,
        ]
    }

    fn button(&self, idle: &str, working: &str) -> Part {
        let mut label = idle.to_string();
        if self.busy.is_some() {
            label = format!("{} {working}", spinner_frame(self.frame));
        }
        Part::Button(label, self.index_of(Item::Submit))
    }

    fn parts(&self) -> Vec<Part> {
        let mut parts = Vec::new();
        let header = |parts: &mut Vec<Part>, title: &str, text: String| {
            parts.push(Part::Title(title.to_string()));
            parts.push(Part::Text(text, theme::muted()));
            parts.push(Part::Gap);
            parts.push(Part::Gap);
        };
        let mut footer = Vec::new();
        match self.screen {
            Screen::Login => {
                header(&mut parts, "Log in", "Welcome back to Reverhost.".to_string());
                parts.extend(self.label("Email", FieldKey::Email, None));
                let forgot = self.muted_link("Forgot password?", Link::Forgot);
                parts.extend(self.label("Password", FieldKey::Password, Some(forgot)));
                parts.push(self.messages());
                parts.push(self.button("Log in", "Logging in..."));
                footer.push(Part::Row {
                    left: vec![Auth::plain("No account? ", theme::muted()), self.link("Sign up", Link::SignUp)],
                    right: Vec::new(),
                    center: true,
                });
            }
            Screen::Register => {
                header(&mut parts, "Create your account", "Host apps, store files and run databases.".to_string());
                parts.extend(self.label("Name", FieldKey::Name, None));
                parts.extend(self.label("Email", FieldKey::Email, None));
                parts.extend(self.label("Password", FieldKey::Password, None));
                let agree_index = self.index_of(Item::Agree);
                let mut box_style = Style::new().fg(theme::BORDER_STRONG);
                if self.agree || self.focus == agree_index {
                    box_style = Style::new().fg(theme::SUCCESS).add_modifier(Modifier::BOLD);
                }
                let mut mark = "[ ] ";
                if self.agree {
                    mark = "[x] ";
                }
                parts.push(Part::Row {
                    left: vec![
                        Seg { text: mark.to_string(), style: box_style, item: Some(agree_index) },
                        Seg { text: "I agree to the ".to_string(), style: theme::muted(), item: Some(agree_index) },
                        self.link("Terms and Conditions", Link::Terms),
                        Auth::plain(" and ", theme::muted()),
                        self.link("Privacy Policy", Link::Privacy),
                    ],
                    right: Vec::new(),
                    center: false,
                });
                parts.push(Part::Gap);
                parts.push(self.messages());
                parts.push(self.button("Sign up", "Creating account..."));
                footer.push(Part::Row {
                    left: vec![Auth::plain("Already have an account? ", theme::muted()), self.link("Log in", Link::LogIn)],
                    right: Vec::new(),
                    center: true,
                });
            }
            Screen::Verify => {
                header(
                    &mut parts,
                    "Verify your email",
                    format!("Enter the 6-digit code we sent to {}.", s(&self.user, "email")),
                );
                parts.push(Part::Input(FieldKey::Code, self.index_of(Item::Field(FieldKey::Code))));
                parts.push(Part::Gap);
                parts.push(self.messages());
                parts.push(self.button("Verify", "Verifying..."));
                footer.push(Part::Row {
                    left: vec![self.link("Send a new code", Link::Resend)],
                    right: vec![self.muted_link("Log out", Link::LogOut)],
                    center: false,
                });
            }
            Screen::Forgot => {
                header(&mut parts, "Forgot password", "We will email you a reset link.".to_string());
                parts.extend(self.label("Email", FieldKey::Email, None));
                parts.push(self.messages());
                parts.push(self.button("Send reset link", "Sending..."));
                footer.push(Part::Row {
                    left: vec![self.muted_link("Back to log in", Link::LogIn)],
                    right: Vec::new(),
                    center: true,
                });
            }
            Screen::Sent => {
                header(&mut parts, "Check your email", self.notice.clone());
                footer.push(Part::Row {
                    left: vec![self.link("Back to log in", Link::LogIn)],
                    right: Vec::new(),
                    center: true,
                });
            }
        }
        parts.push(Part::Gap);
        parts.push(Part::Divider);
        parts.push(Part::Gap);
        parts.extend(footer);
        parts
    }

    fn messages(&self) -> Part {
        if !self.error.is_empty() {
            return Part::Text(self.error.clone(), Style::new().fg(theme::DANGER));
        }
        if !self.notice.is_empty() && self.screen != Screen::Sent {
            return Part::Text(self.notice.clone(), Style::new().fg(theme::SUCCESS));
        }
        Part::Gap
    }

    fn draw(&self, frame: &mut Frame, hits: &mut Hits) {
        let area = frame.area();
        frame.render_widget(Block::new().style(theme::base()), area);
        let parts = self.parts();
        let body: u16 = parts.iter().map(part_height).sum();
        let width = CARD_WIDTH.min(area.width.saturating_sub(2));
        let height = (body + 4).min(area.height.saturating_sub(4));
        let x = area.x + (area.width - width) / 2;
        let y = area.y + (area.height.saturating_sub(height) + 2) / 2;
        let card = Rect { x, y, width, height };
        let brand = Line::from(vec![
            Span::styled("Reverhost", theme::bold()),
            Span::styled("  studio", theme::muted()),
        ]);
        if card.y >= 2 {
            frame.render_widget(
                Paragraph::new(brand).alignment(Alignment::Center),
                Rect { x: area.x, y: card.y - 2, width: area.width, height: 1 },
            );
        }
        frame.render_widget(
            Block::new()
                .borders(Borders::ALL)
                .border_type(BorderType::Rounded)
                .border_style(Style::new().fg(theme::BORDER_STRONG).bg(theme::BG))
                .style(theme::base()),
            card,
        );
        let inner = Rect { x: card.x + 4, y: card.y + 2, width: card.width.saturating_sub(8), height: card.height.saturating_sub(4) };
        let bottom = inner.y + inner.height;
        let mut top = inner.y;
        for part in &parts {
            let rows = part_height(part);
            if top + rows > bottom {
                break;
            }
            let rect = Rect { y: top, height: rows, ..inner };
            match part {
                Part::Title(text) => frame.render_widget(Paragraph::new(Span::styled(text.clone(), theme::bold())), rect),
                Part::Text(text, style) => {
                    let mut shown: String = text.clone();
                    if shown.chars().count() > rect.width as usize && rect.width > 1 {
                        shown = text.chars().take(rect.width as usize - 1).collect();
                        shown.push('…');
                    }
                    frame.render_widget(Paragraph::new(Span::styled(shown, *style)), rect);
                }
                Part::Gap => {}
                Part::Divider => widgets::divider(frame, card, top, theme::BORDER),
                Part::Row { left, right, center } => {
                    let left_width: u16 = left.iter().map(|seg| seg.text.chars().count() as u16).sum();
                    let mut cursor = rect.x;
                    if *center {
                        cursor = rect.x + rect.width.saturating_sub(left_width) / 2;
                    }
                    draw_segs(frame, hits, left, cursor, rect);
                    let right_width: u16 = right.iter().map(|seg| seg.text.chars().count() as u16).sum();
                    draw_segs(frame, hits, right, rect.x + rect.width.saturating_sub(right_width), rect);
                }
                Part::Input(key, index) => {
                    widgets::input_box(frame, rect, &self.field(*key), self.focus == *index, theme::BG);
                    hits.push((rect, Action::Field(*index)));
                }
                Part::Button(label, index) => {
                    let button = Btn::new('\n', label, Kind::Primary).enabled(self.busy.is_none());
                    let rect = Rect { height: BUTTON_HEIGHT, ..rect };
                    widgets::button(frame, rect, &button, theme::BG);
                    if self.busy.is_none() {
                        hits.push((rect, Action::Field(*index)));
                    }
                }
            }
            top += rows;
        }
    }
}

fn draw_segs(frame: &mut Frame, hits: &mut Hits, segs: &[Seg], start: u16, rect: Rect) {
    let mut x = start;
    let end = rect.x + rect.width;
    for seg in segs {
        let width = (seg.text.chars().count() as u16).min(end.saturating_sub(x));
        if width == 0 {
            break;
        }
        let area = Rect { x, y: rect.y, width, height: 1 };
        frame.render_widget(Paragraph::new(Span::styled(seg.text.clone(), seg.style)), area);
        if let Some(index) = seg.item {
            hits.push((area, Action::Field(index)));
        }
        x += width;
    }
}

pub fn run(terminal: &mut DefaultTerminal, unverified: Option<Value>) -> Result<Option<Value>> {
    let mut auth = Auth::new(unverified)?;
    loop {
        while let Ok((job, result)) = auth.rx.try_recv() {
            auth.handle(job, result);
        }
        if let Some(user) = auth.done.take() {
            return Ok(Some(user));
        }
        if auth.quit {
            return Ok(None);
        }
        auth.frame = auth.frame.wrapping_add(1);
        terminal.draw(|frame| {
            let mut hits = Vec::new();
            auth.draw(frame, &mut hits);
            widgets::hover(frame, &hits, auth.mouse);
            auth.hits = hits;
        })?;
        if event::poll(Duration::from_millis(100))? {
            match event::read()? {
                Event::Key(key) if key.kind == KeyEventKind::Press => auth.on_key(key),
                Event::Mouse(mouse) => auth.on_mouse(mouse),
                Event::Paste(text) => auth.type_text(&text),
                Event::Resize(..) => terminal.clear()?,
                _ => {}
            }
        }
    }
}

pub fn current_user() -> Result<Option<Value>> {
    if config::read_config()?.token.is_none() {
        return Ok(None);
    }
    match api::get("/auth/me") {
        Ok(data) => Ok(Some(data["user"].clone())),
        Err(error) if error.message == "Unauthorized" => Ok(None),
        Err(error) => Err(CliError::new(error.message)),
    }
}

pub fn needs_verification(user: &Value) -> bool {
    !is_verified(user)
}
