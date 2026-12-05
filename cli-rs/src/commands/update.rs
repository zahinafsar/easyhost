use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use indicatif::{ProgressBar, ProgressStyle};
use serde_json::json;
use sha2::{Digest, Sha256};

use crate::api;
use crate::error::{CliError, Result};
use crate::ui;

const REPO: &str = "zahinafsar/easyhost";
const TAG_PREFIX: &str = "cli-v";
const CURRENT: &str = env!("CARGO_PKG_VERSION");

fn parse_version(version: &str) -> Vec<u64> {
    version.trim_start_matches('v').split('.').map(|part| part.parse().unwrap_or(0)).collect()
}

fn is_newer(candidate: &str, current: &str) -> bool {
    parse_version(candidate) > parse_version(current)
}

fn rosetta() -> bool {
    if !cfg!(target_os = "macos") || !cfg!(target_arch = "x86_64") {
        return false;
    }
    std::process::Command::new("sysctl")
        .args(["-n", "sysctl.proc_translated"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).trim() == "1")
        .unwrap_or(false)
}

fn asset_name() -> Result<String> {
    if cfg!(target_os = "windows") {
        if cfg!(target_arch = "x86_64") {
            return Ok("rever-windows-x64.exe".to_string());
        }
        return Err(CliError::new("There is no Windows release for this processor."));
    }
    let os = if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        return Err(CliError::new("There is no release for this operating system."));
    };
    let mut arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        return Err(CliError::new("There is no release for this processor."));
    };
    if rosetta() {
        arch = "arm64";
    }
    let mut suffix = "";
    if cfg!(target_env = "musl") {
        suffix = "-musl";
    }
    Ok(format!("rever-{os}-{arch}{suffix}"))
}

fn fetch(url: &str) -> Result<reqwest::blocking::Response> {
    let response = api::client()
        .get(url)
        .send()
        .map_err(|_| CliError::new(format!("Could not reach {url}. Check your connection and try again.")))?;
    let status = response.status();
    if status.as_u16() == 404 {
        return Err(CliError::new(format!("Not found: {url}")));
    }
    if !status.is_success() {
        return Err(CliError::new(format!("GitHub answered with status {} for {url}.", status.as_u16())));
    }
    Ok(response)
}

fn latest_version() -> Result<String> {
    let url = format!("https://github.com/{REPO}/releases/latest");
    let response = fetch(&url)?;
    let tag = response.url().path_segments().and_then(|mut segments| segments.next_back()).unwrap_or("").to_string();
    match tag.strip_prefix(TAG_PREFIX) {
        Some(version) if !version.is_empty() => Ok(version.to_string()),
        _ => Err(CliError::new("Could not find the latest rever release on GitHub.")),
    }
}

fn download(url: &str, label: &str) -> Result<Vec<u8>> {
    let mut response = fetch(url)?;
    let total = response.content_length().unwrap_or(0);
    let bar = if ui::is_interactive() && !ui::is_json_mode() {
        let bar = ProgressBar::new(total);
        let template = "  {spinner:.cyan} {msg}  {bar:30.green/dim} {bytes} / {total_bytes}";
        if let Ok(style) = ProgressStyle::with_template(template) {
            bar.set_style(style.progress_chars("█░"));
        }
        bar.set_message(label.to_string());
        Some(bar)
    } else {
        None
    };
    let mut bytes = Vec::with_capacity(total as usize);
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let read = response.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        bytes.extend_from_slice(&chunk[..read]);
        if let Some(bar) = &bar {
            bar.set_position(bytes.len() as u64);
        }
    }
    if let Some(bar) = bar {
        bar.finish_and_clear();
    }
    Ok(bytes)
}

fn expected_checksum(text: &str, asset: &str) -> Option<String> {
    text.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        if name == asset {
            return Some(hash.to_lowercase());
        }
        None
    })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_source_build(path: &Path) -> bool {
    path.components().any(|part| part.as_os_str() == "target")
        && path.components().any(|part| part.as_os_str() == "debug" || part.as_os_str() == "release")
}

fn replace_binary(target: &Path, bytes: &[u8]) -> Result<()> {
    let dir = target.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
    let staged = dir.join(".rever-update");
    let denied = |error: std::io::Error| {
        CliError::new(format!(
            "Could not write to {}: {error}. Reinstall with the install script, or run the update with permission to change that folder.",
            dir.display()
        ))
    };
    fs::write(&staged, bytes).map_err(denied)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&staged, fs::Permissions::from_mode(0o755)).map_err(denied)?;
    }
    if cfg!(target_os = "windows") {
        let old = dir.join("rever.old.exe");
        let _ = fs::remove_file(&old);
        fs::rename(target, &old).map_err(denied)?;
        if let Err(error) = fs::rename(&staged, target) {
            let _ = fs::rename(&old, target);
            return Err(denied(error));
        }
        return Ok(());
    }
    if let Err(error) = fs::rename(&staged, target) {
        let _ = fs::remove_file(&staged);
        return Err(denied(error));
    }
    Ok(())
}

fn clean_old_windows_binary() {
    if !cfg!(target_os = "windows") {
        return;
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        let _ = fs::remove_file(dir.join("rever.old.exe"));
    }
}

pub fn update(version: Option<String>, check: bool) -> Result<()> {
    clean_old_windows_binary();
    let target = std::env::current_exe()?;
    let target = fs::canonicalize(&target).unwrap_or(target);
    let wanted = match version {
        Some(version) => version.trim_start_matches(TAG_PREFIX).trim_start_matches('v').to_string(),
        None => latest_version()?,
    };
    let pinned = wanted != CURRENT && !is_newer(&wanted, CURRENT);
    if wanted == CURRENT || (check && !is_newer(&wanted, CURRENT)) {
        ui::output(&json!({ "current": CURRENT, "latest": wanted, "updated": false }), || {
            ui::success(&format!("rever {CURRENT} is up to date"));
        });
        return Ok(());
    }
    if check {
        ui::output(&json!({ "current": CURRENT, "latest": wanted, "updated": false }), || {
            ui::info(&format!("rever {wanted} is available (you have {CURRENT}). Run `rever update` to install it."));
        });
        return Ok(());
    }
    if is_source_build(&target) {
        return Err(CliError::new(format!(
            "This rever runs from a source build ({}). Pull the latest code and rebuild instead.",
            target.display()
        )));
    }
    let asset = asset_name()?;
    let base = format!("https://github.com/{REPO}/releases/download/{TAG_PREFIX}{wanted}");
    if !ui::is_json_mode() {
        ui::info(&format!("\nUpdating rever {CURRENT} to {wanted}\n"));
    }
    let binary = download(&format!("{base}/{asset}"), &asset)?;
    let checksums = String::from_utf8_lossy(&download(&format!("{base}/checksums.txt"), "checksums.txt")?).to_string();
    let Some(expected) = expected_checksum(&checksums, &asset) else {
        return Err(CliError::new(format!("{asset} is missing from checksums.txt, so the download was not installed.")));
    };
    let actual = hex(&Sha256::digest(&binary));
    if actual != expected {
        return Err(CliError::new("The download does not match its checksum, so it was not installed. Try again."));
    }
    replace_binary(&target, &binary)?;
    ui::output(&json!({ "current": wanted, "previous": CURRENT, "updated": true, "path": target }), || {
        let mut verb = "Updated";
        if pinned {
            verb = "Switched";
        }
        ui::success(&format!("{verb} rever {CURRENT} to {wanted}"));
        ui::dim(&target.display().to_string());
    });
    Ok(())
}
