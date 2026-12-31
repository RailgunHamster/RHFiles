use crate::types::*;
use rhfiles_core::enumerator;

use std::path::{Path, PathBuf};

use tauri::Manager;

fn tagged_fs_error(error: &std::io::Error) -> String {
    #[cfg(windows)]
    let code = match error.raw_os_error() {
        Some(5 | 65 | 1326) => "permission_denied",
        Some(2 | 3) => "not_found",
        Some(53 | 64 | 67 | 1219 | 1231) => "network_unreachable",
        Some(21 | 32 | 33) => "busy",
        _ => match error.kind() {
            std::io::ErrorKind::PermissionDenied => "permission_denied",
            std::io::ErrorKind::NotFound => "not_found",
            std::io::ErrorKind::TimedOut => "timed_out",
            std::io::ErrorKind::WouldBlock => "busy",
            std::io::ErrorKind::NetworkUnreachable => "network_unreachable",
            _ => "io_error",
        },
    };
    #[cfg(not(windows))]
    let code = match error.kind() {
        std::io::ErrorKind::PermissionDenied => "permission_denied",
        std::io::ErrorKind::NotFound => "not_found",
        std::io::ErrorKind::TimedOut => "timed_out",
        std::io::ErrorKind::WouldBlock => "busy",
        _ => "io_error",
    };
    format!("RHFILES_FS_ERROR|{code}|{error}")
}

static PLUGIN: crate::business::Provider =
    crate::business::Provider::new("desktop-files", "rhfiles_desktop_files");
#[tauri::command(async)]
pub fn list_dir(path: String) -> Result<Vec<FileInfo>, String> {
    #[cfg(windows)]
    if let Some(result) =
        crate::network_io::remote(&path, crate::network_io::Request::ListDir(path.clone()))
    {
        return result;
    }
    list_dir_direct(path)
}

pub(crate) fn list_dir_direct(path: String) -> Result<Vec<FileInfo>, String> {
    let p = PathBuf::from(&path);
    let entries = enumerator::list_dir(&p).map_err(|error| tagged_fs_error(&error))?;
    Ok(entries.iter().map(file_info_from_entry).collect())
}

#[tauri::command(async)]
pub fn list_dir_batch(path: String) -> Result<tauri::ipc::Response, String> {
    use rhfiles_modules::directory::{Batch, Row};
    let mut batch = Batch::default();
    for file in list_dir(path)? {
        let flags = u32::from(file.is_dir)
            | u32::from(file.is_hidden) << 1
            | u32::from(file.is_system) << 2
            | u32::from(file.is_dot) << 3;
        let row = Row {
            flags,
            mode: u32::MAX,
            size: file.size,
            modified_ms: file.modified_ts,
            created_ms: file.created_ts,
            folder_size: file.folder_size.unwrap_or(u64::MAX),
            ..Row::default()
        };
        batch.push(
            row,
            [
                &file.name,
                &file.path,
                &file.extension,
                &file.size_display,
                &file.modified,
                &file.created,
            ],
        )?;
    }
    Ok(tauri::ipc::Response::new(batch.finish(&[])?))
}

#[tauri::command(async)]
pub fn path_exists(path: String) -> Result<bool, String> {
    #[cfg(windows)]
    if let Some(result) =
        crate::network_io::remote(&path, crate::network_io::Request::Exists(path.clone()))
    {
        return result;
    }
    path_exists_direct(&path)
}

pub(crate) fn path_exists_direct(path: &str) -> Result<bool, String> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn get_env(key: String) -> Option<String> {
    #[cfg(target_os = "macos")]
    if key == "USERPROFILE" {
        return std::env::var("HOME").ok();
    }
    std::env::var(key).ok()
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownFolders {
    pub home: String,
    pub desktop: String,
    pub downloads: String,
    pub documents: String,
    pub pictures: String,
    pub music: String,
    pub videos: String,
}

fn known_folder_or_fallback(
    resolved: Result<PathBuf, tauri::Error>,
    home: &std::path::Path,
    fallback_name: &str,
) -> String {
    resolved
        .unwrap_or_else(|_| home.join(fallback_name))
        .to_string_lossy()
        .into_owned()
}

/// Resolve Windows Known Folders instead of assuming they live directly under
/// USERPROFILE. This follows OneDrive Known Folder Move, domain redirection and
/// user-customized locations.
#[tauri::command]
pub fn get_known_folders(app: tauri::AppHandle) -> KnownFolders {
    let paths = app.path();
    let home = paths.home_dir().unwrap_or_else(|_| {
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "C:\\" } else { "/" }))
    });

    KnownFolders {
        home: home.to_string_lossy().into_owned(),
        desktop: known_folder_or_fallback(paths.desktop_dir(), &home, "Desktop"),
        downloads: known_folder_or_fallback(paths.download_dir(), &home, "Downloads"),
        documents: known_folder_or_fallback(paths.document_dir(), &home, "Documents"),
        pictures: known_folder_or_fallback(paths.picture_dir(), &home, "Pictures"),
        music: known_folder_or_fallback(paths.audio_dir(), &home, "Music"),
        videos: known_folder_or_fallback(paths.video_dir(), &home, "Videos"),
    }
}

