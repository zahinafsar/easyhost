use crate::api::Method;
use serde_json::json;

use crate::api::{self, list, num, s};
use crate::error::Result;
use crate::ui;

pub fn show_billing() -> Result<()> {
    let overview = api::get("/billing")?;
    ui::output(&overview, || {
        let plan = &overview["plan"];
        let subscription = &overview["subscription"];
        ui::info(&format!("{}     {} (${}/mo)", ui::bold("Plan"), s(plan, "name"), s(plan, "price")));
        if subscription.is_object() {
            ui::info(&format!(
                "{}   {}",
                ui::bold("Status"),
                s(subscription, "status").to_lowercase().replacen('_', " ", 1)
            ));
        }
        if let Some(renews) = subscription["renewsAt"].as_str() {
            ui::info(&format!("{}   {}", ui::bold("Renews"), renews.get(..10).unwrap_or(renews)));
        }
        ui::info(&format!("{}   {}", ui::bold("Tokens"), s(&overview, "tokenBalance")));
        let projects = list(&overview, "projects");
        ui::info(&format!("{} {} / {}", ui::bold("Projects"), projects.len(), s(plan, "projects")));
        for project in &projects {
            let usage = &project["usage"];
            let mut paused = String::new();
            if !project["allowed"].as_bool().unwrap_or(false) {
                paused = ui::red(" paused");
            }
            ui::info(&format!(
                "  {} apps {}/{}  db {}/{}  storage {}/{}{paused}",
                ui::pad_end(&s(project, "slug"), 40),
                s(usage, "apps"),
                s(plan, "apps"),
                ui::format_bytes(num(usage, "dbBytes")),
                ui::format_bytes(num(plan, "dbBytes")),
                ui::format_bytes(num(usage, "storageBytes")),
                ui::format_bytes(num(plan, "storageBytes"))
            ));
        }
        if s(plan, "id") == "FREE" {
            let pro = &overview["plans"]["pro"];
            ui::info(&format!(
                "Upgrade to Pro (${}/mo, {} projects) with `rever billing upgrade`.",
                s(pro, "price"),
                s(pro, "projects")
            ));
        }
    });
    Ok(())
}

pub fn upgrade_billing() -> Result<()> {
    let data = api::post("/billing/checkout")?;
    let url = s(&data, "url");
    ui::output(&json!({ "url": url }), || ui::info(&format!("Finish checkout in your browser: {url}")));
    Ok(())
}

pub fn buy_tokens(amount: String) -> Result<()> {
    let Ok(tokens) = amount.trim().parse::<i64>() else {
        ui::fail("Tokens must be a whole number");
    };
    let data = api::send(Method::POST, "/tokens/checkout", json!({ "tokens": tokens }))?;
    let url = s(&data, "url");
    ui::output(&json!({ "url": url, "purchaseId": data["purchaseId"] }), || {
        ui::info(&format!("Finish checkout in your browser: {url}"))
    });
    Ok(())
}

pub fn cancel_billing() -> Result<()> {
    let result = api::post("/billing/cancel")?;
    ui::output(&result, || ui::info("Pro is cancelled and stays active until the end of the billing period."));
    Ok(())
}

pub fn resume_billing() -> Result<()> {
    let result = api::post("/billing/resume")?;
    ui::output(&result, || ui::info("Pro is active again and will renew."));
    Ok(())
}

pub fn billing_portal() -> Result<()> {
    let data = api::get("/billing/portal")?;
    let url = s(&data, "url");
    ui::output(&json!({ "url": url }), || ui::info(&format!("Manage billing: {url}")));
    Ok(())
}
