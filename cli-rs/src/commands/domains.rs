use crate::api::Method;
use serde_json::{Value, json};

use crate::api::{self, list, s};
use crate::error::Result;
use crate::project::{Scope, resolve_app_detail};
use crate::ui;

fn find_domain(domains: &[Value], hostname: &str) -> Value {
    let wanted = hostname.to_lowercase();
    match domains.iter().find(|item| s(item, "hostname") == wanted) {
        Some(domain) => domain.clone(),
        None => ui::fail(&format!("{hostname} is not connected to this project. See `rever domains list`.")),
    }
}

pub fn list_domains(scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let domains = list(&detail, "domains");
    let target = &detail["dnsTarget"];
    ui::output(&json!({ "domains": domains, "dnsTarget": target }), || {
        if domains.is_empty() {
            ui::info("No custom domains yet. Add one with `rever domains add <hostname>`.");
        }
        for domain in &domains {
            ui::info(&format!("{} {}", ui::bold(&ui::pad_end(&s(domain, "hostname"), 32)), s(domain, "status")));
            if let Some(error) = domain["error"].as_str()
                && !error.is_empty()
            {
                ui::warn(&format!("  {error}"));
            }
        }
        ui::dim(&format!(
            "\nDNS: CNAME to {}, or for a root domain an A record to {}.",
            s(target, "cname"),
            s(target, "ip")
        ));
    });
    Ok(())
}

pub fn add_domain(hostname: String, scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let target = &detail["dnsTarget"];
    let data = api::send(
        Method::POST,
        &format!("/apps/{}/domains", s(&detail["app"], "id")),
        json!({ "hostname": hostname }),
    )?;
    let domain = &data["domain"];
    ui::output(&json!({ "domain": domain, "dnsTarget": target }), || {
        let name = s(domain, "hostname");
        ui::success(&format!("Added {name}."));
        ui::info(&format!("Create a CNAME record for {name} pointing to {}", s(target, "cname")));
        ui::info(&format!(
            "(for a root domain, an A record pointing to {}), then run `rever domains verify {name}`.",
            s(target, "ip")
        ));
    });
    Ok(())
}

pub fn verify_domain(hostname: String, scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let domain = find_domain(&list(&detail, "domains"), &hostname);
    let result = api::post(&format!("/apps/{}/domains/{}/verify", s(&detail["app"], "id"), s(&domain, "id")))?;
    ui::output(&result, || {
        let verified = &result["domain"];
        ui::success(&format!("{} is {}", s(verified, "hostname"), s(verified, "status").to_lowercase()))
    });
    Ok(())
}

pub fn remove_domain(hostname: String, scope: &Scope) -> Result<()> {
    let detail = resolve_app_detail(scope)?;
    let domain = find_domain(&list(&detail, "domains"), &hostname);
    let result = api::delete(&format!("/apps/{}/domains/{}", s(&detail["app"], "id"), s(&domain, "id")))?;
    ui::output(&result, || ui::success(&format!("Removed {}", s(&domain, "hostname"))));
    Ok(())
}
