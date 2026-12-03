use std::sync::{Mutex, OnceLock};

use percent_encoding::{AsciiSet, CONTROLS, NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::Method;
use reqwest::blocking::Client;
use reqwest::blocking::multipart::Form;
use serde_json::{Value, json};

use crate::config::read_config;
use crate::error::{CliError, Result};

static PROJECT_SCOPE: Mutex<Option<String>> = Mutex::new(None);
static CLIENT: OnceLock<Client> = OnceLock::new();

const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

const URI: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'%')
    .add(b'<')
    .add(b'>')
    .add(b'[')
    .add(b'\\')
    .add(b']')
    .add(b'^')
    .add(b'`')
    .add(b'{')
    .add(b'|')
    .add(b'}');

pub enum Body {
    Empty,
    Json(Value),
    Form(Form),
}

pub fn set_project_scope(project_id: &str) {
    if let Ok(mut scope) = PROJECT_SCOPE.lock() {
        *scope = Some(project_id.to_string());
    }
}

fn active_scope() -> Option<String> {
    PROJECT_SCOPE.lock().ok().and_then(|scope| scope.clone())
}

pub fn client() -> &'static Client {
    CLIENT.get_or_init(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
        match Client::builder().timeout(None).user_agent(concat!("rever/", env!("CARGO_PKG_VERSION"))).build() {
            Ok(client) => client,
            Err(error) => crate::ui::fail(&format!("Could not start the HTTP client: {error}")),
        }
    })
}

pub fn encode_component(value: &str) -> String {
    utf8_percent_encode(value, COMPONENT).to_string()
}

pub fn encode_uri(value: &str) -> String {
    utf8_percent_encode(value, URI).to_string()
}

pub fn query(pairs: &[(&str, &str)]) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        serializer.append_pair(key, value);
    }
    serializer.finish()
}

pub fn call(method: Method, pathname: &str, body: Body, project_id: Option<&str>) -> Result<Value> {
    let config = read_config()?;
    let mut request = client().request(method, format!("{}/api{}", config.api_url, pathname));
    if let Some(token) = &config.token {
        request = request.bearer_auth(token);
    }
    let scope = project_id.map(String::from).or_else(active_scope);
    if let Some(scope) = scope {
        request = request.header("X-Project-ID", scope);
    }
    match body {
        Body::Empty => {}
        Body::Json(value) => request = request.json(&value),
        Body::Form(form) => request = request.multipart(form),
    }
    let response = request.send().map_err(|_| {
        CliError::new(format!(
            "Could not reach {}. Log in again with `rever login --api <url>` to change it.",
            config.api_url
        ))
    })?;
    let status = response.status().as_u16();
    let text = response.text().unwrap_or_default();
    let data: Value = serde_json::from_str(&text).unwrap_or_else(|_| json!({}));
    if (200..300).contains(&status) {
        return Ok(data);
    }
    if status == 401 && !pathname.starts_with("/auth/") {
        return Err(CliError::new("Not logged in. Run `rever login` or set REVER_TOKEN."));
    }
    if data["code"] == "EMAIL_NOT_VERIFIED" {
        return Err(CliError::new(
            "Your email is not verified. Run `rever verify <code>` with the 6-digit code from your inbox, or `rever resend-verification` to get a new code.",
        ));
    }
    if let Some(error) = data["error"].as_str() {
        return Err(CliError::new(error));
    }
    if status >= 500 {
        return Err(CliError::new(format!(
            "Reverhost is having trouble right now (status {status}). Try again in a minute."
        )));
    }
    Err(CliError::new(format!("Request failed with status {status}.")))
}

pub fn get(pathname: &str) -> Result<Value> {
    call(Method::GET, pathname, Body::Empty, None)
}

pub fn get_in(pathname: &str, project_id: &str) -> Result<Value> {
    call(Method::GET, pathname, Body::Empty, Some(project_id))
}

pub fn post(pathname: &str) -> Result<Value> {
    call(Method::POST, pathname, Body::Empty, None)
}

pub fn delete(pathname: &str) -> Result<Value> {
    call(Method::DELETE, pathname, Body::Empty, None)
}

pub fn send(method: Method, pathname: &str, body: Value) -> Result<Value> {
    call(method, pathname, Body::Json(body), None)
}

pub fn s(value: &Value, key: &str) -> String {
    match &value[key] {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

pub fn opt(value: &Value, key: &str) -> Option<String> {
    value[key].as_str().map(String::from)
}

pub fn num(value: &Value, key: &str) -> f64 {
    value[key].as_f64().unwrap_or(0.0)
}

pub fn list(value: &Value, key: &str) -> Vec<Value> {
    value[key].as_array().cloned().unwrap_or_default()
}
