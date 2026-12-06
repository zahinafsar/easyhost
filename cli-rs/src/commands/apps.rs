use reqwest::Method;
use serde_json::json;

use crate::api::{self, list, s};
use crate::config::{LinkedProject, read_linked_project, write_linked_project};
use crate::error::Result;
use crate::project::{Scope, resolve_app, resolve_project};
use crate::ui;

pub fn list_apps(scope: &Scope) -> Result<()> {
    resolve_project(scope)?;
    let result = api::get("/apps")?;
    ui::output(&result, || {
        let apps = list(&result, "apps");
        ui::info(&format!("{} / {} apps on your plan", s(&result, "used"), s(&result, "limit")));
        for app in &apps {
            ui::info(&format!(
                "{} {} {}",
                ui::pad_end(&s(app, "slug"), 40),
                ui::pad_end(&s(app, "status"), 10),
                s(app, "url")
            ));
        }
    });
    Ok(())
}

pub fn create_app(name: String, scope: &Scope) -> Result<()> {
    resolve_project(scope)?;
    let data = api::send(Method::POST, "/apps", json!({ "name": name }))?;
    let app = &data["app"];
    ui::output(&json!({ "app": app }), || {
        ui::success(&format!("Created {}: {} ({})", s(app, "name"), s(app, "slug"), s(app, "url")))
    });
    Ok(())
}

pub fn delete_app(scope: &Scope, yes: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let slug = s(&app, "slug");
    ui::confirmed(yes, &format!("Deleting {slug} removes this app, its deployments and domains."));
    let result = api::delete(&format!("/apps/{}", s(&app, "id")))?;
    ui::output(&result, || ui::success(&format!("Deleted {slug}")));
    Ok(())
}

pub fn rename_app(name: String, scope: &Scope) -> Result<()> {
    let current = resolve_app(scope, false)?;
    let data = api::send(Method::PUT, &format!("/apps/{}", s(&current, "id")), json!({ "name": name }))?;
    let app = &data["app"];
    ui::output(&json!({ "app": app }), || ui::success(&format!("Renamed to {}", s(app, "name"))));
    Ok(())
}

pub fn transfer_app(scope: &Scope, to: String, yes: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let projects = list(&api::get("/projects")?, "projects");
    let target = match projects.iter().find(|project| s(project, "slug") == to || s(project, "id") == to) {
        Some(target) => target.clone(),
        None => ui::fail(&format!("Project {to} not found. List projects with `rever projects list`.")),
    };
    ui::confirmed(
        yes,
        &format!(
            "Transferring {} moves it, its deployments, environment variables and domains to {}.",
            s(&app, "slug"),
            s(&target, "slug")
        ),
    );
    let app_id = s(&app, "id");
    let result =
        api::send(Method::POST, &format!("/apps/{app_id}/transfer"), json!({ "projectId": s(&target, "id") }))?;
    if let Some(linked) = read_linked_project()?
        && linked.app_id.as_deref() == Some(app_id.as_str())
    {
        write_linked_project(&LinkedProject {
            project_id: s(&target, "id"),
            slug: s(&target, "slug"),
            app_id: Some(app_id),
        })?;
    }
    ui::output(&result, || ui::success(&s(&result, "message")));
    Ok(())
}
