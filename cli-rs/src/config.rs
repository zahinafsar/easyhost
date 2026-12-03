use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::error::{CliError, Result};

const PROJECT_FILE: &str = ".reverhost.json";
const PRODUCTION_API_URL: &str = "https://api.reverhost.com";

#[derive(Serialize, Deserialize, Default)]
struct StoredConfig {
    #[serde(rename = "apiUrl", skip_serializing_if = "Option::is_none")]
    api_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    token: Option<String>,
}

pub struct GlobalConfig {
    pub api_url: String,
    pub token: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub struct LinkedProject {
    #[serde(rename = "projectId")]
    pub project_id: String,
    pub slug: String,
    #[serde(rename = "appId", skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
}

fn config_dir() -> Result<PathBuf> {
    match dirs::home_dir() {
        Some(home) => Ok(home.join(".reverhost")),
        None => Err(CliError::new("Could not find your home directory.")),
    }
}

fn config_file() -> Result<PathBuf> {
    Ok(config_dir()?.join("config.json"))
}

pub fn read_config() -> Result<GlobalConfig> {
    let file = config_file()?;
    let mut stored = StoredConfig::default();
    if file.exists() {
        stored = serde_json::from_str(&fs::read_to_string(&file)?)?;
    }
    let mut config =
        GlobalConfig { api_url: stored.api_url.unwrap_or_else(|| PRODUCTION_API_URL.to_string()), token: stored.token };
    if let Ok(token) = std::env::var("EZHST_TOKEN")
        && !token.is_empty()
    {
        config.token = Some(token);
    }
    Ok(config)
}

pub fn write_config(api_url: &str, token: Option<&str>) -> Result<()> {
    fs::create_dir_all(config_dir()?)?;
    let stored = StoredConfig { api_url: Some(api_url.to_string()), token: token.map(String::from) };
    let text = serde_json::to_string_pretty(&stored)?;
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    options.open(config_file()?)?.write_all(text.as_bytes())?;
    Ok(())
}

pub fn clear_config() -> Result<()> {
    let file = config_file()?;
    if file.exists() {
        fs::remove_file(file)?;
    }
    Ok(())
}

pub fn read_linked_project() -> Result<Option<LinkedProject>> {
    let file = std::env::current_dir()?.join(PROJECT_FILE);
    if !file.exists() {
        return Ok(None);
    }
    Ok(Some(serde_json::from_str(&fs::read_to_string(file)?)?))
}

pub fn write_linked_project(project: &LinkedProject) -> Result<()> {
    let file = std::env::current_dir()?.join(PROJECT_FILE);
    fs::write(file, format!("{}\n", serde_json::to_string_pretty(project)?))?;
    Ok(())
}
