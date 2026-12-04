use crate::api::Method;
use serde_json::{Value, json};

use crate::api::{self, encode_component, list, s};
use crate::config::{LinkedProject, read_linked_project, write_linked_project};
use crate::error::Result;
use crate::ui;

#[derive(Default, Clone)]
pub struct Scope {
    pub project: Option<String>,
    pub app: Option<String>,
}

fn fetch_project(id_or_slug: &str) -> Result<Value> {
    let data = api::get(&format!("/projects/{}", encode_component(id_or_slug)))?;
    let project = data["project"].clone();
    api::set_project_scope(&s(&project, "id"));
    Ok(project)
}

fn current_folder_name() -> Result<String> {
    let cwd = std::env::current_dir()?;
    Ok(cwd.file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default())
}

fn choose_project() -> Result<Value> {
    let projects = list(&api::get("/projects")?, "projects");
    let mut choice = "__new__".to_string();
    if !projects.is_empty() {
        let mut choices = vec![("Create a new project".to_string(), "__new__".to_string())];
        for project in &projects {
            choices.push((format!("{} ({})", s(project, "name"), s(project, "slug")), s(project, "id")));
        }
        choice = ui::ask_select("Which project should this folder use?", &choices, 0)?;
    }
    if let Some(existing) = projects.iter().find(|project| s(project, "id") == choice) {
        api::set_project_scope(&choice);
        return Ok(existing.clone());
    }
    let name = ui::ask_input("Project name", Some(current_folder_name()?), false)?;
    let data = api::send(Method::POST, "/projects", json!({ "name": name }))?;
    let project = data["project"].clone();
    api::set_project_scope(&s(&project, "id"));
    ui::success(&format!("Created project {}", s(&project, "name")));
    Ok(project)
}

pub fn link_project(slug: Option<&str>) -> Result<Value> {
    let project = match slug {
        Some(slug) => fetch_project(slug)?,
        None if ui::is_interactive() => choose_project()?,
        None => ui::fail("Missing --project <slug>. List projects with `rever projects list`."),
    };
    write_linked_project(&LinkedProject { project_id: s(&project, "id"), slug: s(&project, "slug"), app_id: None })?;
    ui::dim("Saved project link in .reverhost.json");
    Ok(project)
}

pub fn resolve_project(scope: &Scope) -> Result<Value> {
    if let Some(project) = &scope.project {
        return fetch_project(project);
    }
    if let Some(linked) = read_linked_project()? {
        return fetch_project(&linked.project_id);
    }
    if !ui::is_interactive() {
        ui::fail("No project linked. Pass --project <slug> or run `rever link --project <slug>`.");
    }
    link_project(None)
}

pub fn resolve_app(scope: &Scope, create: bool) -> Result<Value> {
    let project = resolve_project(scope)?;
    let apps = list(&api::get("/apps")?, "apps");
    let linked = read_linked_project()?;
    let mut selected = scope.app.clone();
    if selected.is_none()
        && let Some(linked) = &linked
        && linked.project_id == s(&project, "id")
    {
        selected = linked.app_id.clone();
    }
    let mut app = None;
    if let Some(wanted) = &selected {
        app = apps
            .iter()
            .find(|item| &s(item, "id") == wanted || &s(item, "slug") == wanted || &s(item, "name") == wanted)
            .cloned();
        if app.is_none() {
            ui::fail(&format!("App \"{wanted}\" not found in this project. List apps with `rever apps list`."));
        }
    }
    if app.is_none() && apps.len() == 1 {
        app = Some(apps[0].clone());
    }
    if app.is_none() && apps.len() > 1 {
        if !ui::is_interactive() {
            ui::fail("This project has multiple apps. Pass --app <slug>.");
        }
        let choices: Vec<(String, String)> =
            apps.iter().map(|item| (format!("{} ({})", s(item, "name"), s(item, "slug")), s(item, "id"))).collect();
        let id = ui::ask_select("Which app?", &choices, 0)?;
        app = apps.iter().find(|item| s(item, "id") == id).cloned();
    }
    if app.is_none() && create && apps.is_empty() {
        let data = api::send(Method::POST, "/apps", json!({ "name": current_folder_name()? }))?;
        app = Some(data["app"].clone());
    }
    match app {
        Some(app) => Ok(app),
        None => ui::fail("This project has no apps. Create one with `rever apps create <name>`."),
    }
}

pub fn resolve_app_detail(scope: &Scope) -> Result<Value> {
    let app = resolve_app(scope, false)?;
    api::get(&format!("/apps/{}", s(&app, "id")))
}
