static PLUGIN: crate::business::Provider =
    crate::business::Provider::new("desktop-search", "rhfiles_desktop_search");
use crate::types::FileInfo;
#[tauri::command(async)]
pub fn is_everything_available() -> Result<bool, String> {
    PLUGIN
        .pin()?
        .path(rhfiles_plugin_updates::host::runtime_directory(
            "everything",
        ))
        .call("is_everything_available", ())
}

#[tauri::command(async)]
pub fn start_everything() -> Result<String, String> {
    PLUGIN
        .pin()?
        .path(rhfiles_plugin_updates::host::runtime_directory(
            "everything",
        ))
        .call("start_everything", ())
}

#[tauri::command(async)]
pub fn open_everything() -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(rhfiles_plugin_updates::host::runtime_directory(
            "everything",
        ))
        .call("open_everything", ())
}

#[tauri::command(async)]
pub fn quick_search(query: String, max_results: usize) -> Result<Vec<FileInfo>, String> {
    PLUGIN
        .pin()?
        .path(rhfiles_plugin_updates::host::runtime_directory(
            "everything",
        ))
        .call("quick_search", (query, max_results))
}

#[tauri::command(async)]
pub fn search_recursive(
    path: String,
    query: String,
    max_results: usize,
) -> Result<Vec<FileInfo>, String> {
    PLUGIN
        .pin()?
        .path(rhfiles_plugin_updates::host::runtime_directory(
            "everything",
        ))
        .call("search_recursive", (path, query, max_results))
}

#[tauri::command(async)]
pub fn pinyin_aliases(names: Vec<String>) -> Result<Vec<Vec<String>>, String> {
    PLUGIN
        .pin()?
        .path(rhfiles_plugin_updates::host::runtime_directory(
            "everything",
        ))
        .call("pinyin_aliases", (names,))
}
