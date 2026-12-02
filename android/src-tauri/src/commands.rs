//! Blocking filesystem work stays off Android's UI/IPC thread. The synchronous
//! implementation remains directly testable, while the shipping handlers await
//! Tauri's blocking pool. No task percentages are invented by the frontend.
use crate::{device, fs_ops, thumbnail};
#[tauri::command]
pub fn device_group_qr(uri:String)->Result<Option<String>,String>{
    if uri.len()>360000||!(uri.starts_with("rhfiles-group-request:v1:")||uri.starts_with("rhfiles-group-approval:v1:")){return Err("设备组信息无效".into());}
    Ok(qrcode::QrCode::with_error_correction_level(uri.as_bytes(),qrcode::EcLevel::L).ok().map(|q|q.render::<qrcode::render::svg::Color>().min_dimensions(280,280).build()))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_dir(path: String) -> Result<fs_ops::DirListing, String> {
    blocking(move || fs_ops::list_dir(path)).await
}

#[tauri::command]
pub async fn list_dir_batch(path: String) -> Result<tauri::ipc::Response, String> {
    use rhfiles_modules::directory::{Batch, Row};
    blocking(move || {
        let mut listing = fs_ops::list_dir(path)?;
        let mut batch = Batch::default();
        for file in std::mem::take(&mut listing.entries) {
            let flags = u32::from(file.is_dir) | u32::from(file.hidden) << 1 | u32::from(file.is_symlink) << 4;
            let row = Row { flags, mode: file.mode.unwrap_or(u32::MAX), size: file.size,
                modified_ms: file.modified_ms.and_then(|ms| ms.try_into().ok()).unwrap_or(i64::MIN),
                created_ms: i64::MIN, folder_size: u64::MAX, ..Row::default() };
            batch.push(row, [&file.name, &file.path, file.kind, "", "", ""])?;
        }
        let metadata = serde_json::to_vec(&listing).map_err(|err| err.to_string())?;
        Ok(tauri::ipc::Response::new(batch.finish(&metadata)?))
    }).await
}
#[tauri::command]
pub async fn copy_entries(sources: Vec<String>, destination: String) -> Result<fs_ops::TransferReport, String> {
    blocking(move || fs_ops::copy_entries(sources, destination)).await
}
#[tauri::command]
pub async fn move_entries(sources: Vec<String>, destination: String) -> Result<fs_ops::TransferReport, String> {
    blocking(move || fs_ops::move_entries(sources, destination)).await
}
#[tauri::command]
pub async fn delete_entries(paths: Vec<String>, permanent: bool) -> Result<fs_ops::DeleteReport, String> {
    blocking(move || fs_ops::delete_entries(paths, permanent)).await
}
#[tauri::command]
pub async fn read_text_preview(path: String, max_bytes: Option<u64>) -> Result<fs_ops::TextPreview, String> {
    blocking(move || fs_ops::read_text_preview(path, max_bytes)).await
}
#[tauri::command]
pub async fn file_hash(path: String, algorithm: Option<String>) -> Result<String, String> {
    blocking(move || fs_ops::file_hash(path, algorithm)).await
}
#[tauri::command]
pub async fn read_thumbnail(path: String, max_edge: Option<u32>) -> Result<thumbnail::Thumbnail, String> {
    blocking(move || thumbnail::read_thumbnail(path, max_edge)).await
}
#[tauri::command]
pub async fn scan_storage_sizes(root: String, max_entries: Option<u64>) -> Result<device::StorageSizeReport, String> {
    blocking(move || device::scan_storage_sizes(root, max_entries)).await
}
