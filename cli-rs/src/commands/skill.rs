use serde_json::json;

use crate::error::{CliError, Result};
use crate::ui;

const SKILL: &str = include_str!("../../../cli/skill/SKILL.md");

const AGENTS: &[(&str, &str, &str)] =
    &[("claude", "Claude Code", ".claude"), ("codex", "Codex", ".agents"), ("cursor", "Cursor", ".cursor")];

pub fn install_skill(agent: Option<String>, global: bool, local: bool) -> Result<()> {
    let keys: Vec<&str> = AGENTS.iter().map(|(key, _, _)| *key).collect();
    if let Some(agent) = &agent
        && !keys.contains(&agent.as_str())
    {
        ui::fail(&format!("Unknown agent \"{agent}\". Use one of: {}.", keys.join(", ")));
    }
    if global && local {
        ui::fail("Choose either --global or --local, not both.");
    }

    let agent_key = ui::required(agent, "--agent <claude|codex|cursor>", || {
        let choices: Vec<(String, String)> =
            AGENTS.iter().map(|(key, name, _)| (name.to_string(), key.to_string())).collect();
        ui::ask_select("Which agent should get the skill?", &choices, 0)
    })?;
    let Some(&(_, agent_name, folder)) = AGENTS.iter().find(|(key, _, _)| *key == agent_key) else {
        ui::fail(&format!("Unknown agent \"{agent_key}\"."));
    };

    let mut scope = None;
    if global {
        scope = Some("global".to_string());
    } else if local {
        scope = Some("local".to_string());
    }
    let scope = ui::required(scope, "--global or --local", || {
        let choices = vec![
            (format!("Global (~/{folder}/skills, all projects)"), "global".to_string()),
            (format!("Local ({folder}/skills, current project)"), "local".to_string()),
        ];
        ui::ask_select("Where should the skill be installed?", &choices, 1)
    })?;

    let mut base = std::env::current_dir()?;
    if scope == "global" {
        base = dirs::home_dir().ok_or_else(|| CliError::new("Could not find your home directory."))?;
    }
    let directory = base.join(folder).join("skills").join("reverhost");
    let target = directory.join("SKILL.md");
    std::fs::create_dir_all(&directory)?;
    std::fs::write(&target, SKILL)?;
    let path = target.to_string_lossy().to_string();
    ui::output(&json!({ "agent": agent_key, "scope": scope, "path": path }), || {
        ui::success(&format!("Installed the Reverhost skill for {agent_name} at {path}"));
        ui::info("Ask your agent: \"Deploy this app to Reverhost.\"");
    });
    Ok(())
}
