use std::io::Read;

use crate::api::Method;
use serde_json::{Value, json};

use crate::api::{self, list, opt, s};
use crate::error::Result;
use crate::project::{Scope, resolve_app};
use crate::ui;

fn settings_of(app: &Value) -> Value {
    json!({ "rootDir": app["rootDir"], "dockerfile": app["dockerfile"] })
}

fn dockerfile_of(app: &Value) -> Option<String> {
    opt(app, "dockerfile").filter(|content| !content.is_empty())
}

fn root_dir_label(app: &Value) -> String {
    opt(app, "rootDir").unwrap_or_else(|| "project root".to_string())
}

fn print_settings(app: &Value) {
    ui::info(&format!("Root directory   {}", root_dir_label(app)));
    let Some(dockerfile) = dockerfile_of(app) else {
        ui::info("Dockerfile       not set");
        return;
    };
    ui::info("Dockerfile:\n");
    ui::raw(&format!("{dockerfile}\n"));
}

fn save_settings(app: &Value, settings: Value) -> Result<Value> {
    let data = api::send(Method::PUT, &format!("/apps/{}/build", s(app, "id")), settings)?;
    Ok(data["app"].clone())
}

fn read_dockerfile(file: &str) -> Result<String> {
    if file == "-" {
        let mut content = String::new();
        std::io::stdin().read_to_string(&mut content)?;
        return Ok(content);
    }
    if !std::path::Path::new(file).exists() {
        ui::fail(&format!("{file} not found."));
    }
    Ok(std::fs::read_to_string(file)?)
}

fn list_templates() -> Result<Vec<Value>> {
    Ok(list(&api::get("/apps/dockerfile-templates")?, "templates"))
}

pub fn show_build(scope: &Scope) -> Result<()> {
    let app = resolve_app(scope, false)?;
    ui::output(&json!({ "build": settings_of(&app) }), || print_settings(&app));
    Ok(())
}

pub fn set_build(scope: &Scope, root_dir: Option<String>) -> Result<()> {
    let current = resolve_app(scope, false)?;
    let Some(root_dir) = root_dir else {
        ui::fail("Nothing to change. Pass --root-dir <dir>.");
    };
    let app = save_settings(&current, json!({ "rootDir": root_dir }))?;
    ui::output(&json!({ "build": settings_of(&app) }), || {
        ui::success(&format!("Root directory set to {}. Run `rever redeploy` to apply it.", root_dir_label(&app)))
    });
    Ok(())
}

pub fn reset_build(scope: &Scope) -> Result<()> {
    let current = resolve_app(scope, false)?;
    let app = save_settings(&current, json!({ "rootDir": "", "dockerfile": "" }))?;
    ui::output(&json!({ "build": settings_of(&app) }), || {
        ui::success("Build settings cleared. Set a Dockerfile before the next deploy.")
    });
    Ok(())
}

pub fn show_dockerfile(scope: &Scope) -> Result<()> {
    let app = resolve_app(scope, false)?;
    ui::output(&json!({ "dockerfile": app["dockerfile"] }), || match dockerfile_of(&app) {
        Some(dockerfile) => ui::raw(&format!("{dockerfile}\n")),
        None => ui::info("No Dockerfile set. Run `rever build dockerfile template` to list templates."),
    });
    Ok(())
}

pub fn set_dockerfile(scope: &Scope, file: String) -> Result<()> {
    let current = resolve_app(scope, false)?;
    let content = read_dockerfile(&file)?;
    let app = save_settings(&current, json!({ "dockerfile": content }))?;
    ui::output(&json!({ "build": settings_of(&app) }), || {
        ui::success("Dockerfile saved. Run `rever deploy` or `rever redeploy` to build with it.")
    });
    Ok(())
}

pub fn dockerfile_template(id: Option<String>, apply: bool, scope: &Scope) -> Result<()> {
    let templates = list_templates()?;
    let Some(id) = id else {
        let summary: Vec<Value> = templates
            .iter()
            .map(|template| json!({ "id": template["id"], "group": template["group"], "label": template["label"] }))
            .collect();
        ui::output(&json!({ "templates": summary }), || {
            for template in &templates {
                ui::info(&format!(
                    "{} {} {}",
                    ui::pad_end(&s(template, "id"), 14),
                    ui::pad_end(&s(template, "group"), 9),
                    s(template, "label")
                ));
            }
        });
        return Ok(());
    };
    let Some(template) = templates.iter().find(|item| s(item, "id") == id) else {
        let ids: Vec<String> = templates.iter().map(|item| s(item, "id")).collect();
        ui::fail(&format!("Unknown template {id}. Available: {}", ids.join(", ")));
    };
    if !apply {
        ui::output(&json!({ "template": template }), || ui::raw(&s(template, "content")));
        return Ok(());
    }
    let current = resolve_app(scope, false)?;
    let app = save_settings(&current, json!({ "dockerfile": template["content"] }))?;
    ui::output(&json!({ "build": settings_of(&app) }), || {
        ui::success(&format!(
            "{} Dockerfile saved. Review it with `rever build dockerfile show`.",
            s(template, "label")
        ))
    });
    Ok(())
}

pub fn ensure_dockerfile(app: Value) -> Result<Value> {
    if dockerfile_of(&app).is_some() {
        return Ok(app);
    }
    let hint = "This app has no Dockerfile. Pipe one in with `rever build dockerfile set -f -`, or start from a template with `rever build dockerfile template <id> --apply`.";
    if !ui::is_interactive() {
        ui::fail(hint);
    }
    let templates = list_templates()?;
    let mut groups: Vec<String> = Vec::new();
    for template in &templates {
        let group = s(template, "group");
        if !groups.contains(&group) {
            groups.push(group);
        }
    }
    let mut choices: Vec<(String, String)> = groups.iter().map(|name| (name.clone(), name.clone())).collect();
    choices.push(("Cancel".to_string(), String::new()));
    let group = ui::ask_select("This app has no Dockerfile. Start from a template?", &choices, 0)?;
    let options: Vec<&Value> = templates.iter().filter(|item| s(item, "group") == group).collect();
    let mut choice = String::new();
    if options.len() == 1 {
        choice = s(options[0], "id");
    } else if options.len() > 1 {
        let frameworks: Vec<(String, String)> =
            options.iter().map(|template| (s(template, "label"), s(template, "id"))).collect();
        choice = ui::ask_select("Which framework?", &frameworks, 0)?;
    }
    let Some(template) = templates.iter().find(|item| s(item, "id") == choice) else {
        ui::fail(hint);
    };
    let saved = save_settings(&app, json!({ "dockerfile": template["content"] }))?;
    ui::success(&format!(
        "{} Dockerfile saved. Edit it later in the Build tab or with `rever build dockerfile set -f -`.",
        s(template, "label")
    ));
    Ok(saved)
}
