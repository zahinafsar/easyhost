use crate::api::Method;
use serde_json::{Value, json};

use crate::api::{self, Body, list, s};
use crate::error::Result;
use crate::project::{Scope, resolve_project};
use crate::ui;

fn fetch_members(scope: &Scope) -> Result<(Value, Value)> {
    let project = resolve_project(scope)?;
    let data = api::get_in("/members", &s(&project, "id"))?;
    Ok((project, data))
}

fn invite_token(value: &str) -> String {
    let trimmed = value.trim().trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(index) => trimmed[index + 1..].to_string(),
        None => trimmed.to_string(),
    }
}

fn person_line(name: &str, email: &str, label: &str) -> String {
    format!("{} {} {}", ui::bold(&ui::pad_end(name, 24)), ui::pad_end(email, 32), ui::faint(label))
}

pub fn list_members(scope: &Scope) -> Result<()> {
    let (_, data) = fetch_members(scope)?;
    ui::output(&data, || {
        let owner = &data["owner"];
        ui::info(&person_line(&s(owner, "name"), &s(owner, "email"), "owner"));
        for member in list(&data, "members") {
            ui::info(&person_line(&s(&member, "name"), &s(&member, "email"), "member"));
        }
        for invite in list(&data, "invites") {
            let mut status = format!("invited, expires {}", s(&invite, "expiresAt"));
            if invite["expired"].as_bool().unwrap_or(false) {
                status = "invite expired".to_string();
            }
            ui::info(&format!(
                "{} {} {}",
                ui::pad_end("", 24),
                ui::pad_end(&s(&invite, "email"), 32),
                ui::faint(&status)
            ));
        }
    });
    Ok(())
}

pub fn invite_member(email: String, scope: &Scope) -> Result<()> {
    let project = resolve_project(scope)?;
    let result =
        api::call(Method::POST, "/members/invites", Body::Json(json!({ "email": email })), Some(&s(&project, "id")))?;
    ui::output(&result, || {
        ui::success(&s(&result, "message"));
        ui::info(&format!("Invite link: {}", s(&result, "url")));
    });
    Ok(())
}

pub fn revoke_invite(email: String, scope: &Scope) -> Result<()> {
    let (project, data) = fetch_members(scope)?;
    let wanted = email.trim().to_lowercase();
    let Some(invite) = list(&data, "invites").into_iter().find(|item| s(item, "email") == wanted) else {
        ui::fail(&format!("No pending invite for {email}."));
    };
    let result = api::call(
        Method::DELETE,
        &format!("/members/invites/{}", s(&invite, "id")),
        Body::Empty,
        Some(&s(&project, "id")),
    )?;
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}

pub fn remove_member(email: String, scope: &Scope, yes: bool) -> Result<()> {
    let (project, data) = fetch_members(scope)?;
    let wanted = email.trim().to_lowercase();
    let Some(member) = list(&data, "members").into_iter().find(|item| s(item, "email").to_lowercase() == wanted) else {
        ui::fail(&format!("{email} is not a member of this project."));
    };
    ui::confirmed(
        yes,
        &format!("Removing {} takes away their access to {}.", s(&member, "email"), s(&project, "name")),
    );
    let result =
        api::call(Method::DELETE, &format!("/members/{}", s(&member, "id")), Body::Empty, Some(&s(&project, "id")))?;
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}

pub fn leave_project(scope: &Scope, yes: bool) -> Result<()> {
    let project = resolve_project(scope)?;
    let me = api::get("/auth/me")?;
    ui::confirmed(
        yes,
        &format!("Leaving {} removes your access until the owner invites you again.", s(&project, "name")),
    );
    let result = api::call(
        Method::DELETE,
        &format!("/members/{}", s(&me["user"], "id")),
        Body::Empty,
        Some(&s(&project, "id")),
    )?;
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}

pub fn accept_invite(token_or_url: String) -> Result<()> {
    let token = invite_token(&token_or_url);
    let result = api::post(&format!("/invites/{token}/accept"))?;
    ui::output(&result, || {
        let slug = s(&result["project"], "slug");
        ui::success(&s(&result, "message"));
        ui::info(&format!("Use it with `--project {slug}` or `rever link --project {slug}`."));
    });
    Ok(())
}