#[tauri::command]
pub fn cancel_operation(
    operation_id: Option<String>,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    cancel.cancel(operation_id.as_deref())
}

#[tauri::command(async)]
pub fn get_dir_tree(path: String) -> Result<Vec<TreeEntry>, String> {
    #[cfg(windows)]
    if let Some(result) =
        crate::network_io::remote(&path, crate::network_io::Request::Tree(path.clone()))
    {
        return result;
    }
    get_dir_tree_direct(path)
}

pub(crate) fn get_dir_tree_direct(path: String) -> Result<Vec<TreeEntry>, String> {
    let p = PathBuf::from(&path);
    let entries = enumerator::get_dir_tree(&p).map_err(|e| e.to_string())?;
    Ok(entries
        .iter()
        .map(|e| TreeEntry {
            name: e.name.clone(),
            path: e.path.to_string_lossy().into_owned(),
            has_children: enumerator::has_subdirs(&e.path),
            is_hidden: e.is_hidden,
            is_system: e.is_system,
            is_dot: e.is_dot,
        })
        .collect())
}

#[tauri::command(async)]
pub fn get_file_info(path: String) -> Result<FileDetailInfo, String> {
    #[cfg(windows)]
    if let Some(result) =
        crate::network_io::remote(&path, crate::network_io::Request::FileInfo(path.clone()))
    {
        return result;
    }
    get_file_info_direct(path)
}

pub(crate) fn get_file_info_direct(path: String) -> Result<FileDetailInfo, String> {
    let p = PathBuf::from(&path);
    let metadata = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let extension = p
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_default();
    let is_dir = metadata.is_dir();
    let size = metadata.len();
    // Recursive folder sizing can take minutes on large or network-backed trees.
    // Return the cheap metadata first; the properties dialog requests the size
    // separately and renders it when ready.
    let folder_size_val = None;
    Ok(FileDetailInfo {
        name,
        path: p.to_string_lossy().into_owned(),
        extension,
        is_dir,
        size,
        size_display: format_size(size),
        folder_size: folder_size_val,
        folder_size_display: folder_size_val.map(|s| format_size(s)),
        modified: format_time(
            metadata
                .modified()
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH),
        ),
        created: format_time(
            metadata
                .created()
                .unwrap_or(std::time::SystemTime::UNIX_EPOCH),
        ),
        readonly: metadata.permissions().readonly(),
        attributes: if is_dir {
            "Directory".to_string()
        } else {
            "File".to_string()
        },
    })
}

#[tauri::command(async)]
pub fn get_drives() -> Result<Vec<DriveInfoSer>, String> {
    PLUGIN.call("get_drives", ())
}

#[tauri::command(async)]
pub fn parent_path(path: String) -> Result<String, String> {
    PLUGIN.call("parent_path", (path,))
}

#[tauri::command(async)]
pub fn delete_file(path: String) -> Result<(), String> {
    PLUGIN.call("delete_file", (path,))
}

