use std::path::Path;

use reqwest::Method;
use reqwest::blocking::multipart::{Form, Part};
use serde_json::{Value, json};

use crate::api::{self, Body, list, num, query, s};
use crate::commands::db::pick_named;
use crate::error::{CliError, Result};
use crate::project::{Scope, resolve_project};
use crate::ui;

struct Found {
    project_id: String,
    bucket: Value,
    limit_bytes: Value,
}

fn find_bucket(scope: &Scope, name: Option<String>) -> Result<Found> {
    let project = resolve_project(scope)?;
    let project_id = s(&project, "id");
    let data = api::get_in("/storage/buckets", &project_id)?;
    let bucket = pick_named(list(&data, "buckets"), name, "bucket", "--bucket", "rever storage create");
    Ok(Found { project_id, bucket, limit_bytes: data["limitBytes"].clone() })
}

pub fn list_buckets(scope: &Scope) -> Result<()> {
    let project = resolve_project(scope)?;
    let data = api::get_in("/storage/buckets", &s(&project, "id"))?;
    ui::output(&data, || {
        let buckets = list(&data, "buckets");
        ui::info(&format!("{} / {} buckets on your plan", s(&data, "used"), s(&data, "limit")));
        if buckets.is_empty() {
            ui::info("No buckets.");
            return;
        }
        for bucket in &buckets {
            ui::info(&format!(
                "{} {} / {}  {}",
                ui::pad_end(&s(bucket, "name"), 32),
                ui::format_bytes(num(bucket, "sizeBytes")),
                ui::format_bytes(num(&data, "limitBytes")),
                ui::faint(access_label(bucket))
            ));
        }
    });
    Ok(())
}

fn list_objects(project_id: &str, bucket_id: &str, prefix: &str) -> Result<Value> {
    api::get_in(&format!("/storage/buckets/{bucket_id}/objects?{}", query(&[("prefix", prefix)])), project_id)
}

fn access_label(bucket: &Value) -> &'static str {
    if bucket["public"].as_bool().unwrap_or(false) {
        return "Public";
    }
    "Private"
}

fn print_credentials(bucket: &Value) {
    let s3 = &bucket["s3"];
    ui::info(&format!("{} {}", ui::bold(&s(bucket, "name")), ui::faint(&format!("({})", s(bucket, "minioName")))));
    ui::info(&format!("Access:            {}", access_label(bucket)));
    if bucket["public"].as_bool().unwrap_or(false) {
        ui::info(&format!("Public URL:        {}/<key>", s(bucket, "baseUrl")));
    }
    ui::info(&format!("S3 endpoint:       {}", s(s3, "endpoint")));
    ui::info(&format!("Region:            {}", s(s3, "region")));
    ui::info(&format!("Bucket:            {}", s(s3, "bucket")));
    ui::info(&format!("Access key ID:     {}", s(s3, "accessKeyId")));
    ui::info(&format!("Secret access key: {}", s(s3, "secretAccessKey")));
    ui::dim("Use path-style addressing (forcePathStyle: true).");
}

pub fn storage_info(scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let data = list_objects(&found.project_id, &s(&found.bucket, "id"), "")?;
    let detail = &data["bucket"];
    let used_bytes = found.bucket["sizeBytes"].clone();
    ui::output(&json!({ "bucket": detail, "usedBytes": used_bytes, "limitBytes": found.limit_bytes }), || {
        print_credentials(detail);
        ui::info(&format!(
            "Used: {} of {}",
            ui::format_bytes(used_bytes.as_f64().unwrap_or(0.0)),
            ui::format_bytes(found.limit_bytes.as_f64().unwrap_or(0.0))
        ));
    });
    Ok(())
}

pub fn create_storage(name: String, scope: &Scope) -> Result<()> {
    let project = resolve_project(scope)?;
    let data =
        api::call(Method::POST, "/storage/buckets", Body::Json(json!({ "name": name })), Some(&s(&project, "id")))?;
    let bucket = &data["bucket"];
    ui::output(&json!({ "bucket": bucket }), || {
        ui::success("Bucket created");
        print_credentials(bucket);
    });
    Ok(())
}

pub fn rotate_storage_keys(scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let result = api::call(
        Method::POST,
        &format!("/storage/buckets/{}/rotate-keys", s(&found.bucket, "id")),
        Body::Empty,
        Some(&found.project_id),
    )?;
    ui::output(&result, || {
        ui::success("Keys rotated. The old keys no longer work.");
        print_credentials(&result["bucket"]);
    });
    Ok(())
}

