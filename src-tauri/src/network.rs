static PLUGIN: crate::business::Provider =
    crate::business::Provider::new("desktop-protocols", "rhfiles_desktop_protocols");
use crate::types::*;
#[tauri::command(async)]
pub fn ftp_list(
    host: String,
    path: String,
    user: String,
    pass: String,
) -> Result<Vec<FileInfo>, String> {
    PLUGIN.call("ftp_list", (host, path, user, pass))
}

#[tauri::command(async)]
pub fn ftp_download(
    host: String,
    remote_path: String,
    local_path: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("ftp-download")?;
    PLUGIN.call("ftp_download", (host, remote_path, local_path, user, pass))
}

#[tauri::command(async)]
pub fn ftp_upload(
    host: String,
    local_path: String,
    remote_dir: String,
    remote_name: Option<String>,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("ftp-upload")?;
    PLUGIN.call(
        "ftp_upload",
        (host, local_path, remote_dir, remote_name, user, pass),
    )
}

#[tauri::command(async)]
pub fn ftp_delete(
    host: String,
    remote_path: String,
    is_dir: bool,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("ftp-delete")?;
    PLUGIN.call("ftp_delete", (host, remote_path, is_dir, user, pass))
}

#[tauri::command(async)]
pub fn ftp_mkdir(
    host: String,
    remote_path: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("ftp-mkdir")?;
    PLUGIN.call("ftp_mkdir", (host, remote_path, user, pass))
}

#[tauri::command(async)]
pub fn ftp_rename(
    host: String,
    old_path: String,
    new_name: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("ftp-rename")?;
    PLUGIN.call("ftp_rename", (host, old_path, new_name, user, pass))
}

#[tauri::command(async)]
pub fn sftp_list(
    host: String,
    port: u16,
    path: String,
    user: String,
    pass: String,
) -> Result<Vec<FileInfo>, String> {
    PLUGIN.call("sftp_list", (host, port, path, user, pass))
}

#[tauri::command(async)]
pub fn sftp_download(
    host: String,
    port: u16,
    remote_path: String,
    local_path: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("sftp-download")?;
    PLUGIN.call(
        "sftp_download",
        (host, port, remote_path, local_path, user, pass),
    )
}

#[tauri::command(async)]
pub fn sftp_upload(
    host: String,
    port: u16,
    local_path: String,
    remote_path: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("sftp-upload")?;
    PLUGIN.call(
        "sftp_upload",
        (host, port, local_path, remote_path, user, pass),
    )
}

#[tauri::command(async)]
pub fn sftp_delete(
    host: String,
    port: u16,
    remote_path: String,
    is_dir: bool,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("sftp-delete")?;
    PLUGIN.call("sftp_delete", (host, port, remote_path, is_dir, user, pass))
}

#[tauri::command(async)]
pub fn sftp_mkdir(
    host: String,
    port: u16,
    remote_path: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("sftp-mkdir")?;
    PLUGIN.call("sftp_mkdir", (host, port, remote_path, user, pass))
}

#[tauri::command(async)]
pub fn sftp_rename(
    host: String,
    port: u16,
    old_path: String,
    new_path: String,
    user: String,
    pass: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("sftp-rename")?;
    PLUGIN.call("sftp_rename", (host, port, old_path, new_path, user, pass))
}
#[cfg(target_os = "windows")]
#[tauri::command(async)]
pub fn browse_network() -> Result<Vec<FileInfo>, String> {
    crate::network_io::execute(
        "network-discovery",
        crate::network_io::Request::Browse,
        std::time::Duration::from_secs(6),
        None,
    )
}

#[cfg(not(target_os = "windows"))]
#[tauri::command(async)]
pub fn browse_network() -> Result<Vec<FileInfo>, String> {
    Ok(Vec::new())
}

#[tauri::command(async)]
pub fn list_shares(server: String) -> Result<Vec<FileInfo>, String> {
    #[cfg(windows)]
    {
        let host = crate::network_io::network_key(&server).unwrap_or_else(|| server.to_lowercase());
        return crate::network_io::execute(
            &host,
            crate::network_io::Request::Shares(server),
            std::time::Duration::from_secs(6),
            None,
        );
    }
    #[cfg(not(windows))]
    list_shares_direct(server)
}

#[cfg(windows)]
pub(crate) fn browse_network_direct() -> Result<Vec<FileInfo>, String> {
    PLUGIN.call("browse_network_direct", ())
}
pub(crate) fn list_shares_direct(server: String) -> Result<Vec<FileInfo>, String> {
    PLUGIN.call("list_shares_direct", (server,))
}
