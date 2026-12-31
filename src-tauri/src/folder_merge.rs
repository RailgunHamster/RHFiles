static PLUGIN: crate::business::Provider =
    crate::business::Provider::new("desktop-files", "rhfiles_desktop_files");
#[tauri::command(async)]
pub fn plan_folder_merge(
    src: String,
    dest: String,
    operation: String,
    operation_id: String,
    app: tauri::AppHandle,
    cancel: tauri::State<'_, crate::types::CancelFlag>,
) -> Result<serde_json::Value, String> {
    let id = operation_id.as_str();
    let _operation = cancel.track_plugin(id)?;
    PLUGIN
        .pin()?
        .task(&app, &cancel, id)
        .call("plan_folder_merge", (src, dest, operation, &operation_id))
}

#[tauri::command(async)]
pub fn remove_empty_merge_folders(
    paths: Vec<String>,
    cancel: tauri::State<'_, crate::types::CancelFlag>,
) -> Result<serde_json::Value, String> {
    let _operation = cancel.begin("merge-cleanup")?;
    PLUGIN.call("remove_empty_merge_folders", (paths,))
}

#[tauri::command(async)]
pub fn ensure_merge_folder(
    path: String,
    cancel: tauri::State<'_, crate::types::CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("merge-undo")?;
    PLUGIN.call("ensure_merge_folder", (path,))
}
