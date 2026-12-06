//! Thin Tauri adapter delegating Android search/library indexing to the
//! hot-updatable `phone-core` Cordis native plugin (`rhfiles_phone_core`).

use rhfiles_modules::{
    native::{self, Reply},
    seed::Seed,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;

static PHONE_CORE: Seed = Seed::new("phone-core", "rhfiles_phone_core");

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub indexing: bool,
    pub entry_count: u64,
    pub scanned_dirs: u64,
    pub current_dir: String,
    pub last_finished_ms: Option<u64>,
    pub duration_ms: u64,
    pub roots: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
    pub parent: String,
    pub rank: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPage {
    pub entries: Vec<Value>,
    pub total: usize,
    pub total_bytes: u64,
    pub truncated: bool,
}

fn call_core<T: for<'de> Deserialize<'de>>(op: &str, args: Value) -> Result<T, String> {
    let factory = PHONE_CORE.factory()?;
    let bytes = serde_json::to_vec(&args).map_err(|e| e.to_string())?;
    match unsafe { native::call(factory, op, &bytes) } {
        Some(Reply::Json(output)) => serde_json::from_slice(&output).map_err(|e| e.to_string()),
        Some(Reply::Error(err)) => Err(err),
        _ => Err(format!("phone-core plugin did not handle {op}")),
    }
}

pub fn open_disk(path: PathBuf) -> Option<usize> {
    let value: Value = call_core("index_open", json!({ "path": path })).ok()?;
    value["entries"].as_u64().map(|n| n as usize)
}

#[tauri::command]
pub async fn index_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    roots: Option<Vec<String>>,
) -> Result<IndexStatus, String> {
    let store_path = crate::app_data_dir(&app).join("index.bin");
    tauri::async_runtime::spawn_blocking(move || {
        call_core("index_start", json!({ "roots": roots, "storePath": store_path }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn index_stop() -> Result<IndexStatus, String> {
    tauri::async_runtime::spawn_blocking(|| call_core("index_stop", json!({})))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn index_clear<R: tauri::Runtime>(app: tauri::AppHandle<R>) -> Result<IndexStatus, String> {
    let store_path = crate::app_data_dir(&app).join("index.bin");
    tauri::async_runtime::spawn_blocking(move || {
        call_core("index_clear", json!({ "storePath": store_path }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn index_status() -> Result<IndexStatus, String> {
    tauri::async_runtime::spawn_blocking(|| call_core("index_status", json!({})))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn search_files(
    query: String,
    limit: Option<usize>,
    directories_only: Option<bool>,
) -> Result<Vec<SearchHit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        call_core(
            "search_files",
            json!({ "query": query, "limit": limit, "directoriesOnly": directories_only }),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn browse_library(
    category: String,
    root: String,
    show_hidden: Option<bool>,
    limit: Option<usize>,
) -> Result<LibraryPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        call_core(
            "browse_library",
            json!({ "category": category, "root": root, "showHidden": show_hidden, "limit": limit }),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn browse_library_folders(
    category: String,
    root: String,
    show_hidden: Option<bool>,
    limit: Option<usize>,
    folder: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        call_core(
            "browse_library_folders",
            json!({ "category": category, "root": root, "showHidden": show_hidden, "limit": limit, "folder": folder }),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
