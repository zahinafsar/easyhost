mod auth;
mod input;
mod pages;
mod state;
mod theme;
mod view;
mod widgets;

use std::io::stdout;
use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use ratatui::DefaultTerminal;
use ratatui::crossterm::event::{
    self, DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, EnableMouseCapture, Event, KeyEventKind,
};
use ratatui::crossterm::execute;
use serde_json::Value;

use crate::api::{self, list, s};
use crate::config::read_linked_project;
use crate::error::{CliError, Result};
use crate::project::Scope;
use crate::ui;
use state::{App, Reply, Section};

fn initial_project(scope: &Scope, projects: &[Value]) -> Result<Value> {
    if let Some(wanted) = &scope.project {
        return match projects.iter().find(|project| &s(project, "slug") == wanted || &s(project, "id") == wanted) {
            Some(project) => Ok(project.clone()),
            None => Err(CliError::new(format!("Project {wanted} not found. List projects with `rever projects list`."))),
        };
    }
    if let Some(linked) = read_linked_project()?
        && let Some(project) = projects.iter().find(|project| s(project, "id") == linked.project_id)
    {
        return Ok(project.clone());
    }
    Ok(projects.first().cloned().unwrap_or(Value::Null))
}

fn event_loop(terminal: &mut DefaultTerminal, app: &mut App, rx: &Receiver<Reply>) -> Result<()> {
    loop {
        while let Ok(reply) = rx.try_recv() {
            app.handle(reply);
        }
        app.poll();
        if app.toast.as_ref().is_some_and(|toast| toast.at.elapsed() > Duration::from_secs(5)) {
            app.toast = None;
        }
        app.frame = app.frame.wrapping_add(1);
        if app.repaint {
            app.repaint = false;
            terminal.clear()?;
        }
        terminal.draw(|frame| {
            let mut hits = Vec::new();
            view::draw(frame, app, &mut hits);
            widgets::hover(frame, &hits, app.mouse);
            app.hits = hits;
        })?;
        if app.quit {
            return Ok(());
        }
        if event::poll(Duration::from_millis(100))? {
            match event::read()? {
                Event::Key(key) if key.kind == KeyEventKind::Press => app.on_key(key),
                Event::Mouse(mouse) => app.on_mouse(mouse),
                Event::Paste(text) => app.on_paste(&text),
                Event::Resize(..) => app.repaint = true,
                _ => {}
            }
        }
        if app.quit {
            return Ok(());
        }
    }
}

fn session(terminal: &mut DefaultTerminal, scope: &Scope) -> Result<()> {
    loop {
        let mut user = auth::current_user()?;
        if user.as_ref().is_none_or(auth::needs_verification) {
            user = auth::run(terminal, user)?;
        }
        let Some(user) = user else {
            return Ok(());
        };
        let projects = list(&api::get("/projects")?, "projects");
        let project = initial_project(scope, &projects)?;
        let (tx, rx) = mpsc::channel();
        let mut app = App::new(tx, user, projects, project);
        app.enter_section(Section::Apps);
        terminal.clear()?;
        event_loop(terminal, &mut app, &rx)?;
        if !app.logged_out {
            return Ok(());
        }
        terminal.clear()?;
    }
}

pub fn run(scope: &Scope) -> Result<()> {
    if ui::is_json_mode() {
        return Err(CliError::new("rever studio is interactive and has no --json output."));
    }
    if !ui::is_interactive() {
        return Err(CliError::new("rever studio needs an interactive terminal."));
    }
    let mut terminal = ratatui::init();
    let _ = execute!(stdout(), EnableMouseCapture, EnableBracketedPaste);
    let result = session(&mut terminal, scope);
    let _ = execute!(stdout(), DisableMouseCapture, DisableBracketedPaste);
    ratatui::restore();
    result
}
