use reqwest::Method;
use serde_json::json;

use crate::api::{self, list, num, s};
use crate::error::Result;
use crate::ui;

fn limit_text(value: &serde_json::Value) -> String {
    if value.is_null() {
        return "unlimited".to_string();
    }
    value.to_string()
}

pub fn show_billing() -> Result<()> {
    let overview = api::get("/billing")?;
    ui::output(&overview, || {
        let plan = &overview["plan"];
        let subscription = &overview["subscription"];
        let usage = &overview["usage"];
        ui::info(&format!("{}      {} (${}/mo)", ui::bold("Plan"), s(plan, "name"), s(plan, "price")));
        if subscription.is_object() {
            ui::info(&format!(
                "{}    {}",
                ui::bold("Status"),
                s(subscription, "status").to_lowercase().replacen('_', " ", 1)
            ));
        }
        if let Some(renews) = subscription["renewsAt"].as_str() {
            ui::info(&format!("{}    {}", ui::bold("Renews"), renews.get(..10).unwrap_or(renews)));
        }
        ui::info(&format!("{}    {}", ui::bold("Tokens"), s(&overview, "tokenBalance")));
        ui::info(&format!("{}      {} / {}", ui::bold("Apps"), s(usage, "apps"), s(plan, "apps")));
        ui::info(&format!("{} {} / {}", ui::bold("Databases"), s(usage, "databases"), s(plan, "databases")));
        ui::info(&format!("{}   {} / {}", ui::bold("Buckets"), s(usage, "buckets"), s(plan, "buckets")));
        ui::info(&format!(
            "{}    {} / {} min this month",
            ui::bold("Builds"),
            s(usage, "buildMinutes"),
            limit_text(&plan["buildMinutesPerMonth"])
        ));
        ui::info(&format!(
            "{}    {} per database, {} per bucket",
            ui::bold("Limits"),
            ui::format_bytes(num(plan, "dbBytes")),
            ui::format_bytes(num(plan, "storageBytes"))
        ));
        let projects = list(&overview, "projects");
        if !projects.is_empty() {
            ui::info(&ui::bold("Projects"));
        }
        for project in &projects {
            let usage = &project["usage"];
            ui::info(&format!(
                "  {} apps {}  databases {} ({})  buckets {} ({})",
                ui::pad_end(&s(project, "slug"), 40),
                s(usage, "apps"),
                s(usage, "databases"),
                ui::format_bytes(num(usage, "dbBytes")),
                s(usage, "buckets"),
                ui::format_bytes(num(usage, "storageBytes"))
            ));
        }
        let pro = &overview["plans"]["pro"];
        let enterprise = &overview["plans"]["enterprise"];
        if s(plan, "id") == "FREE" {
            ui::info(&format!(
                "Upgrade with `rever billing upgrade pro` (${}/mo, {} apps) or `rever billing upgrade enterprise` (${}/mo, {} apps).",
                s(pro, "price"),
                s(pro, "apps"),
                s(enterprise, "price"),
                s(enterprise, "apps")
            ));
        }
        if s(plan, "id") == "PRO" {
            ui::info(&format!(
                "Switch to Enterprise (${}/mo, {} apps) with `rever billing change enterprise`.",
                s(enterprise, "price"),
                s(enterprise, "apps")
            ));
        }
    });
    Ok(())
}

pub fn upgrade_billing(plan: &str) -> Result<()> {
    let data = api::send(Method::POST, "/billing/checkout", json!({ "plan": plan }))?;
    let url = s(&data, "url");
    ui::output(&json!({ "url": url }), || ui::info(&format!("Finish checkout in your browser: {url}")));
    Ok(())
}

pub fn change_plan(plan: &str) -> Result<()> {
    let result = api::send(Method::POST, "/billing/change", json!({ "plan": plan }))?;
    ui::output(&result, || ui::success("Plan switched. The new limits apply now."));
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
    ui::output(&result, || ui::info("The subscription is cancelled and stays active until the end of the billing period."));
    Ok(())
}

pub fn resume_billing() -> Result<()> {
    let result = api::post("/billing/resume")?;
    ui::output(&result, || ui::info("The subscription is active again and will renew."));
    Ok(())
}

pub fn billing_portal() -> Result<()> {
    let data = api::get("/billing/portal")?;
    let url = s(&data, "url");
    ui::output(&json!({ "url": url }), || ui::info(&format!("Manage billing: {url}")));
    Ok(())
}
