use std::io::{IsTerminal, Write};
use std::sync::atomic::{AtomicBool, Ordering};

use console::{StyledObject, style};
use dialoguer::theme::ColorfulTheme;
use dialoguer::{Input, Password, Select};
use serde_json::Value;

use crate::error::{CliError, Result};

static JSON_MODE: AtomicBool = AtomicBool::new(false);

pub fn set_json_mode(enabled: bool) {
    JSON_MODE.store(enabled, Ordering::Relaxed);
}

pub fn is_json_mode() -> bool {
    JSON_MODE.load(Ordering::Relaxed)
}

fn write_styled(message: StyledObject<&str>) {
    if is_json_mode() {
        eprintln!("{}", message.for_stderr());
        return;
    }
    println!("{}", message.for_stdout());
}

pub fn info(message: &str) {
    write_styled(style(message));
}

pub fn success(message: &str) {
    write_styled(style(message).green());
}

pub fn warn(message: &str) {
    write_styled(style(message).yellow());
}

pub fn dim(message: &str) {
    write_styled(style(message).dim());
}

pub fn error(message: &str) {
    eprintln!("{}", style(message).red().for_stderr());
}

pub fn bold(text: &str) -> String {
    style(text).bold().to_string()
}

pub fn faint(text: &str) -> String {
    style(text).dim().to_string()
}

pub fn red(text: &str) -> String {
    style(text).red().to_string()
}

pub fn raw(text: &str) {
    let mut stdout = std::io::stdout();
    let _ = stdout.write_all(text.as_bytes());
    let _ = stdout.flush();
}

pub fn fail(message: &str) -> ! {
    if is_json_mode() {
        println!("{}", serde_json::json!({ "error": message }));
    } else {
        error(message);
    }
    std::process::exit(1);
}

pub fn output(data: &Value, human: impl FnOnce()) {
    if is_json_mode() {
        match serde_json::to_string_pretty(data) {
            Ok(text) => println!("{text}"),
            Err(error) => fail(&error.to_string()),
        }
        return;
    }
    human();
}

pub fn is_interactive() -> bool {
    std::io::stdin().is_terminal() && std::io::stdout().is_terminal() && !is_json_mode()
}

pub fn required(value: Option<String>, flag: &str, ask: impl FnOnce() -> Result<String>) -> Result<String> {
    if let Some(value) = value {
        return Ok(value);
    }
    if !is_interactive() {
        fail(&format!("Missing {flag}."));
    }
    ask()
}

pub fn confirmed(yes: bool, warning: &str) {
    if !yes {
        fail(&format!("{warning} This cannot be undone. Rerun with --yes to confirm."));
    }
}

fn cell(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

pub fn table(rows: &[Value]) {
    if rows.is_empty() {
        dim("No rows.");
        return;
    }
    let mut columns: Vec<String> = Vec::new();
    for row in rows {
        if let Some(object) = row.as_object() {
            for key in object.keys() {
                if !columns.contains(key) {
                    columns.push(key.clone());
                }
            }
        }
    }
    let mut header = vec!["(index)".to_string()];
    header.extend(columns.iter().cloned());
    let mut lines: Vec<Vec<String>> = vec![header];
    for (index, row) in rows.iter().enumerate() {
        let mut line = vec![index.to_string()];
        for column in &columns {
            line.push(row.get(column).map(cell).unwrap_or_default());
        }
        lines.push(line);
    }
    let mut widths = vec![0usize; columns.len() + 1];
    for line in &lines {
        for (index, value) in line.iter().enumerate() {
            widths[index] = widths[index].max(value.chars().count());
        }
    }
    let border = |left: &str, middle: &str, right: &str| {
        let parts: Vec<String> = widths.iter().map(|width| "─".repeat(width + 2)).collect();
        format!("{left}{}{right}", parts.join(middle))
    };
    let render = |line: &Vec<String>| {
        let parts: Vec<String> = line
            .iter()
            .enumerate()
            .map(|(index, value)| format!(" {}{} ", value, " ".repeat(widths[index] - value.chars().count())))
            .collect();
        format!("│{}│", parts.join("│"))
    };
    let mut out = vec![border("┌", "┬", "┐"), render(&lines[0]), border("├", "┼", "┤")];
    for line in &lines[1..] {
        out.push(render(line));
    }
    out.push(border("└", "┴", "┘"));
    println!("{}", out.join("\n"));
}

pub fn format_bytes(bytes: f64) -> String {
    if bytes < 1024.0 {
        return format!("{bytes} B");
    }
    let units = ["KB", "MB", "GB", "TB"];
    let mut value = bytes / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    let mut text = format!("{value:.1}");
    if text.ends_with(".0") {
        text.truncate(text.len() - 2);
    }
    format!("{text} {}", units[unit])
}

pub fn pad_end(text: &str, width: usize) -> String {
    let length = text.chars().count();
    if length >= width {
        return text.to_string();
    }
    format!("{text}{}", " ".repeat(width - length))
}

pub fn pad_start(text: &str, width: usize) -> String {
    let length = text.chars().count();
    if length >= width {
        return text.to_string();
    }
    format!("{}{text}", " ".repeat(width - length))
}

fn prompt_error(error: dialoguer::Error) -> CliError {
    let dialoguer::Error::IO(io) = &error;
    if io.kind() == std::io::ErrorKind::Interrupted {
        std::process::exit(130);
    }
    CliError::new(error.to_string())
}

pub fn ask_input(message: &str, default: Option<String>, allow_empty: bool) -> Result<String> {
    let theme = ColorfulTheme::default();
    let mut prompt = Input::<String>::with_theme(&theme).with_prompt(message).allow_empty(allow_empty);
    if let Some(value) = default {
        prompt = prompt.default(value);
    }
    prompt.interact_text().map_err(prompt_error)
}

pub fn ask_password(message: &str) -> Result<String> {
    let theme = ColorfulTheme::default();
    Password::with_theme(&theme).with_prompt(message).interact().map_err(prompt_error)
}

pub fn ask_select(message: &str, choices: &[(String, String)], default: usize) -> Result<String> {
    let theme = ColorfulTheme::default();
    let labels: Vec<&String> = choices.iter().map(|(label, _)| label).collect();
    let index = Select::with_theme(&theme)
        .with_prompt(message)
        .items(&labels)
        .default(default)
        .interact()
        .map_err(prompt_error)?;
    Ok(choices[index].1.clone())
}
