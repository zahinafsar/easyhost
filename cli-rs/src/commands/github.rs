use reqwest::Method;
use serde_json::{Value, json};

use crate::api::{self, encode_component, list, query, s};
use crate::error::Result;
use crate::project::{Scope, resolve_app, resolve_app_detail};
use crate::ui;

fn github_of(app: &Value) -> Value {
    if app["githubRepo"].is_null() {
        return Value::Null;
    }
    json!({
        "repo": app["githubRepo"],
        "branch": app["githubBranch"],
        "autoDeploy": app["githubAutoDeploy"],
        "installationId": app["githubInstallationId"],
    })
}

fn print_github(github: &Value) {
    if github.is_null() {
        ui::info("Not connected to GitHub. Connect with `rever github connect --repo <owner/name>`.");
        return;
    }
    ui::info(&format!("Repository   {}", s(github, "repo")));
    ui::info(&format!("Branch       {}", s(github, "branch")));
    let mut auto = "off";
    if github["autoDeploy"].as_bool() == Some(true) {
        auto = "on";
    }
    ui::info(&format!("Deploy on push {auto}"));
}

pub fn status(scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let github = github_of(&detail["app"]);
    ui::output(&json!({ "github": github }), || print_github(&github));
    Ok(())
}

fn pick_installation(installations: &[Value], account: Option<String>) -> Result<String> {
    if let Some(account) = account {
        let found = installations
            .iter()
            .find(|item| s(item, "accountLogin").eq_ignore_ascii_case(&account) || s(item, "installationId") == account);
        return match found {
            Some(item) => Ok(s(item, "installationId")),
            None => {
                let names: Vec<String> = installations.iter().map(|item| s(item, "accountLogin")).collect();
                ui::fail(&format!("GitHub account {account} is not linked. Linked: {}", names.join(", ")))
            }
        };
    }
    if installations.len() == 1 {
        return Ok(s(&installations[0], "installationId"));
    }
    if !ui::is_interactive() {
        ui::fail("Several GitHub accounts are linked. Pass --account <login>.");
    }
    let choices: Vec<(String, String)> =
        installations.iter().map(|item| (s(item, "accountLogin"), s(item, "installationId"))).collect();
    ui::ask_select("Which GitHub account?", &choices, 0)
}

fn pick_repo(repos: &[Value], repo: Option<String>) -> Result<Value> {
    if let Some(repo) = repo {
        return match repos.iter().find(|item| s(item, "fullName").eq_ignore_ascii_case(&repo)) {
            Some(item) => Ok(item.clone()),
            None => ui::fail(&format!(
                "{repo} is not available to the Reverhost GitHub App. Add it to the installation on GitHub, then try again."
            )),
        };
    }
    if repos.is_empty() {
        ui::fail("The Reverhost GitHub App has no repositories on this account. Add some on GitHub, then try again.");
    }
    if !ui::is_interactive() {
        ui::fail("Missing --repo <owner/name>.");
    }
    let choices: Vec<(String, String)> = repos.iter().map(|item| (s(item, "fullName"), s(item, "fullName"))).collect();
    let name = ui::ask_select("Which repository?", &choices, 0)?;
    Ok(repos.iter().find(|item| s(item, "fullName") == name).cloned().unwrap_or(Value::Null))
}

fn pick_branch(installation_id: &str, repo: &Value, branch: Option<String>) -> Result<String> {
    if let Some(branch) = branch {
        return Ok(branch);
    }
    let default_branch = s(repo, "defaultBranch");
    if !ui::is_interactive() {
        return Ok(default_branch);
    }
    let data = api::get(&format!(
        "/github/installations/{}/branches?{}",
        encode_component(installation_id),
        query(&[("repo", &s(repo, "fullName"))])
    ))?;
    let branches: Vec<String> = list(&data, "branches").iter().filter_map(|item| item.as_str().map(String::from)).collect();
    if branches.is_empty() {
        return Ok(default_branch);
    }
    let default = branches.iter().position(|name| name == &default_branch).unwrap_or(0);
    let choices: Vec<(String, String)> = branches.iter().map(|name| (name.clone(), name.clone())).collect();
    ui::ask_select("Which branch?", &choices, default)
}

pub fn connect(scope: &Scope, account: Option<String>, repo: Option<String>, branch: Option<String>, no_auto_deploy: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let app_id = s(&app, "id");
    let return_to = format!("/apps/{app_id}?tab=build");
    let account_data = api::get(&format!("/github?{}", query(&[("returnTo", &return_to)])))?;
    let installations = list(&account_data, "installations");
    if installations.is_empty() {
        ui::fail(&format!(
            "No GitHub account is linked. Install the Reverhost GitHub App: {}\nAlready installed it? Link it here: {}\nThen run this command again.",
            s(&account_data, "installUrl"),
            s(&account_data, "authorizeUrl")
        ));
    }
    let installation_id = pick_installation(&installations, account)?;
    let repos = list(
        &api::get(&format!("/github/installations/{}/repos", encode_component(&installation_id)))?,
        "repos",
    );
    let repo = pick_repo(&repos, repo)?;
    let branch = pick_branch(&installation_id, &repo, branch)?;
    let data = api::send(
        Method::PUT,
        &format!("/apps/{app_id}/github"),
        json!({
            "installationId": installation_id,
            "repo": s(&repo, "fullName"),
            "branch": branch,
            "autoDeploy": !no_auto_deploy,
        }),
    )?;
    let github = github_of(&data["app"]);
    ui::output(&json!({ "github": github, "deployment": data["deployment"], "message": data["message"] }), || {
        ui::success(&s(&data, "message"));
        if !data["deployment"].is_null() {
            ui::dim("Follow the build with `rever deployments log`.");
        }
    });
    Ok(())
}

pub fn auto_deploy(scope: &Scope, enabled: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    let data = api::send(
        Method::PATCH,
        &format!("/apps/{}/github", s(&app, "id")),
        json!({ "autoDeploy": enabled }),
    )?;
    let github = github_of(&data["app"]);
    ui::output(&json!({ "github": github }), || {
        if enabled {
            ui::success("Every push to the branch now deploys this app.");
        } else {
            ui::success("Pushes no longer deploy this app. Deploy with `rever github deploy`.");
        }
    });
    Ok(())
}

pub fn disconnect(scope: &Scope, yes: bool) -> Result<()> {
    let app = resolve_app(scope, false)?;
    ui::confirmed(yes, "Pushes will stop deploying this app.");
    let data = api::delete(&format!("/apps/{}/github", s(&app, "id")))?;
    ui::output(&json!({ "github": Value::Null }), || ui::success(&s(&data, "message")));
    Ok(())
}
