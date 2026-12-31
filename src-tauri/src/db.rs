use crate::types::*;
use std::collections::HashMap;

static PLUGIN: crate::business::Provider =
    crate::business::Provider::new("desktop-preferences", "rhfiles_desktop_preferences");
pub fn get_db() -> Result<rusqlite::Connection, String> {
    let dir = crate::profile::data_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let db_path = dir.join("rhfiles.db");
    open_db(&db_path)
}

use rhfiles_desktop_contract::schema::open_db;

#[tauri::command(async)]
pub fn db_save_tags(path: String, tags: Vec<String>) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_save_tags", (path, tags))
}

#[tauri::command(async)]
pub fn db_load_tags(path: String) -> Result<Vec<String>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_load_tags", (path,))
}

#[tauri::command(async)]
pub fn db_load_all_tags() -> Result<HashMap<String, Vec<String>>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_load_all_tags", ())
}

#[tauri::command(async)]
pub fn db_save_layout(path: String, layout: String) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_save_layout", (path, layout))
}

#[tauri::command(async)]
pub fn db_load_layout(path: String) -> Result<Option<String>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_load_layout", (path,))
}

#[tauri::command(async)]
pub fn db_save_pinned(paths: Vec<(String, String)>) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_save_pinned", (paths,))
}

#[tauri::command(async)]
pub fn db_load_pinned() -> Result<Vec<(String, String)>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_load_pinned", ())
}

#[tauri::command(async)]
pub fn db_rename_pinned(path: String, name: String) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_rename_pinned", (path, name))
}

#[tauri::command(async)]
pub fn db_save_network_favorite(
    protocol: String,
    host: String,
    port: i32,
    path: String,
    username: String,
    display_name: String,
) -> Result<i64, String> {
    PLUGIN.pin()?.path(Some(crate::profile::data_dir()?)).call(
        "db_save_network_favorite",
        (protocol, host, port, path, username, display_name),
    )
}

#[tauri::command(async)]
pub fn db_load_network_favorites() -> Result<Vec<NetworkFavorite>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_load_network_favorites", ())
}

#[tauri::command(async)]
pub fn db_delete_network_favorite(id: i64) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_delete_network_favorite", (id,))
}

#[tauri::command(async)]
pub fn db_add_recent(path: String, name: String, is_dir: bool, ext: String) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_add_recent", (path, name, is_dir, ext))
}

#[tauri::command(async)]
pub fn db_load_recent(mode: String, limit: i32) -> Result<Vec<RecentItem>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_load_recent", (mode, limit))
}

#[tauri::command(async)]
pub fn db_remove_recent(path: String) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_remove_recent", (path,))
}

#[tauri::command(async)]
pub fn db_clear_recent() -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_clear_recent", ())
}

#[tauri::command(async)]
pub fn db_export_all() -> Result<HashMap<String, String>, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_export_all", ())
}

#[tauri::command(async)]
pub fn db_import_all(
    tags_json: String,
    layouts_json: String,
    pinned_json: String,
    network_favorites_json: String,
) -> Result<(), String> {
    PLUGIN.pin()?.path(Some(crate::profile::data_dir()?)).call(
        "db_import_all",
        (tags_json, layouts_json, pinned_json, network_favorites_json),
    )
}

#[tauri::command(async)]
pub fn db_clear_all() -> Result<(), String> {
    crate::config_sync::reset()?;
    PLUGIN
        .pin()?
        .path(Some(crate::profile::data_dir()?))
        .call("db_clear_all", ())
}
#[tauri::command]
pub async fn cleanup_stale_windows(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let open_labels: Vec<String> = app.webview_windows().keys().cloned().collect();
    let conn = get_db()?;
    let mut stmt = conn
        .prepare("SELECT window_id FROM window_states")
        .map_err(|e| e.to_string())?;
    let rows: Vec<String> = stmt
        .query_map([], |row| row.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    for window_id in rows {
        if !open_labels.contains(&window_id) {
            conn.execute(
                "DELETE FROM window_states WHERE window_id = ?1",
                rusqlite::params![window_id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
