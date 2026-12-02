//! Blocking filesystem work stays off Android's UI/IPC thread. The synchronous
//! implementation remains directly testable, while the shipping handlers await
//! Tauri's blocking pool. No task percentages are invented by the frontend.
use crate::device;
macro_rules! file_commands {
    ($($name:ident),+ $(,)?) => {$(
        #[tauri::command]
        pub async fn $name(request:tauri::ipc::Request<'_>)->Result<tauri::ipc::Response,String>{
            let tauri::ipc::InvokeBody::Json(value)=request.body() else {return Err("Expected JSON arguments".into())};
            let bytes=serde_json::to_vec(value).map_err(|e|e.to_string())?;
            blocking(move || file_command(stringify!($name),&bytes)).await
        }
    )+}
}
file_commands!(
    list_dir,
    list_dir_batch,
    create_file,
    create_directory,
    rename_entry,
    entry_exists,
    copy_entries,
    move_entries,
    delete_entries,
    file_hash,
    read_text_preview,
    read_thumbnail
);

fn file_command(name: &str, bytes: &[u8]) -> Result<tauri::ipc::Response, String> {
    use rhfiles_modules::{
        native::{self, Reply},
        seed::Seed,
    };
    static FILES: Seed = Seed::new("phone-files", "rhfiles_phone_files");
    let input = rhfiles_module_abi::PhoneFilesV1 {
        arguments: bytes.into(),
        encode: Some(rhfiles_modules::directory::encode_into),
        log: Some(file_log),
    };
    match unsafe { native::call_record(FILES.factory()?, name, &input) } {
        Some(Reply::Json(bytes)) => Ok(tauri::ipc::Response::new(
            tauri::ipc::InvokeResponseBody::Json(
                String::from_utf8(bytes).map_err(|e| e.to_string())?,
            ),
        )),
        Some(Reply::Binary(bytes)) => Ok(tauri::ipc::Response::new(bytes)),
        Some(Reply::Error(error)) => Err(error),
        None => Err(format!("File plugin did not handle {name}")),
    }
}
unsafe extern "C" fn file_log(
    level: u32,
    scope: rhfiles_module_abi::Bytes,
    message: rhfiles_module_abi::Bytes,
) {
    let scope = scope
        .view()
        .and_then(|s| std::str::from_utf8(s).ok())
        .unwrap_or("fs");
    if let Some(message) = message.view().and_then(|s| std::str::from_utf8(s).ok()) {
        crate::log::record(
            match level {
                1 => "warn",
                2 => "error",
                _ => "info",
            },
            scope,
            message,
        );
    }
}
#[tauri::command]
pub fn device_group_qr(uri: String) -> Result<Option<String>, String> {
    if uri.len() > 360000
        || !(uri.starts_with("rhfiles-group-request:v1:")
            || uri.starts_with("rhfiles-group-approval:v1:"))
    {
        return Err("设备组信息无效".into());
    }
    Ok(
        qrcode::QrCode::with_error_correction_level(uri.as_bytes(), qrcode::EcLevel::L)
            .ok()
            .map(|q| {
                q.render::<qrcode::render::svg::Color>()
                    .min_dimensions(280, 280)
                    .build()
            }),
    )
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn scan_storage_sizes(
    root: String,
    max_entries: Option<u64>,
) -> Result<device::StorageSizeReport, String> {
    blocking(move || device::scan_storage_sizes(root, max_entries)).await
}
