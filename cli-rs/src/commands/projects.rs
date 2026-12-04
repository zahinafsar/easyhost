use crate::api::Method;
use serde_json::json;

use crate::api::{self, list, s};
use crate::config::{LinkedProject, write_linked_project};
use crate::error::Result;
use crate::project::{Scope, link_project, resolve_app, resolve_project};
use crate::ui;

pub fn list_projects() -> Result<()> {
    let projects = list(&api::get("/projects")?, "projects");
    ui::output(&json!({ "projects": projects }), || {
        if projects.is_empty() {
            ui::info("No projects yet. Create one with `rever projects create <name>`.");
        }
        for project in &projects {
            ui::info(&format!(
                "{} {} {}",
                ui::bold(&ui::pad_end(&s(project, "slug"), 40)),
                ui::pad_end(&s(project, "name"), 28),
                ui::faint(&s(project, "role"))
            ));
        }
    });
    Ok(())
}

pub fn create_project(name: String, link: bool) -> Result<()> {
    let data = api::send(Method::POST, "/projects", json!({ "name": name }))?;
    let project = &data["project"];
    if link {
        link_project(Some(&s(project, "slug")))?;
    }
    ui::output(&json!({ "project": project }), || {
        ui::success(&format!("Created {}: {}", s(project, "name"), s(project, "slug")))
    });
    Ok(())
}

pub fn project_info(scope: &Scope) -> Result<()> {
    let project = resolve_project(scope)?;
    let apps = list(&api::get("/apps")?, "apps");
    ui::output(&json!({ "project": project, "apps": apps }), || {
        ui::info(&format!("{} ({})", ui::bold(&s(&project, "name")), s(&project, "slug")));
        for app in &apps {
            ui::info(&format!("{} {} {}", s(app, "slug"), s(app, "status"), s(app, "url")));
        }
    });
    Ok(())
}

pub fn rename_project(name: String, scope: &Scope) -> Result<()> {
    let current = resolve_project(scope)?;
    let data = api::send(Method::PUT, &format!("/projects/{}", s(&current, "id")), json!({ "name": name }))?;
    let project = &data["project"];
    ui::output(&json!({ "project": project }), || ui::success(&format!("Renamed to {}", s(project, "name"))));
    Ok(())
}

pub fn delete_project(scope: &Scope, yes: bool) -> Result<()> {
    let project = resolve_project(scope)?;
    let slug = s(&project, "slug");
    ui::confirmed(yes, &format!("Deleting {slug} removes all apps, deployments, storage and database."));
    let result = api::delete(&format!("/projects/{}", s(&project, "id")))?;
    ui::output(&result, || ui::success(&format!("Deleted {slug}")));
    Ok(())
}

pub fn link(scope: &Scope) -> Result<()> {
    let project = link_project(scope.project.as_deref())?;
    let Some(app_ref) = &scope.app else {
        ui::output(&json!({ "project": project }), || ui::success(&format!("Linked to {}", s(&project, "name"))));
        return Ok(());
    };
    let app = resolve_app(&Scope { project: Some(s(&project, "id")), app: Some(app_ref.clone()) }, false)?;
    write_linked_project(&LinkedProject {
        project_id: s(&project, "id"),
        slug: s(&project, "slug"),
        app_id: Some(s(&app, "id")),
    })?;
    ui::output(&json!({ "project": project, "app": app }), || {
        ui::success(&format!("Linked to {} / {}", s(&project, "name"), s(&app, "name")))
    });
    Ok(())
}

pub fn logs(scope: &Scope, tail: String) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let data = api::get(&format!("/apps/{}/logs?tail={}", s(&app, "id"), tail))?;
    let text = s(&data, "logs");
    ui::output(&json!({ "logs": data["logs"] }), || {
        if text.is_empty() {
            ui::raw("No logs yet.\n");
        } else {
            ui::raw(&text);
        }
    });
    Ok(())
}

pub fn set_running(scope: &Scope, action: &str) -> Result<()> {
    let current = resolve_app(scope, false)?;
    let data = api::post(&format!("/apps/{}/{action}", s(&current, "id")))?;
    let app = &data["app"];
    ui::output(&json!({ "app": app }), || {
        ui::success(&format!("{} is {}", s(app, "slug"), s(app, "status").to_lowercase()))
    });
    Ok(())
}