pub fn set_storage_access(public: bool, scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let result = api::call(
        Method::PATCH,
        &format!("/storage/buckets/{}", s(&found.bucket, "id")),
        Body::Json(json!({ "public": public })),
        Some(&found.project_id),
    )?;
    ui::output(&result, || {
        if public {
            ui::success("Bucket is now public. Anyone with a file URL can read it.");
            return;
        }
        ui::success("Bucket is now private. Use the S3 keys or expiring links from `rever storage ls`.");
    });
    Ok(())
}

pub fn list_storage(prefix: Option<String>, scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let data = list_objects(&found.project_id, &s(&found.bucket, "id"), prefix.as_deref().unwrap_or(""))?;
    let objects = list(&data, "objects");
    ui::output(&json!({ "objects": objects }), || {
        if objects.is_empty() {
            ui::info("No files.");
            return;
        }
        for object in &objects {
            if object["isFolder"].as_bool().unwrap_or(false) {
                ui::info(&ui::bold(&s(object, "key")));
                continue;
            }
            ui::info(&format!(
                "{} {}  {}",
                ui::pad_end(&s(object, "key"), 48),
                ui::pad_start(&ui::format_bytes(num(object, "size")), 10),
                ui::faint(&s(object, "url"))
            ));
        }
    });
    Ok(())
}

pub fn upload_storage(files: Vec<String>, prefix: Option<String>, scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let mut uploaded: Vec<Value> = Vec::new();
    for file in files {
        let bytes = std::fs::read(&file).map_err(|error| CliError::new(format!("Could not read {file}: {error}")))?;
        let name = Path::new(&file).file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_default();
        let mut form =
            Form::new().part("file", Part::bytes(bytes).file_name(name).mime_str("application/octet-stream")?);
        if let Some(prefix) = &prefix
            && !prefix.is_empty()
        {
            form = form.text("prefix", prefix.clone());
        }
        let result = api::call(
            Method::POST,
            &format!("/storage/buckets/{}/objects", s(&found.bucket, "id")),
            Body::Form(form),
            Some(&found.project_id),
        )?;
        ui::success(&format!("Uploaded {}: {}", s(&result, "key"), s(&result, "url")));
        uploaded.push(result);
    }
    ui::output(&json!({ "uploaded": uploaded }), || {});
    Ok(())
}

pub fn download_storage(key: String, destination: Option<String>, scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let parent = match key.rfind('/') {
        Some(index) => &key[..=index],
        None => "",
    };
    let data = list_objects(&found.project_id, &s(&found.bucket, "id"), parent)?;
    let object = list(&data, "objects")
        .into_iter()
        .find(|object| s(object, "key") == key && !object["isFolder"].as_bool().unwrap_or(false))
        .ok_or_else(|| CliError::new(format!("No file named {key}.")))?;
    let url = s(&object, "url");
    let response = api::client().get(url).send().map_err(|_| CliError::new(format!("Could not download {key}.")))?;
    if !response.status().is_success() {
        ui::fail(&format!("Could not download {key} (status {}).", response.status().as_u16()));
    }
    let target = destination.unwrap_or_else(|| {
        Path::new(&key).file_name().map(|name| name.to_string_lossy().to_string()).unwrap_or_else(|| key.clone())
    });
    std::fs::write(&target, response.bytes()?)?;
    ui::output(&json!({ "key": key, "path": target }), || ui::success(&format!("Saved {key} to {target}")));
    Ok(())
}

pub fn remove_storage_object(key: String, scope: &Scope, name: Option<String>) -> Result<()> {
    let found = find_bucket(scope, name)?;
    let result = api::call(
        Method::DELETE,
        &format!("/storage/buckets/{}/objects?{}", s(&found.bucket, "id"), query(&[("key", &key)])),
        Body::Empty,
        Some(&found.project_id),
    )?;
    ui::output(&result, || ui::success(&format!("Deleted {key}")));
    Ok(())
}

pub fn delete_storage(scope: &Scope, name: Option<String>, yes: bool) -> Result<()> {
    let found = find_bucket(scope, name)?;
    ui::confirmed(yes, &format!("Deleting bucket {} removes every file in it.", s(&found.bucket, "name")));
    let result = api::call(
        Method::DELETE,
        &format!("/storage/buckets/{}", s(&found.bucket, "id")),
        Body::Empty,
        Some(&found.project_id),
    )?;
    ui::output(&result, || ui::success("Bucket deleted"));
    Ok(())
}
