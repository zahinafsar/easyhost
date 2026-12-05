use reqwest::Method;
use serde_json::{Map, Value, json};

use crate::api::{self, s};
use crate::error::{CliError, Result};
use crate::project::{Scope, resolve_app};
use crate::ui;

fn env_of(app: &Value) -> Map<String, Value> {
    app["env"].as_object().cloned().unwrap_or_default()
}

fn save_env(app: &Value, env: Map<String, Value>) -> Result<()> {
    let env = Value::Object(env);
    api::send(Method::PUT, &format!("/apps/{}/env", s(app, "id")), json!({ "env": env }))?;
    ui::output(&json!({ "env": env }), || ui::success("Environment saved. Run `rever redeploy` to apply it."));
    Ok(())
}

fn strip_export(line: &str) -> &str {
    let Some(rest) = line.strip_prefix("export") else {
        return line;
    };
    if rest.starts_with(char::is_whitespace) {
        return rest.trim_start();
    }
    line
}

pub fn parse_dotenv(text: &str) -> Map<String, Value> {
    let mut entries = Map::new();
    for raw in text.split('\n') {
        let line = strip_export(raw.trim());
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(index) = line.find('=') else {
            continue;
        };
        if index < 1 {
            continue;
        }
        let mut value = line[index + 1..].trim();
        let bytes = value.as_bytes();
        let quoted = bytes.len() > 1 && (bytes[0] == b'"' || bytes[0] == b'\'') && bytes[bytes.len() - 1] == bytes[0];
        if quoted {
            value = &value[1..value.len() - 1];
        }
        entries.insert(line[..index].trim().to_string(), Value::String(value.to_string()));
    }
    entries
}

pub fn list_env(scope: &Scope) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let env = env_of(&app);
    ui::output(&json!({ "env": env }), || {
        if env.is_empty() {
            ui::info("No environment variables set.");
            return;
        }
        for (key, value) in &env {
            ui::info(&format!("{key}={}", value.as_str().unwrap_or_default()));
        }
    });
    Ok(())
}

pub fn set_env(pairs: Vec<String>, scope: &Scope) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let mut env = env_of(&app);
    for pair in pairs {
        match pair.find('=') {
            Some(index) if index >= 1 => {
                env.insert(pair[..index].to_string(), Value::String(pair[index + 1..].to_string()));
            }
            _ => ui::fail(&format!("Invalid pair \"{pair}\". Use KEY=VALUE.")),
        }
    }
    save_env(&app, env)
}

pub fn unset_env(keys: Vec<String>, scope: &Scope) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let mut env = env_of(&app);
    for key in keys {
        env.shift_remove(&key);
    }
    save_env(&app, env)
}

pub fn import_env(file: String, scope: &Scope) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let text =
        std::fs::read_to_string(&file).map_err(|error| CliError::new(format!("Could not read {file}: {error}")))?;
    let imported = parse_dotenv(&text);
    if imported.is_empty() {
        ui::fail(&format!("No variables found in {file}."));
    }
    let mut env = env_of(&app);
    for (key, value) in imported {
        env.insert(key, value);
    }
    save_env(&app, env)
}
