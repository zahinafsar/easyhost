use crate::api::Method;
use serde_json::{Value, json};

use crate::api::{self, s};
use crate::config;
use crate::error::Result;
use crate::ui;

fn api_url_from(api: Option<String>) -> Result<String> {
    let mut url = match api {
        Some(url) => url,
        None => config::read_config()?.api_url,
    };
    if url.ends_with('/') {
        url.pop();
    }
    Ok(url)
}

fn ask_email() -> Result<String> {
    ui::ask_input("Email", None, false)
}

fn ask_password() -> Result<String> {
    ui::ask_password("Password")
}

fn is_verified(user: &Value) -> bool {
    user["verified"].as_bool().unwrap_or(false)
}

fn save_session(api_url: &str, token: &str, user: &Value, message: &str) -> Result<()> {
    config::write_config(api_url, Some(token))?;
    ui::output(&json!({ "user": user, "token": token }), || {
        ui::success(&format!("{message} {} <{}>", s(user, "name"), s(user, "email")));
        if !is_verified(user) && !ui::is_interactive() {
            ui::warn(
                "Verify your email before using Reverhost: run `rever verify <code>` with the 6-digit code we emailed you.",
            );
        }
    });
    Ok(())
}

fn ask_for_code(user: &Value) -> Result<()> {
    if is_verified(user) || !ui::is_interactive() {
        return Ok(());
    }
    ui::info(&format!(
        "We emailed a 6-digit code to {}. Enter it to finish (press Enter to skip for now).",
        s(user, "email")
    ));
    loop {
        let code = ui::ask_input("Verification code", None, true)?.trim().to_string();
        if code.is_empty() {
            ui::warn("Skipped. Run `rever verify <code>` before using other commands.");
            return Ok(());
        }
        match api::send(Method::POST, "/auth/verify-email", json!({ "code": code })) {
            Ok(result) => {
                ui::success(&s(&result, "message"));
                return Ok(());
            }
            Err(error) => ui::error(&error.message),
        }
    }
}

fn start_session(pathname: &str, body: Value, api_url: &str, message: &str) -> Result<()> {
    let data = api::send(Method::POST, pathname, body)?;
    let user = data["user"].clone();
    save_session(api_url, &s(&data, "token"), &user, message)?;
    ask_for_code(&user)
}

pub fn register(
    name: Option<String>,
    email: Option<String>,
    password: Option<String>,
    api: Option<String>,
) -> Result<()> {
    let api_url = api_url_from(api)?;
    config::write_config(&api_url, None)?;
    let name = ui::required(name, "--name", || ui::ask_input("Name", None, false))?;
    let email = ui::required(email, "--email", ask_email)?;
    let secret = ui::required(password, "--password", ask_password)?;
    start_session(
        "/auth/register",
        json!({ "name": name, "email": email, "password": secret }),
        &api_url,
        "Account created for",
    )
}

pub fn login(email: Option<String>, password: Option<String>, api: Option<String>) -> Result<()> {
    let api_url = api_url_from(api)?;
    config::write_config(&api_url, None)?;
    let email = ui::required(email, "--email", ask_email)?;
    let secret = ui::required(password, "--password", ask_password)?;
    start_session("/auth/login", json!({ "email": email, "password": secret }), &api_url, "Logged in as")
}

pub fn logout() -> Result<()> {
    config::clear_config()?;
    ui::output(&json!({ "loggedOut": true }), || ui::success("Logged out"));
    Ok(())
}

pub fn whoami() -> Result<()> {
    let data = api::get("/auth/me")?;
    let user = data["user"].clone();
    let api_url = config::read_config()?.api_url;
    ui::output(&json!({ "user": user, "apiUrl": api_url }), || {
        ui::info(&format!("{} <{}>", s(&user, "name"), s(&user, "email")));
        if !is_verified(&user) {
            ui::warn("Email not verified. Run `rever verify <code>`.");
        }
        ui::dim(&api_url);
    });
    Ok(())
}

pub fn verify(code: String) -> Result<()> {
    let result = api::send(Method::POST, "/auth/verify-email", json!({ "code": code }))?;
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}

pub fn resend_verification() -> Result<()> {
    let result = api::post("/auth/resend-verification")?;
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}

pub fn forgot_password(email: Option<String>) -> Result<()> {
    let email = ui::required(email, "--email", ask_email)?;
    let result = api::send(Method::POST, "/auth/forgot-password", json!({ "email": email }))?;
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}