#[tauri::command(async)]
pub fn delete_files(
    paths: Vec<String>,
    operation_id: Option<String>,
    app: tauri::AppHandle,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<serde_json::Value, String> {
    let id = operation_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("legacy");
    let _operation = cancel.track_plugin(id)?;
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .task(&app, &cancel, id)
        .call("delete_files", (paths, &operation_id))
}

#[tauri::command(async)]
pub fn delete_files_permanently(
    paths: Vec<String>,
    operation_id: Option<String>,
    app: tauri::AppHandle,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<serde_json::Value, String> {
    let id = operation_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("legacy");
    let _operation = cancel.track_plugin(id)?;
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .task(&app, &cancel, id)
        .call("delete_files_permanently", (paths, &operation_id))
}

#[tauri::command(async)]
pub fn restore_recycled_files(paths: Vec<String>) -> Result<(), String> {
    PLUGIN.call("restore_recycled_files", (paths,))
}

#[tauri::command(async)]
pub fn rename_file(path: String, new_name: String) -> Result<(), String> {
    PLUGIN.call("rename_file", (path, new_name))
}

#[tauri::command(async)]
pub fn inspect_rename_target(path: String, new_name: String) -> Result<serde_json::Value, String> {
    PLUGIN.call("inspect_rename_target", (path, new_name))
}

#[tauri::command(async)]
pub fn new_folder(parent: String, base_name: Option<String>) -> Result<String, String> {
    PLUGIN.call("new_folder", (parent, base_name))
}

#[tauri::command(async)]
pub fn copy_path(
    src: String,
    dest: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("copy")?;
    PLUGIN.call("copy_path", (src, dest))
}

#[tauri::command(async)]
pub fn move_path_cmd(
    src: String,
    dest: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("move")?;
    PLUGIN.call("move_path_cmd", (src, dest))
}

#[tauri::command(async)]
pub fn copy_path_exact(
    src: String,
    dest: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("copy")?;
    PLUGIN.call("copy_path_exact", (src, dest))
}

#[tauri::command(async)]
pub fn move_path_exact(
    src: String,
    dest: String,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("move")?;
    PLUGIN.call("move_path_exact", (src, dest))
}

#[tauri::command(async)]
pub fn move_paths_exact(
    moves: Vec<(String, String)>,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let _operation = cancel.begin("move")?;
    PLUGIN.call("move_paths_exact", (moves,))
}

#[tauri::command(async)]
pub fn copy_with_progress(
    src: String,
    dest: String,
    overwrite: Option<bool>,
    replace_directory: Option<bool>,
    target_name: Option<String>,
    operation_id: Option<String>,
    app: tauri::AppHandle,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let id = operation_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("legacy");
    let _operation = cancel.track_plugin(id)?;
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .task(&app, &cancel, id)
        .call(
            "copy_with_progress",
            (
                src,
                dest,
                overwrite,
                replace_directory,
                target_name,
                &operation_id,
            ),
        )
}

#[tauri::command(async)]
pub fn move_with_progress(
    src: String,
    dest: String,
    overwrite: Option<bool>,
    replace_directory: Option<bool>,
    target_name: Option<String>,
    operation_id: Option<String>,
    app: tauri::AppHandle,
    cancel: tauri::State<'_, CancelFlag>,
) -> Result<(), String> {
    let id = operation_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("legacy");
    let _operation = cancel.track_plugin(id)?;
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .task(&app, &cancel, id)
        .call(
            "move_with_progress",
            (
                src,
                dest,
                overwrite,
                replace_directory,
                target_name,
                &operation_id,
            ),
        )
}

#[tauri::command(async)]
pub fn recover_interrupted_operations(_app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .call("recover_interrupted_operations", ())
}

#[tauri::command(async)]
pub fn batch_rename(renames: Vec<(String, String)>) -> Result<Vec<String>, String> {
    PLUGIN.call("batch_rename", (renames,))
}

#[tauri::command(async)]
pub fn folder_size(path: String) -> Result<u64, String> {
    PLUGIN.call("folder_size", (path,))
}

#[tauri::command(async)]
pub fn create_shortcut(target: String, name: String, dest: String) -> Result<(), String> {
    PLUGIN.call("create_shortcut", (target, name, dest))
}

pub(crate) fn validate_target_name(name: &str) -> Result<(), String> {
    PLUGIN.call("validate_target_name", (name,))
}
pub(crate) fn commit_remote_download(
    _app: &tauri::AppHandle,
    source: &str,
    staging: &Path,
    target: &Path,
    expected: Option<&str>,
    operation_id: &str,
) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .call(
            "commit_remote_download",
            (source, staging, target, expected, operation_id),
        )
}
pub(crate) fn remove_local_transferred_file(
    _app: &tauri::AppHandle,
    path: &Path,
    expected: &str,
    operation_id: &str,
    directory: bool,
) -> Result<(), String> {
    PLUGIN
        .pin()?
        .path(Some(crate::profile::journal_dir()?))
        .call(
            "remove_local_transferred_file",
            (path, expected, operation_id, directory),
        )
}
