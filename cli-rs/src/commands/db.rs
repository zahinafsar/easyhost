use crate::api::Method;
use serde_json::{Value, json};

use crate::api::{self, Body, encode_component, list, num, query, s};
use crate::error::{CliError, Result};
use crate::project::{Scope, resolve_project};
use crate::ui;

fn find_database(scope: &Scope) -> Result<(String, Value)> {
    let project = resolve_project(scope)?;
    let project_id = s(&project, "id");
    let Some(database) = list(&api::get_in("/databases", &project_id)?, "databases").first().cloned() else {
        ui::fail("This project has no database yet. Create it with `rever db create <name>`.");
    };
    Ok((project_id, database))
}

pub fn database_info(scope: &Scope) -> Result<()> {
    let (project_id, database) = find_database(scope)?;
    let detail = api::get_in(&format!("/databases/{}", s(&database, "id")), &project_id)?;
    ui::output(&detail, || {
        let info = &detail["database"];
        ui::info(&format!(
            "{} {}",
            ui::bold(&s(info, "name")),
            ui::faint(&format!(
                "({}, {} of {} used)",
                s(info, "dbName"),
                ui::format_bytes(num(info, "sizeBytes")),
                ui::format_bytes(num(info, "limitBytes"))
            ))
        ));
        if info["blocked"].as_bool().unwrap_or(false) {
            ui::warn(
                "Blocked: the database is over its size limit. Truncate or drop tables in the dashboard to free space.",
            );
        }
        ui::info(&format!("DATABASE_URL:        {}", s(info, "connectionString")));
        ui::info(&format!("DIRECT_URL:          {}", s(info, "directConnectionString")));
        ui::info(&format!("SHADOW_DATABASE_URL: {}", s(info, "shadowConnectionString")));
        let tables = list(&detail, "tables");
        ui::info(&format!("Tables: {}", tables.len()));
        for item in &tables {
            ui::info(&format!("  {}", s(item, "name")));
        }
    });
    Ok(())
}

pub fn create_database(name: String, scope: &Scope) -> Result<()> {
    let project = resolve_project(scope)?;
    let data = api::call(Method::POST, "/databases", Body::Json(json!({ "name": name })), Some(&s(&project, "id")))?;
    let database = &data["database"];
    ui::output(&json!({ "database": database }), || {
        ui::success(&format!(
            "Database {} created. Run `rever db info` for the connection string.",
            s(database, "name")
        ))
    });
    Ok(())
}

pub fn query_database(sql: Option<String>, file: Option<String>, scope: &Scope) -> Result<()> {
    let mut text = sql.unwrap_or_default();
    if let Some(file) = file {
        text =
            std::fs::read_to_string(&file).map_err(|error| CliError::new(format!("Could not read {file}: {error}")))?;
    }
    if text.is_empty() {
        ui::fail("Pass the SQL as an argument or with --file <file.sql>.");
    }
    let (project_id, database) = find_database(scope)?;
    let data = api::call(
        Method::POST,
        &format!("/databases/{}/query", s(&database, "id")),
        Body::Json(json!({ "sql": text })),
        Some(&project_id),
    )?;
    let result = &data["result"];
    ui::output(&json!({ "result": result }), || {
        if !list(result, "columns").is_empty() {
            ui::table(&list(result, "rows"));
        }
        let count = result["rowCount"].as_i64().unwrap_or(0);
        ui::dim(&format!("{} {count}", s(result, "command")));
        if result["truncated"].as_bool().unwrap_or(false) {
            ui::warn("Output truncated.");
        }
    });
    Ok(())
}

pub fn table_rows(table: String, page: String, scope: &Scope) -> Result<()> {
    let (project_id, database) = find_database(scope)?;
    let data = api::get_in(
        &format!(
            "/databases/{}/tables/{}/rows?{}",
            s(&database, "id"),
            encode_component(&table),
            query(&[("page", &page)])
        ),
        &project_id,
    )?;
    ui::output(&data, || {
        ui::table(&list(&data, "rows"));
        ui::dim(&format!("Page {}, {} rows total", s(&data, "page"), s(&data, "total")));
    });
    Ok(())
}

pub fn reset_database_password(scope: &Scope) -> Result<()> {
    let (project_id, database) = find_database(scope)?;
    let result = api::call(
        Method::POST,
        &format!("/databases/{}/reset-password", s(&database, "id")),
        Body::Empty,
        Some(&project_id),
    )?;
    ui::output(&result, || {
        ui::success("Password rotated. Update DATABASE_URL in your env and redeploy.");
        ui::info(&s(&result, "connectionString"));
    });
    Ok(())
}

pub fn delete_database(scope: &Scope, yes: bool) -> Result<()> {
    let (project_id, database) = find_database(scope)?;
    ui::confirmed(yes, &format!("Deleting database {} removes all of its data.", s(&database, "name")));
    let result =
        api::call(Method::DELETE, &format!("/databases/{}", s(&database, "id")), Body::Empty, Some(&project_id))?;
    ui::output(&result, || ui::success("Database deleted"));
    Ok(())
}
