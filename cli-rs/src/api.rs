use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use percent_encoding::{AsciiSet, CONTROLS, NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::{Value, json};
use ureq::Agent;
use ureq::http::{Request, Response};

use crate::config::read_config;
use crate::error::{CliError, Result};

static PROJECT_SCOPE: Mutex<Option<String>> = Mutex::new(None);
static AGENT: OnceLock<Agent> = OnceLock::new();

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

#[derive(Clone, Copy, PartialEq)]
pub enum Method {
    GET,
    POST,
    PUT,
    DELETE,
}

impl Method {
    fn as_str(self) -> &'static str {
        match self {
            Method::GET => "GET",
            Method::POST => "POST",
            Method::PUT => "PUT",
            Method::DELETE => "DELETE",
        }
    }
}

pub struct Part {
    pub name: String,
    pub content: Vec<u8>,
    pub filename: Option<String>,
}

impl Part {
    pub fn file(name: &str, filename: &str, content: Vec<u8>) -> Part {
        Part { name: name.to_string(), content, filename: Some(filename.to_string()) }
    }

    pub fn text(name: &str, value: &str) -> Part {
        Part { name: name.to_string(), content: value.as_bytes().to_vec(), filename: None }
    }
}

pub enum Body {
    Empty,
    Json(Value),
    Form(Vec<Part>),
}

pub fn set_project_scope(project_id: &str) {
    if let Ok(mut scope) = PROJECT_SCOPE.lock() {
        *scope = Some(project_id.to_string());
    }
}

fn active_scope() -> Option<String> {
    PROJECT_SCOPE.lock().ok().and_then(|scope| scope.clone())
}

fn agent() -> &'static Agent {
    AGENT.get_or_init(|| {
        Agent::config_builder()
            .http_status_as_error(false)
            .user_agent(concat!("rever/", env!("CARGO_PKG_VERSION")))
            .build()
            .new_agent()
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

fn quote_form_name(value: &str) -> String {
    value.replace('"', "%22").replace('\r', "%0D").replace('\n', "%0A")
}

fn part_header(part: &Part, boundary: &str) -> Vec<u8> {
    match &part.filename {
        Some(filename) => format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"; filename=\"{}\"\r\nContent-Type: application/octet-stream\r\n\r\n",
            quote_form_name(&part.name),
            quote_form_name(filename)
        )
        .into_bytes(),
        None => format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n", quote_form_name(&part.name))
            .into_bytes(),
    }
}

fn multipart(parts: Vec<Part>, boundary: &str) -> Vec<u8> {
    let mut parts = parts.into_iter();
    let Some(mut first) = parts.next() else {
        return format!("--{boundary}--\r\n").into_bytes();
    };
    let header = part_header(&first, boundary);
    let rest: Vec<Part> = parts.collect();
    let extra = rest.iter().map(|part| part.content.len() + 256).sum::<usize>() + header.len() + 64;
    let mut out = std::mem::take(&mut first.content);
    out.reserve(extra);
    out.splice(0..0, header);
    out.extend_from_slice(b"\r\n");
    for part in rest {
        out.extend_from_slice(&part_header(&part, boundary));
        out.extend_from_slice(&part.content);
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    out
}

fn new_boundary() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_nanos()).unwrap_or_default();
    format!("------------------------rever{:016x}", nanos as u64)
}

fn read_body(response: &mut Response<ureq::Body>) -> Vec<u8> {
    response.body_mut().with_config().limit(u64::MAX).read_to_vec().unwrap_or_default()
}

pub fn download(url: &str) -> Result<(u16, Vec<u8>)> {
    let mut response = agent().get(url).call()?;
    let status = response.status().as_u16();
    Ok((status, read_body(&mut response)))
}

pub fn call(method: Method, pathname: &str, body: Body, project_id: Option<&str>) -> Result<Value> {
    let config = read_config()?;
    let mut request = Request::builder().method(method.as_str()).uri(format!("{}/api{}", config.api_url, pathname));
    if let Some(token) = &config.token {
        request = request.header("Authorization", format!("Bearer {token}"));
    }
    let scope = project_id.map(String::from).or_else(active_scope);
    if let Some(scope) = scope {
        request = request.header("X-Project-ID", scope);
    }
    let payload = match body {
        Body::Empty => None,
        Body::Json(value) => {
            request = request.header("Content-Type", "application/json");
            Some(serde_json::to_vec(&value)?)
        }
        Body::Form(parts) => {
            let boundary = new_boundary();
            request = request.header("Content-Type", format!("multipart/form-data; boundary={boundary}"));
            Some(multipart(parts, &boundary))
        }
    };
    let unreachable = || {
        CliError::new(format!(
            "Could not reach {}. Log in again with `rever login --api <url>` to change it.",
            config.api_url
        ))
    };
    let sent = match payload {
        Some(bytes) => agent().run(request.body(bytes)?),
        None if method == Method::GET => agent().run(request.body(())?),
        None => agent().run(request.body(Vec::new())?),
    };
    let mut response = sent.map_err(|_| unreachable())?;
    let status = response.status().as_u16();
    let bytes = read_body(&mut response);
    let data: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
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
