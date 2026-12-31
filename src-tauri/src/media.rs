use crate::types::CancelFlag;
use std::path::Path;
use tauri::Manager;
static PLUGIN: crate::business::Provider =
    crate::business::Provider::new("desktop-media", "rhfiles_desktop_media");
fn provider(app: &tauri::AppHandle) -> Result<crate::business::Call<'static>, String> {
    Ok(PLUGIN.pin()?.path(
        rhfiles_plugin_updates::host::runtime_directory("ffmpeg")
            .or_else(|| app.path().resource_dir().ok()),
    ))
}
pub fn generate_video_thumbnail_bytes(
    app: &tauri::AppHandle,
    configured_path: Option<&str>,
    video: &Path,
    size: u32,
) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(generate_video_thumbnail(app, configured_path, video, size)?)
        .map_err(|e| e.to_string())
}
pub fn generate_video_thumbnail(
    app: &tauri::AppHandle,
    configured_path: Option<&str>,
    video: &Path,
    size: u32,
) -> Result<String, String> {
    provider(app)?.call("thumbnail", (configured_path, video, size))
}
#[tauri::command(async)]
pub fn detect_ffmpeg(
    app: tauri::AppHandle,
    configured_path: Option<String>,
) -> Result<serde_json::Value, String> {
    provider(&app)?.call("detect_ffmpeg", configured_path)
}
#[tauri::command(async)]
pub fn convert_media(
    app: tauri::AppHandle,
    cancel: tauri::State<'_, CancelFlag>,
    options: serde_json::Value,
    configured_ffmpeg_path: Option<String>,
    operation_id: String,
) -> Result<String, String> {
    let _lease = cancel.track_plugin(&operation_id)?;
    provider(&app)?.task(&app, &cancel, &operation_id).call(
        "convert_media",
        (options, configured_ffmpeg_path, &operation_id),
    )
}
