mod folder_merge;
#[cfg(test)]
#[path = "../../../src-tauri/src/test_support.rs"]
mod test_support;
use folder_merge::*;
use rhfiles_core::enumerator;
use rhfiles_desktop_contract::*;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const TRANSFER_BUFFER_SIZE: usize = 1024 * 1024;

#[cfg(test)]
#[path = "file_ops_business_tests.rs"]
mod business_tests;

#[derive(Clone, Copy, Default)]
struct PathTotals {
    bytes: u64,
    entries: u64,
}

#[cfg(test)]
fn scan_path(path: &Path) -> Result<PathTotals, String> {
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    let mut totals = PathTotals {
        bytes: if metadata.is_file() {
            metadata.len()
        } else {
            0
        },
        entries: 1,
    };
    if metadata.is_dir() && !metadata.file_type().is_symlink() {
        for entry in std::fs::read_dir(path)
            .map_err(|error| format!("Cannot list {}: {error}", path.display()))?
        {
            let entry = entry
                .map_err(|error| format!("Cannot list an item in {}: {error}", path.display()))?;
            let child = scan_path(&entry.path())?;
            totals.bytes = totals.bytes.saturating_add(child.bytes);
            totals.entries = totals.entries.saturating_add(child.entries);
        }
    }
    Ok(totals)
}

struct ReportingScanner<'a> {
    app: &'a Task<'a>,
    cancel: &'a Task<'a>,
    operation_id: &'a str,
    operation: &'a str,
    source: &'a str,
    destination: &'a str,
    scanned: PathTotals,
    last_emit: Instant,
    batch_index: Option<usize>,
    batch_total: Option<usize>,
}

impl<'a> ReportingScanner<'a> {
    fn new(
        app: &'a Task<'a>,
        cancel: &'a Task<'a>,
        operation_id: &'a str,
        operation: &'a str,
        source: &'a str,
        destination: &'a str,
    ) -> Self {
        Self {
            app,
            cancel,
            operation_id,
            operation,
            source,
            destination,
            scanned: PathTotals::default(),
            last_emit: Instant::now(),
            batch_index: None,
            batch_total: None,
        }
    }

    fn set_batch_position(&mut self, index: usize, total: usize) {
        self.batch_index = Some(index);
        self.batch_total = Some(total);
    }

    fn emit(&mut self, path: &Path, force: bool) {
        let now = Instant::now();
        if !force && now.duration_since(self.last_emit).as_millis() < 120 {
            return;
        }
        self.last_emit = now;
        let _ = self.app.emit(
            "op-progress",
            serde_json::json!({
                "operationId": self.operation_id,
                "operation": self.operation,
                "src": self.source,
                "dest": self.destination,
                "currentPath": path.to_string_lossy(),
                "currentName": display_name(path),
                "bytesTransferred": self.scanned.bytes,
                "totalBytes": 0,
                "entriesCompleted": self.scanned.entries,
                "totalEntries": 0,
                "percentage": 0,
                "speed": 0,
                "batchIndex": self.batch_index,
                "batchTotal": self.batch_total,
                "status": "calculating",
            }),
        );
    }

    fn scan(&mut self, path: &Path) -> Result<PathTotals, String> {
        if self.cancel.is_cancelled(Some(self.operation_id))? {
            return Err("Cancelled".to_string());
        }
        let metadata = std::fs::symlink_metadata(path)
            .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
        let mut totals = PathTotals {
            bytes: if metadata.is_file() {
                metadata.len()
            } else {
                0
            },
            entries: 1,
        };
        self.scanned.bytes = self.scanned.bytes.saturating_add(totals.bytes);
        self.scanned.entries = self.scanned.entries.saturating_add(1);
        self.emit(path, false);
        if metadata.is_dir() && !metadata.file_type().is_symlink() {
            for entry in std::fs::read_dir(path)
                .map_err(|error| format!("Cannot list {}: {error}", path.display()))?
            {
                let entry = entry.map_err(|error| {
                    format!("Cannot list an item in {}: {error}", path.display())
                })?;
                let child = self.scan(&entry.path())?;
                totals.bytes = totals.bytes.saturating_add(child.bytes);
                totals.entries = totals.entries.saturating_add(child.entries);
            }
        }
        Ok(totals)
    }
}

fn operation_id_or_legacy(operation_id: Option<String>) -> String {
    operation_id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "legacy".to_string())
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

struct OperationProgress<'a> {
    app: &'a Task<'a>,
    operation: &'a str,
    operation_id: &'a str,
    source: &'a str,
    destination: &'a str,
    total_bytes: u64,
    total_entries: u64,
    transferred: u64,
    completed_entries: u64,
    started: Instant,
    last_emit: Instant,
    last_emit_bytes: u64,
    smoothed_speed: f64,
    batch_index: Option<u64>,
    batch_total: Option<u64>,
}

impl<'a> OperationProgress<'a> {
    fn new(
        app: &'a Task<'a>,
        operation: &'a str,
        operation_id: &'a str,
        source: &'a str,
        destination: &'a str,
        totals: PathTotals,
    ) -> Self {
        let now = Instant::now();
        Self {
            app,
            operation,
            operation_id,
            source,
            destination,
            total_bytes: totals.bytes,
            total_entries: totals.entries,
            transferred: 0,
            completed_entries: 0,
            started: now,
            last_emit: now,
            last_emit_bytes: 0,
            smoothed_speed: 0.0,
            batch_index: None,
            batch_total: None,
        }
    }

    fn add_bytes(&mut self, bytes: u64) {
        self.transferred = self.transferred.saturating_add(bytes);
    }

    fn complete_entry(&mut self) {
        self.completed_entries = self.completed_entries.saturating_add(1);
    }

    fn set_batch_position(&mut self, index: usize, total: usize) {
        self.batch_index = Some(index as u64);
        self.batch_total = Some(total as u64);
    }

    fn percentage(&self, status: &str) -> u32 {
        if status == "complete" {
            return 100;
        }
        let value = if self.total_bytes > 0 {
            self.transferred as f64 / self.total_bytes as f64 * 100.0
        } else if self.total_entries > 0 {
            self.completed_entries as f64 / self.total_entries as f64 * 100.0
        } else {
            0.0
        };
        value.clamp(0.0, 99.0).round() as u32
    }

    fn emit(&mut self, status: &str, current_path: Option<&Path>, force: bool) {
        let now = Instant::now();
        let interval = now.duration_since(self.last_emit).as_secs_f64();
        if !force && interval < 0.1 {
            return;
        }
        if interval > 0.0 {
            let sample = self.transferred.saturating_sub(self.last_emit_bytes) as f64 / interval;
            self.smoothed_speed = if self.smoothed_speed > 0.0 {
                self.smoothed_speed * 0.72 + sample * 0.28
            } else {
                sample
            };
        }
        self.last_emit = now;
        self.last_emit_bytes = self.transferred;
        let current = current_path.map(|path| path.to_string_lossy().into_owned());
        let current_name = current_path.map(display_name);
        let elapsed_seconds = self.started.elapsed().as_secs_f64();
        let _ = self.app.emit(
            "op-progress",
            serde_json::json!({
                "operationId": self.operation_id,
                "operation": self.operation,
                "src": self.source,
                "dest": self.destination,
                "currentPath": current,
                "currentName": current_name,
                "bytesTransferred": self.transferred,
                "totalBytes": self.total_bytes,
                "entriesCompleted": self.completed_entries,
                "totalEntries": self.total_entries,
                "percentage": self.percentage(status),
                "speed": self.smoothed_speed.max(0.0) as u64,
                "elapsedSeconds": elapsed_seconds,
                "batchIndex": self.batch_index,
                "batchTotal": self.batch_total,
                "status": status,
            }),
        );
    }
}

pub(crate) fn validate_target_name(name: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return if name.is_empty() || matches!(name, "." | "..") || name.contains(['/', '\0']) {
            Err(format!("Invalid destination name: {name}"))
        } else {
            Ok(())
        };
    }
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['\\', '/'])
        || name.chars().any(|character| "<>:\"|?*".contains(character))
        || name.chars().any(|character| character <= '\u{1f}')
        || name.ends_with([' ', '.'])
    {
        return Err(format!("Invalid destination name: {name}"));
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_uppercase();
    let reserved_number = |prefix: &str| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    };
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || reserved_number("COM")
        || reserved_number("LPT")
    {
        return Err(format!("Reserved Windows destination name: {name}"));
    }
    Ok(())
}

fn rename_without_replacing(source: &Path, target: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return rhfiles_core::macos::rename_exclusive(source, target);
    }
    #[cfg(target_os = "windows")]
    unsafe {
        // Unlike std::fs::rename, MoveFileW never replaces a concurrently created
        // destination. Copy fallback also uses create_new for the same reason.
        windows::Win32::Storage::FileSystem::MoveFileW(
            &windows::core::HSTRING::from(source.as_os_str()),
            &windows::core::HSTRING::from(target.as_os_str()),
        )
        .map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if target.exists() {
            return Err("Destination already exists".into());
        }
        std::fs::rename(source, target).map_err(|e| e.to_string())
    }
}

/// Publish a fully downloaded sibling with the existing crash-recovery journal.
/// A replacement never unlinks the old target before the full data is durable.
pub(crate) fn commit_remote_download(
    app: &Task<'_>,
    source: &str,
    staging: &Path,
    target: &Path,
    expected: Option<&str>,
    operation_id: &str,
) -> Result<(), String> {
    let revision = |path: &Path| -> Result<String, String> {
        rhfiles_service::connection::file_revision(
            &std::fs::File::open(path).map_err(|e| e.to_string())?,
        )
    };
    if target.parent() != staging.parent() {
        return Err("[invalid_path] Download staging must be a destination sibling".into());
    }
    let Some(expected) = expected else {
        return rename_without_replacing(staging, target);
    };
    if std::fs::symlink_metadata(target)
        .map_err(|e| e.to_string())?
        .is_dir()
        || revision(target)? != expected
    {
        return Err("[conflict] 目标已变化，未覆盖".into());
    }
    let backup = Some(hidden_sibling(
        target.parent().unwrap(),
        "backup",
        operation_id,
    ));
    let mut journal = TransferJournal {
        schema_version: 1,
        operation_id: operation_id.into(),
        operation: "copy".into(),
        source: source.into(),
        target: target.to_string_lossy().into_owned(),
        staging: staging.to_string_lossy().into_owned(),
        backup: backup.as_ref().map(|v| v.to_string_lossy().into_owned()),
        phase: "stagingReady".into(),
    };
    let log = journal_path(app, "transfer", &journal.operation_id)?;
    persist_new_json(&log, &journal)?;
    if let Some(backup) = &backup {
        journal.phase = "backingUpTarget".into();
        persist_json(&log, &journal)?;
        rename_without_replacing(target, backup)?;
        if revision(backup).ok().as_deref() != Some(expected) {
            let restore = rename_without_replacing(backup, target);
            if restore.is_ok() {
                let _ = std::fs::remove_file(&log);
            }
            return Err(format!(
                "[conflict] 目标身份已变化，未覆盖；恢复结果：{restore:?}"
            ));
        }
    }
    if let Err(error) = rename_without_replacing(staging, target) {
        if let Some(backup) = &backup {
            rename_without_replacing(backup, target).map_err(|restore| {
                format!("{error}; 原文件保留于 {}: {restore}", backup.display())
            })?;
        }
        let _ = std::fs::remove_file(&log);
        return Err(error);
    }
    journal.phase = "targetCommitted".into();
    persist_json(&log, &journal)?;
    if let Some(backup) = &backup {
        std::fs::remove_file(backup)
            .map_err(|e| format!("目标已完成，旧文件保留于 {}: {e}", backup.display()))?;
    }
    std::fs::remove_file(log).map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn remove_local_transferred_file(
    app: &Task<'_>,
    path: &Path,
    expected: &str,
    operation_id: &str,
    directory: bool,
) -> Result<(), String> {
    let open = |p: &Path| -> Result<std::fs::File, String> {
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options
                .custom_flags(0x02000000 | 0x00200000)
                .share_mode(1 | 4);
        }
        options.open(p).map_err(|e| e.to_string())
    };
    let current = open(path)?;
    if rhfiles_service::connection::file_revision(&current)? != expected {
        return Err("[conflict] 源文件已变化；已保留目标副本，未删除源文件".into());
    }
    let captured = hidden_sibling(
        path.parent().ok_or("Invalid source parent")?,
        "move-source",
        operation_id,
    );
    let journal = TransferJournal {
        schema_version: 1,
        operation_id: operation_id.into(),
        operation: "remoteMoveSource".into(),
        source: path.to_string_lossy().into_owned(),
        target: path.to_string_lossy().into_owned(),
        staging: String::new(),
        backup: Some(captured.to_string_lossy().into_owned()),
        phase: "sourceCaptured".into(),
    };
    let log = journal_path(app, "remote-source", &journal.operation_id)?;
    persist_new_json(&log, &journal)?;
    rename_without_replacing(path, &captured)?;
    let check = open(&captured).and_then(|f| rhfiles_service::connection::file_revision(&f));
    if check.as_deref() != Ok(expected) {
        let restored = rename_without_replacing(&captured, path);
        return Err(format!(
            "[conflict] 源文件身份已变化；未删除，恢复结果：{restored:?}"
        ));
    }
    let removed = if directory {
        std::fs::remove_dir(&captured)
    } else {
        std::fs::remove_file(&captured)
    };
    if let Err(error) = removed {
        let restore = rename_without_replacing(&captured, path);
        return Err(format!(
            "目标副本已完成，源文件未删除：{error}；恢复结果：{restore:?}"
        ));
    }
    let _ = std::fs::remove_file(log);
    Ok(())
}

fn paths_resolve_to_same_entry(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    let (Ok(left), Ok(right)) = (std::fs::canonicalize(left), std::fs::canonicalize(right)) else {
        return false;
    };
    #[cfg(target_os = "windows")]
    {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    }
    #[cfg(not(target_os = "windows"))]
    {
        left == right
    }
}

fn remove_path_if_present(path: &Path) -> Result<(), String> {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return Ok(());
    };
    if metadata.is_dir() && !metadata.file_type().is_symlink() {
        std::fs::remove_dir_all(path)
    } else if metadata.is_dir() {
        std::fs::remove_dir(path)
    } else {
        std::fs::remove_file(path)
    }
    .map_err(|error| format!("Cannot remove {}: {error}", path.display()))
}

fn sanitized_operation_id(operation_id: &str) -> String {
    let mut safe: String = operation_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .take(72)
        .collect();
    if safe.is_empty() || safe == "legacy" {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        safe = format!("{}-{stamp}", std::process::id());
    }
    safe
}

fn hidden_sibling(parent: &Path, kind: &str, operation_id: &str) -> PathBuf {
    parent.join(format!(
        ".rhfiles-{kind}-{}",
        sanitized_operation_id(operation_id)
    ))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TransferJournal {
    schema_version: u32,
    operation_id: String,
    operation: String,
    source: String,
    target: String,
    staging: String,
    backup: Option<String>,
    phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteJournal {
    schema_version: u32,
    operation_id: String,
    operation: String,
    paths: Vec<String>,
    completed: Vec<String>,
    current: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationRecoveryReport {
    operation_id: String,
    operation: String,
    source: String,
    destination: String,
    outcome: String,
    detail: String,
    completed_items: Option<usize>,
    total_items: Option<usize>,
}

fn operation_journal_dir(_app: &Task<'_>) -> Result<PathBuf, String> {
    let directory = _app.path()?.ok_or("Missing journal directory")?;
    std::fs::create_dir_all(&directory)
        .map_err(|error| format!("Cannot create operation journal: {error}"))?;
    Ok(directory)
}

fn journal_path(app: &Task<'_>, prefix: &str, operation_id: &str) -> Result<PathBuf, String> {
    Ok(operation_journal_dir(app)?.join(format!(
        "{prefix}-{}.json",
        sanitized_operation_id(operation_id)
    )))
}

fn persist_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let payload = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("Cannot write {}: {error}", path.display()))?;
    file.write_all(&payload)
        .and_then(|_| file.sync_all())
        .map_err(|error| format!("Cannot persist {}: {error}", path.display()))
}
fn persist_new_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let payload = serde_json::to_vec(value).map_err(|e| e.to_string())?;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    file.write_all(&payload)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

fn persist_transfer_journal(app: &Task<'_>, journal: &TransferJournal) -> Result<PathBuf, String> {
    let path = journal_path(app, "transfer", &journal.operation_id)?;
    persist_json(&path, journal)?;
    Ok(path)
}

fn persist_delete_journal(app: &Task<'_>, journal: &DeleteJournal) -> Result<PathBuf, String> {
    let path = journal_path(app, "delete", &journal.operation_id)?;
    persist_json(&path, journal)?;
    Ok(path)
}

fn get_drives() -> Result<Vec<DriveInfoSer>, String> {
    let drives = enumerator::get_drives().map_err(|e| e.to_string())?;
    Ok(drives
        .iter()
        .map(|d| DriveInfoSer {
            letter: d.letter.clone(),
            label: if d.label.is_empty() {
                "Local Disk".to_string()
            } else {
                d.label.clone()
            },
            free: format!(
                "{:.1} GB free / {:.1} GB",
                d.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0),
                d.total_bytes as f64 / (1024.0 * 1024.0 * 1024.0)
            ),
            path: if cfg!(windows) {
                format!("{}\\", d.letter)
            } else {
                d.letter.clone()
            },
            free_bytes: d.free_bytes,
            total_bytes: d.total_bytes,
        })
        .collect())
}

fn parent_path(path: String) -> Result<String, String> {
    let p = PathBuf::from(&path);
    p.parent()
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| "No parent".to_string())
}

fn delete_file(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    std::fs::symlink_metadata(&target).map_err(|error| format!("Cannot delete {path}: {error}"))?;
    enumerator::delete_to_recycle_bin(&target)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFilesOutcome {
    deleted: Vec<String>,
    errors: Vec<String>,
    cancelled: bool,
}

fn delete_files(
    paths: Vec<String>,
    operation_id: Option<String>,
    app: Task<'_>,
    cancel: Task<'_>,
) -> DeleteFilesOutcome {
    let operation_id = operation_id_or_legacy(operation_id);

    let mut deleted = Vec::new();
    let mut errors = Vec::new();
    let mut cancelled = false;
    let mut per_path_totals = Vec::with_capacity(paths.len());
    let mut all_totals = PathTotals::default();
    let source = paths.first().cloned().unwrap_or_default();
    let mut scanner = ReportingScanner::new(&app, &cancel, &operation_id, "delete", &source, "");
    for (path_index, path) in paths.iter().enumerate() {
        scanner.set_batch_position(path_index + 1, paths.len());
        scanner.emit(Path::new(path), true);
        let totals = match scanner.scan(Path::new(path)) {
            Ok(totals) => totals,
            Err(error) if error == "Cancelled" => {
                cancelled = true;
                break;
            }
            Err(_) => PathTotals {
                bytes: 0,
                entries: 1,
            },
        };
        all_totals.bytes = all_totals.bytes.saturating_add(totals.bytes);
        all_totals.entries = all_totals.entries.saturating_add(totals.entries);
        per_path_totals.push(totals);
    }

    let mut progress =
        OperationProgress::new(&app, "delete", &operation_id, &source, "", all_totals);
    if cancelled {
        progress.emit("cancelled", None, true);

        return DeleteFilesOutcome {
            deleted,
            errors,
            cancelled: true,
        };
    }
    progress.emit("preparing", paths.first().map(Path::new), true);
    let mut journal = DeleteJournal {
        schema_version: 1,
        operation_id: operation_id.clone(),
        operation: "delete".to_string(),
        paths: paths.clone(),
        completed: Vec::new(),
        current: None,
    };
    let journal_file = match persist_delete_journal(&app, &journal) {
        Ok(path) => Some(path),
        Err(error) => {
            progress.emit("failed", None, true);

            return DeleteFilesOutcome {
                deleted,
                errors: vec![error],
                cancelled: false,
            };
        }
    };

    for (index, path) in paths.iter().enumerate() {
        if cancel.is_cancelled(Some(&operation_id)).unwrap_or(false) {
            cancelled = true;
            break;
        }
        progress.set_batch_position(index + 1, paths.len());
        journal.current = Some(path.clone());
        if let Err(error) = persist_delete_journal(&app, &journal) {
            errors.push(error);
            break;
        }
        progress.emit("progress", Some(Path::new(path)), true);
        let target = PathBuf::from(path);
        let result = std::fs::symlink_metadata(&target)
            .map_err(|error| format!("Cannot delete {path}: {error}"))
            .and_then(|_| enumerator::delete_to_recycle_bin(&target));
        match result {
            Ok(()) => {
                deleted.push(path.clone());
                journal.completed.push(path.clone());
                let totals = per_path_totals.get(index).copied().unwrap_or_default();
                progress.add_bytes(totals.bytes);
                progress.completed_entries = progress
                    .completed_entries
                    .saturating_add(totals.entries.max(1));
            }
            Err(error) => errors.push(format!("{path}: {error}")),
        }
        journal.current = None;
        if let Err(error) = persist_delete_journal(&app, &journal) {
            errors.push(error);
            break;
        }
        progress.emit("progress", Some(Path::new(path)), true);
    }
    let final_status = if cancelled {
        "cancelled"
    } else if errors.is_empty() {
        "complete"
    } else {
        "failed"
    };
    progress.emit(final_status, None, true);
    if let Some(path) = journal_file {
        let _ = std::fs::remove_file(path);
    }

    DeleteFilesOutcome {
        deleted,
        errors,
        cancelled,
    }
}

fn delete_permanently_recursive(
    path: &Path,
    progress: &mut OperationProgress<'_>,
    cancel: &Task<'_>,
    operation_id: &str,
    errors: &mut Vec<String>,
) -> Result<(), String> {
    if cancel.is_cancelled(Some(operation_id))? {
        return Err("Cancelled".to_string());
    }
    let metadata = std::fs::symlink_metadata(path)
        .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
    if metadata.is_dir() && !metadata.file_type().is_symlink() {
        let entries = std::fs::read_dir(path)
            .map_err(|error| format!("Cannot list {}: {error}", path.display()))?;
        for entry in entries {
            if cancel.is_cancelled(Some(operation_id))? {
                return Err("Cancelled".to_string());
            }
            match entry {
                Ok(entry) => {
                    if let Err(error) = delete_permanently_recursive(
                        &entry.path(),
                        progress,
                        cancel,
                        operation_id,
                        errors,
                    ) {
                        if error == "Cancelled" {
                            return Err(error);
                        }
                        errors.push(error);
                    }
                }
                Err(error) => errors.push(format!(
                    "Cannot enumerate an item in {}: {error}",
                    path.display()
                )),
            }
        }
        progress.emit("progress", Some(path), true);
        match std::fs::remove_dir(path) {
            Ok(()) => progress.complete_entry(),
            Err(error) => errors.push(format!("Cannot remove {}: {error}", path.display())),
        }
    } else {
        progress.emit("progress", Some(path), true);
        let size = if metadata.is_file() {
            metadata.len()
        } else {
            0
        };
        let result = if metadata.is_dir() {
            std::fs::remove_dir(path)
        } else {
            std::fs::remove_file(path)
        };
        match result {
            Ok(()) => {
                progress.add_bytes(size);
                progress.complete_entry();
            }
            Err(error) => errors.push(format!("Cannot remove {}: {error}", path.display())),
        }
        progress.emit("progress", Some(path), true);
    }
    Ok(())
}

fn delete_files_permanently(
    paths: Vec<String>,
    operation_id: Option<String>,
    app: Task<'_>,
    cancel: Task<'_>,
) -> DeleteFilesOutcome {
    let operation_id = operation_id_or_legacy(operation_id);

    let mut deleted = Vec::new();
    let mut errors = Vec::new();
    let mut cancelled = false;
    let mut all_totals = PathTotals::default();
    let source = paths.first().cloned().unwrap_or_default();
    let mut scanner =
        ReportingScanner::new(&app, &cancel, &operation_id, "deletePermanent", &source, "");
    for (path_index, path) in paths.iter().enumerate() {
        scanner.set_batch_position(path_index + 1, paths.len());
        scanner.emit(Path::new(path), true);
        match scanner.scan(Path::new(path)) {
            Ok(totals) => {
                all_totals.bytes = all_totals.bytes.saturating_add(totals.bytes);
                all_totals.entries = all_totals.entries.saturating_add(totals.entries);
            }
            Err(error) if error == "Cancelled" => {
                cancelled = true;
                break;
            }
            Err(error) => errors.push(error),
        }
    }

    let mut progress = OperationProgress::new(
        &app,
        "deletePermanent",
        &operation_id,
        &source,
        "",
        all_totals,
    );
    if cancelled {
        progress.emit("cancelled", None, true);

        return DeleteFilesOutcome {
            deleted,
            errors,
            cancelled: true,
        };
    }
    progress.emit("preparing", paths.first().map(Path::new), true);
    let mut journal = DeleteJournal {
        schema_version: 1,
        operation_id: operation_id.clone(),
        operation: "deletePermanent".to_string(),
        paths: paths.clone(),
        completed: Vec::new(),
        current: None,
    };
    let journal_file = match persist_delete_journal(&app, &journal) {
        Ok(path) => Some(path),
        Err(error) => {
            progress.emit("failed", None, true);

            return DeleteFilesOutcome {
                deleted,
                errors: vec![error],
                cancelled: false,
            };
        }
    };

    for (path_index, path) in paths.iter().enumerate() {
        if cancel.is_cancelled(Some(&operation_id)).unwrap_or(false) {
            cancelled = true;
            break;
        }
        progress.set_batch_position(path_index + 1, paths.len());
        journal.current = Some(path.clone());
        if let Err(error) = persist_delete_journal(&app, &journal) {
            errors.push(error);
            break;
        }
        let target = PathBuf::from(path);
        match delete_permanently_recursive(
            &target,
            &mut progress,
            &cancel,
            &operation_id,
            &mut errors,
        ) {
            Ok(()) => {
                if std::fs::symlink_metadata(&target).is_err() {
                    deleted.push(path.clone());
                    journal.completed.push(path.clone());
                }
            }
            Err(error) if error == "Cancelled" => {
                cancelled = true;
                break;
            }
            Err(error) => errors.push(error),
        }
        journal.current = None;
        if let Err(error) = persist_delete_journal(&app, &journal) {
            errors.push(error);
            break;
        }
    }

    let final_status = if cancelled {
        "cancelled"
    } else if errors.is_empty() {
        "complete"
    } else {
        "failed"
    };
    progress.emit(final_status, None, true);
    if let Some(path) = journal_file {
        let _ = std::fs::remove_file(path);
    }

    DeleteFilesOutcome {
        deleted,
        errors,
        cancelled,
    }
}

#[cfg(target_os = "windows")]
fn recycle_compare_path(path: &str) -> String {
    let normalized = path.replace('/', "\\");
    let path_buf = PathBuf::from(&normalized);
    let expanded = path_buf
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .and_then(|parent| path_buf.file_name().map(|name| parent.join(name)))
        .unwrap_or(path_buf)
        .to_string_lossy()
        .into_owned();
    let without_extended_prefix = if let Some(unc) = expanded.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        expanded
            .strip_prefix(r"\\?\")
            .unwrap_or(&expanded)
            .to_string()
    };
    without_extended_prefix
        .trim_end_matches('\\')
        .to_lowercase()
}

#[cfg(target_os = "windows")]
fn restore_recycled_files_windows(paths: Vec<String>) -> Result<(), String> {
    std::thread::spawn(move || -> Result<(), String> {
        use windows::Win32::System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        };
        use windows::Win32::System::Variant::VARIANT;
        use windows::Win32::UI::Shell::{FolderItem2, IShellDispatch, Shell};
        use windows::core::{BSTR, Interface};

        struct ComGuard;
        impl Drop for ComGuard {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }

        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|error| format!("COM initialization failed: {error}"))?;
            let _guard = ComGuard;
            let shell: IShellDispatch = CoCreateInstance(&Shell, None, CLSCTX_INPROC_SERVER)
                .map_err(|error| format!("Recycle Bin is unavailable: {error}"))?;
            let recycle_bin = shell
                .NameSpace(&VARIANT::from(10_i32))
                .map_err(|error| format!("Cannot open Recycle Bin: {error}"))?;
            let items = recycle_bin
                .Items()
                .map_err(|error| format!("Cannot list Recycle Bin: {error}"))?;
            let count = items.Count().map_err(|error| error.to_string())?;
            let mut candidates = Vec::new();

            for index in 0..count {
                let Ok(item) = items.Item(&VARIANT::from(index)) else {
                    continue;
                };
                let Ok(item2) = item.cast::<FolderItem2>() else {
                    continue;
                };
                let Ok(parent_value) =
                    item2.ExtendedProperty(&BSTR::from("System.Recycle.DeletedFrom"))
                else {
                    continue;
                };
                let Ok(parent) = BSTR::try_from(&parent_value) else {
                    continue;
                };
                let name = item2
                    .ExtendedProperty(&BSTR::from("System.FileName"))
                    .ok()
                    .and_then(|value| BSTR::try_from(&value).ok())
                    .filter(|value| !value.is_empty())
                    .or_else(|| item.Name().ok())
                    .unwrap_or_default();
                if name.is_empty() {
                    continue;
                }
                let original = PathBuf::from(parent.to_string()).join(name.to_string());
                let deleted_at = item2
                    .ExtendedProperty(&BSTR::from("System.Recycle.DateDeleted"))
                    .ok()
                    .and_then(|value| f64::try_from(&value).ok())
                    .unwrap_or_default();
                candidates.push((
                    recycle_compare_path(&original.to_string_lossy()),
                    deleted_at,
                    item2,
                ));
            }

            let mut reserved = vec![false; candidates.len()];
            let mut restore_plan = Vec::new();
            for path in paths {
                let destination = PathBuf::from(&path);
                if destination.exists() {
                    return Err(format!("Restore destination already exists: {path}"));
                }
                let wanted = recycle_compare_path(&path);
                let candidate_index = candidates
                    .iter()
                    .enumerate()
                    .filter(|(index, (candidate, _, _))| !reserved[*index] && candidate == &wanted)
                    .max_by(|(_, (_, left, _)), (_, (_, right, _))| {
                        left.partial_cmp(right).unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .map(|(index, _)| index)
                    .ok_or_else(|| format!("Item was not found in Recycle Bin: {path}"))?;
                reserved[candidate_index] = true;
                restore_plan.push((path, destination, candidate_index));
            }

            for (path, destination, candidate_index) in restore_plan {
                candidates[candidate_index]
                    .2
                    .InvokeVerb(&VARIANT::from("undelete"))
                    .map_err(|error| format!("Could not restore {path}: {error}"))?;

                for _ in 0..100 {
                    if destination.exists() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                if !destination.exists() {
                    return Err(format!("Windows did not restore the item: {path}"));
                }
            }
            Ok(())
        }
    })
    .join()
    .map_err(|_| "Recycle Bin restore worker stopped unexpectedly".to_string())?
}

fn restore_recycled_files(paths: Vec<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return paths
            .iter()
            .try_for_each(|path| rhfiles_core::macos::restore(Path::new(path)));
    }
    #[cfg(target_os = "windows")]
    {
        restore_recycled_files_windows(paths)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = paths;
        Err("Recycle Bin restore is only available on Windows".to_string())
    }
}

fn rename_file(path: String, new_name: String) -> Result<(), String> {
    validate_target_name(&new_name)?;
    let p = PathBuf::from(&path);
    let parent = p.parent().unwrap_or(&p);
    let new_path = parent.join(&new_name);
    rename_without_replacing(&p, &new_path)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameTarget {
    path: String,
    exists: bool,
    same_entry: bool,
    can_merge: bool,
    is_directory: bool,
}

fn inspect_rename_target(path: String, new_name: String) -> Result<RenameTarget, String> {
    // Validate before the UI can plan a merge or replace anything. A name must
    // never be interpreted as a path outside the source's parent directory.
    validate_target_name(&new_name)?;
    let source = Path::new(&path);
    let source_meta = std::fs::symlink_metadata(source).map_err(|e| e.to_string())?;
    let target = source
        .parent()
        .ok_or("Cannot rename a filesystem root")?
        .join(new_name);
    let target_meta = match std::fs::symlink_metadata(&target) {
        Ok(meta) => Some(meta),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.to_string()),
    };
    Ok(RenameTarget {
        exists: target_meta.is_some(),
        same_entry: paths_resolve_to_same_entry(source, &target),
        can_merge: source_meta.is_dir()
            && !source_meta.file_type().is_symlink()
            && target_meta
                .as_ref()
                .is_some_and(|m| m.is_dir() && !m.file_type().is_symlink()),
        is_directory: target_meta
            .as_ref()
            .is_some_and(|m| m.is_dir() || m.file_type().is_symlink()),
        path: target.to_string_lossy().into_owned(),
    })
}

fn new_folder(parent: String, base_name: Option<String>) -> Result<String, String> {
    let base = match base_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(name) => {
            validate_target_name(name)?;
            name.to_string()
        }
        None => "New Folder".to_string(),
    };
    for index in 0u32.. {
        let name = if index == 0 {
            base.clone()
        } else {
            format!("{base} ({index})")
        };
        let path = PathBuf::from(&parent).join(name);
        match std::fs::create_dir(&path) {
            Ok(()) => return Ok(path.to_string_lossy().into_owned()),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("Unable to allocate a folder name".into())
}

fn copy_path(src: String, dest: String) -> Result<(), String> {
    let source = Path::new(&src);
    let target = Path::new(&dest).join(source.file_name().ok_or("No source filename")?);
    copy_path_to_exact(source, &target)
}

fn move_path_cmd(src: String, dest: String) -> Result<(), String> {
    let source = Path::new(&src);
    let target = Path::new(&dest).join(source.file_name().ok_or("No source filename")?);
    move_path_to_exact(source, &target)
}

fn remove_partial_copy(path: &std::path::Path) {
    if path.is_dir() {
        let _ = std::fs::remove_dir_all(path);
    } else {
        let _ = std::fs::remove_file(path);
    }
}

fn copy_path_to_exact(src: &Path, dest: &Path) -> Result<(), String> {
    let metadata = std::fs::symlink_metadata(src).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    if metadata.file_type().is_symlink() {
        return std::os::unix::fs::symlink(
            std::fs::read_link(src).map_err(|e| e.to_string())?,
            dest,
        )
        .map_err(|e| e.to_string());
    }
    if metadata.file_type().is_symlink() && src.is_dir() {
        return Err(format!(
            "Directory links cannot be copied recursively: {}",
            src.display()
        ));
    }
    let parent = dest
        .parent()
        .ok_or_else(|| format!("Destination has no parent: {}", dest.display()))?;
    if !parent.is_dir() {
        return Err(format!(
            "Destination folder does not exist: {}",
            parent.display()
        ));
    }
    if src.is_dir() {
        let source_real = std::fs::canonicalize(src).map_err(|e| e.to_string())?;
        let parent_real = std::fs::canonicalize(parent).map_err(|e| e.to_string())?;
        if parent_real.starts_with(source_real) {
            return Err("Cannot copy a folder into itself".into());
        }
    }

    // Allocate the root atomically. Cleanup below is allowed only after we own
    // this new path; a concurrent creator's existing destination is never removed.
    let result = if src.is_dir() {
        std::fs::create_dir(dest).map_err(|e| e.to_string())?;
        fn copy_contents(src: &Path, dest: &Path) -> Result<(), String> {
            for entry in std::fs::read_dir(src).map_err(|e| e.to_string())? {
                let entry = entry.map_err(|e| e.to_string())?;
                let source = entry.path();
                let target = dest.join(entry.file_name());
                #[cfg(target_os = "macos")]
                if entry.file_type().map_err(|e| e.to_string())?.is_symlink() {
                    std::os::unix::fs::symlink(
                        std::fs::read_link(&source).map_err(|e| e.to_string())?,
                        &target,
                    )
                    .map_err(|e| e.to_string())?;
                    continue;
                }
                if entry.file_type().map_err(|e| e.to_string())?.is_symlink() && source.is_dir() {
                    return Err(format!(
                        "Directory links cannot be copied recursively: {}",
                        source.display()
                    ));
                }
                if source.is_dir() {
                    std::fs::create_dir(&target).map_err(|e| e.to_string())?;
                    copy_contents(&source, &target)?;
                } else {
                    let mut input = std::fs::File::open(&source).map_err(|e| e.to_string())?;
                    let mut output = std::fs::OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .open(&target)
                        .map_err(|e| e.to_string())?;
                    std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
                    drop(output);
                    preserve_copy_metadata(&source, &target)?;
                }
            }
            preserve_copy_metadata(src, dest)
        }
        copy_contents(src, dest)
    } else {
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(dest)
            .map_err(|e| e.to_string())?;
        let copied = (|| {
            let mut input = std::fs::File::open(src).map_err(|e| e.to_string())?;
            std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
            Ok::<_, String>(())
        })();
        drop(output);
        copied.and_then(|_| preserve_copy_metadata(src, dest))
    };
    if result.is_err() {
        remove_partial_copy(dest);
    }
    result
}

fn copy_path_exact(src: String, dest: String) -> Result<(), String> {
    copy_path_to_exact(&PathBuf::from(src), &PathBuf::from(dest))
}

fn move_path_to_exact(source: &std::path::Path, target: &std::path::Path) -> Result<(), String> {
    if !source.exists() {
        return Err(format!("Source does not exist: {}", source.display()));
    }
    if target.exists() {
        return Err(format!("Destination already exists: {}", target.display()));
    }
    let parent = target
        .parent()
        .ok_or_else(|| format!("Destination has no parent: {}", target.display()))?;
    if !parent.is_dir() {
        return Err(format!(
            "Destination folder does not exist: {}",
            parent.display()
        ));
    }

    match rename_without_replacing(source, target) {
        Ok(()) => Ok(()),
        Err(rename_error) => {
            copy_path_to_exact(source, target).map_err(|copy_error| {
                format!("Move failed ({rename_error}); copy fallback failed ({copy_error})")
            })?;
            let remove_result = if source.is_dir() {
                std::fs::remove_dir_all(source)
            } else {
                std::fs::remove_file(source)
            };
            if let Err(error) = remove_result {
                return Err(format!(
                    "Copied the item but could not completely remove the source; the destination was kept to avoid data loss: {error}"
                ));
            }
            Ok(())
        }
    }
}

fn move_path_exact(src: String, dest: String) -> Result<(), String> {
    move_path_to_exact(&PathBuf::from(src), &PathBuf::from(dest))
}

fn move_paths_exact(moves: Vec<(String, String)>) -> Result<(), String> {
    let mut completed: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (src, dest) in moves {
        let source = PathBuf::from(src);
        let target = PathBuf::from(dest);
        if let Err(error) = move_path_to_exact(&source, &target) {
            let mut rollback_errors = Vec::new();
            for (original, renamed) in completed.iter().rev() {
                if let Err(rollback_error) = move_path_to_exact(renamed, original) {
                    rollback_errors.push(rollback_error);
                }
            }
            return Err(if rollback_errors.is_empty() {
                error
            } else {
                format!(
                    "{error}; rollback also failed: {}",
                    rollback_errors.join(" | ")
                )
            });
        }
        completed.push((source, target));
    }
    Ok(())
}

fn copy_path_streaming(
    source: &Path,
    target: &Path,
    progress: &mut OperationProgress<'_>,
    cancel: &Task<'_>,
    operation_id: &str,
) -> Result<(), String> {
    if cancel.is_cancelled(Some(operation_id))? {
        return Err("Cancelled".to_string());
    }
    let metadata = std::fs::symlink_metadata(source)
        .map_err(|error| format!("Cannot read {}: {error}", source.display()))?;
    #[cfg(target_os = "macos")]
    if metadata.file_type().is_symlink() {
        std::os::unix::fs::symlink(
            std::fs::read_link(source).map_err(|e| e.to_string())?,
            target,
        )
        .map_err(|e| e.to_string())?;
        progress.complete_entry();
        progress.emit("progress", Some(source), false);
        return Ok(());
    }
    if metadata.file_type().is_symlink()
        && std::fs::metadata(source).is_ok_and(|value| value.is_dir())
    {
        return Err(format!(
            "Directory links are not copied recursively for safety: {}",
            source.display()
        ));
    }
    if metadata.is_dir() {
        std::fs::create_dir(target)
            .map_err(|error| format!("Cannot create {}: {error}", target.display()))?;
        for entry in std::fs::read_dir(source)
            .map_err(|error| format!("Cannot list {}: {error}", source.display()))?
        {
            let entry = entry
                .map_err(|error| format!("Cannot list an item in {}: {error}", source.display()))?;
            copy_path_streaming(
                &entry.path(),
                &target.join(entry.file_name()),
                progress,
                cancel,
                operation_id,
            )?;
        }
        preserve_copy_metadata(source, target)?;
        progress.complete_entry();
        progress.emit("progress", Some(source), false);
        return Ok(());
    }

    progress.emit("progress", Some(source), true);
    let mut input = std::fs::File::open(source)
        .map_err(|error| format!("Cannot open {}: {error}", source.display()))?;
    let mut output = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(target)
        .map_err(|error| format!("Cannot create {}: {error}", target.display()))?;
    let mut buffer = vec![0u8; TRANSFER_BUFFER_SIZE];
    loop {
        if cancel.is_cancelled(Some(operation_id))? {
            return Err("Cancelled".to_string());
        }
        let count = input
            .read(&mut buffer)
            .map_err(|error| format!("Cannot read {}: {error}", source.display()))?;
        if count == 0 {
            break;
        }
        output
            .write_all(&buffer[..count])
            .map_err(|error| format!("Cannot write {}: {error}", target.display()))?;
        progress.add_bytes(count as u64);
        progress.emit("progress", Some(source), false);
    }
    output
        .flush()
        .map_err(|error| format!("Cannot flush {}: {error}", target.display()))?;
    drop(output);
    preserve_copy_metadata(source, target)?;
    progress.complete_entry();
    progress.emit("progress", Some(source), true);
    Ok(())
}

fn preserve_copy_metadata(source: &Path, target: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return rhfiles_core::macos::request(
            serde_json::json!({"action":"metadata", "path":source, "target":target}),
        )
        .map(|_| ());
    }
    let metadata = std::fs::metadata(source).map_err(|e| e.to_string())?;
    let mut options = std::fs::OpenOptions::new();
    #[cfg(windows)]
    options.write(true);
    #[cfg(not(windows))]
    options.read(true); // Unix directories cannot be opened for writing; futimens accepts a read fd.
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.access_mode(0x100).custom_flags(0x0200_0000); // FILE_WRITE_ATTRIBUTES; directories
    }
    let file = options.open(target).map_err(|e| e.to_string())?;
    let mut times = std::fs::FileTimes::new();
    if let Ok(modified) = metadata.modified() {
        times = times.set_modified(modified);
    }
    if let Ok(accessed) = metadata.accessed() {
        times = times.set_accessed(accessed);
    }
    file.set_times(times).map_err(|e| e.to_string())?;
    std::fs::set_permissions(target, metadata.permissions()).map_err(|e| e.to_string())
}

fn emit_initial_operation(
    app: &Task<'_>,
    operation_id: &str,
    operation: &str,
    source: &str,
    destination: &str,
    status: &str,
) {
    let _ = app.emit(
        "op-progress",
        serde_json::json!({
            "operationId": operation_id,
            "operation": operation,
            "src": source,
            "dest": destination,
            "currentPath": source,
            "currentName": display_name(Path::new(source)),
            "bytesTransferred": 0,
            "totalBytes": 0,
            "entriesCompleted": 0,
            "totalEntries": 0,
            "percentage": 0,
            "speed": 0,
            "status": status,
        }),
    );
}

fn check_target_replacement(
    target: &Path,
    overwrite: bool,
    replace_directory: bool,
) -> Result<bool, String> {
    let metadata = match std::fs::symlink_metadata(target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => {
            return Err(format!(
                "Cannot inspect destination {}: {error}",
                target.display()
            ));
        }
    };
    if !overwrite {
        return Err(format!("Destination already exists: {}", target.display()));
    }
    if (metadata.is_dir() || metadata.file_type().is_symlink()) && !replace_directory {
        return Err(format!(
            "RHFILES_FOLDER_REPLACE_REQUIRES_CONFIRMATION: Merge the existing folder, or explicitly authorize replacing the entire directory: {}",
            target.display()
        ));
    }
    Ok(true)
}

fn transfer_with_progress(
    source: String,
    destination: String,
    target_name: Option<String>,
    overwrite: bool,
    replace_directory: bool,
    operation: &'static str,
    operation_id: String,
    app: &Task<'_>,
    cancel: &Task<'_>,
) -> Result<(), String> {
    let source_path = PathBuf::from(&source);
    let destination_path = PathBuf::from(&destination);
    let source_metadata = std::fs::symlink_metadata(&source_path)
        .map_err(|error| format!("Cannot read {}: {error}", source_path.display()))?;
    if !destination_path.is_dir() {
        return Err(format!(
            "Destination folder does not exist: {}",
            destination_path.display()
        ));
    }
    let resolved_name = match target_name {
        Some(name) => {
            validate_target_name(&name)?;
            name
        }
        None => display_name(&source_path),
    };
    let target = destination_path.join(&resolved_name);
    if paths_resolve_to_same_entry(&source_path, &target) {
        if operation == "move" {
            emit_initial_operation(
                app,
                &operation_id,
                operation,
                &source,
                &destination,
                "complete",
            );

            return Ok(());
        }
        return Err("Source and destination are the same".to_string());
    }
    if source_metadata.is_dir()
        && std::fs::canonicalize(&destination_path)
            .ok()
            .zip(std::fs::canonicalize(&source_path).ok())
            .is_some_and(|(destination, source)| destination.starts_with(source))
    {
        return Err("A folder cannot be copied or moved into itself".to_string());
    }
    check_target_replacement(&target, overwrite, replace_directory)?;

    emit_initial_operation(
        app,
        &operation_id,
        operation,
        &source,
        &destination,
        "preparing",
    );

    // A same-volume move without a conflict is an atomic metadata operation. It
    // is safer and much faster than needlessly copying every byte.
    if operation == "move" && !target.exists() {
        match rename_without_replacing(&source_path, &target) {
            Ok(()) => {
                let mut progress = OperationProgress::new(
                    app,
                    operation,
                    &operation_id,
                    &source,
                    &destination,
                    PathTotals {
                        bytes: source_metadata.len(),
                        entries: 1,
                    },
                );
                progress.transferred = progress.total_bytes;
                progress.completed_entries = progress.total_entries;
                progress.emit("complete", Some(&target), true);

                return Ok(());
            }
            Err(_) => {
                // Cross-volume moves and providers that do not support rename
                // fall through to the journaled copy-then-remove path.
            }
        }
    }

    emit_initial_operation(
        app,
        &operation_id,
        operation,
        &source,
        &destination,
        "calculating",
    );
    let mut scanner =
        ReportingScanner::new(app, cancel, &operation_id, operation, &source, &destination);
    scanner.emit(&source_path, true);
    let totals = scanner.scan(&source_path)?;
    let mut progress =
        OperationProgress::new(app, operation, &operation_id, &source, &destination, totals);
    progress.emit("preparing", Some(&source_path), true);

    let staging = hidden_sibling(&destination_path, "partial", &operation_id);
    let backup = check_target_replacement(&target, overwrite, replace_directory)?
        .then(|| hidden_sibling(&destination_path, "backup", &operation_id));
    if staging.exists() || backup.as_ref().is_some_and(|path| path.exists()) {
        return Err(format!(
            "An unfinished RHFiles operation already uses task id {operation_id}"
        ));
    }
    let mut journal = TransferJournal {
        schema_version: 1,
        operation_id: operation_id.clone(),
        operation: operation.to_string(),
        source: source.clone(),
        target: target.to_string_lossy().into_owned(),
        staging: staging.to_string_lossy().into_owned(),
        backup: backup
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned()),
        phase: "copying".to_string(),
    };
    let journal_file = persist_transfer_journal(app, &journal)?;

    if let Err(error) =
        copy_path_streaming(&source_path, &staging, &mut progress, cancel, &operation_id)
    {
        let cleanup_error = remove_path_if_present(&staging).err();
        let _ = std::fs::remove_file(&journal_file);

        progress.emit(
            if error == "Cancelled" {
                "cancelled"
            } else {
                "failed"
            },
            Some(&source_path),
            true,
        );
        return Err(match cleanup_error {
            Some(cleanup) => format!("{error}; partial-output cleanup failed: {cleanup}"),
            None => error,
        });
    }
    if cancel.is_cancelled(Some(&operation_id))? {
        let _ = remove_path_if_present(&staging);
        let _ = std::fs::remove_file(&journal_file);

        progress.emit("cancelled", Some(&source_path), true);
        return Err("Cancelled".to_string());
    }

    journal.phase = "stagingReady".to_string();
    if let Err(error) = persist_json(&journal_file, &journal) {
        let _ = remove_path_if_present(&staging);
        let _ = std::fs::remove_file(&journal_file);
        progress.emit("failed", Some(&source_path), true);
        return Err(error);
    }
    if let Some(backup_path) = &backup {
        journal.phase = "backingUpTarget".to_string();
        if let Err(error) = persist_json(&journal_file, &journal) {
            let _ = remove_path_if_present(&staging);
            let _ = std::fs::remove_file(&journal_file);
            progress.emit("failed", Some(&target), true);
            return Err(error);
        }
        rename_without_replacing(&target, backup_path).map_err(|error| {
            let _ = remove_path_if_present(&staging);
            let _ = std::fs::remove_file(&journal_file);
            format!("Cannot prepare destination {}: {error}", target.display())
        })?;
        // The destination may have changed from a file into a directory while
        // data was copied. Check the entry actually captured by the rename too.
        if let Err(error) = check_target_replacement(backup_path, overwrite, replace_directory) {
            let rollback = rename_without_replacing(backup_path, &target);
            let _ = remove_path_if_present(&staging);
            if rollback.is_ok() {
                let _ = std::fs::remove_file(&journal_file);
            }
            return Err(match rollback {
                Ok(()) => error,
                Err(restore) => format!(
                    "{error}; original destination retained at {}: {restore}",
                    backup_path.display()
                ),
            });
        }
        journal.phase = "targetBackedUp".to_string();
        if let Err(error) = persist_json(&journal_file, &journal) {
            let rollback = rename_without_replacing(backup_path, &target);
            let _ = remove_path_if_present(&staging);
            if rollback.is_ok() {
                let _ = std::fs::remove_file(&journal_file);
            }
            progress.emit("failed", Some(&target), true);
            return Err(match rollback {
                Ok(()) => error,
                Err(rollback_error) => format!(
                    "{error}; the previous destination could not be restored: {rollback_error}"
                ),
            });
        }
    }

    if let Err(error) = rename_without_replacing(&staging, &target) {
        let mut rollback_errors = Vec::new();
        if let Some(backup_path) = &backup {
            if let Err(rollback_error) = rename_without_replacing(backup_path, &target) {
                rollback_errors.push(format!(
                    "could not restore previous destination: {rollback_error}"
                ));
            }
        }
        let _ = remove_path_if_present(&staging);
        if rollback_errors.is_empty() {
            let _ = std::fs::remove_file(&journal_file);
        }

        progress.emit("failed", Some(&target), true);
        return Err(format!(
            "Cannot commit destination {}: {error}{}",
            target.display(),
            if rollback_errors.is_empty() {
                String::new()
            } else {
                format!("; {}", rollback_errors.join("; "))
            }
        ));
    }
    journal.phase = "targetCommitted".to_string();
    if let Err(error) = persist_json(&journal_file, &journal) {
        if operation == "move" {
            let mut rollback_errors = Vec::new();
            if let Err(rollback_error) = remove_path_if_present(&target) {
                rollback_errors.push(rollback_error);
            }
            if let Some(backup_path) = &backup {
                if let Err(rollback_error) = rename_without_replacing(backup_path, &target) {
                    rollback_errors.push(format!(
                        "Cannot restore the previous destination: {rollback_error}"
                    ));
                }
            }
            if rollback_errors.is_empty() {
                let _ = std::fs::remove_file(&journal_file);
            }
            progress.emit("failed", Some(&target), true);
            return Err(if rollback_errors.is_empty() {
                error
            } else {
                format!(
                    "{error}; rollback also failed: {}",
                    rollback_errors.join(" | ")
                )
            });
        }
        if let Some(backup_path) = &backup {
            let _ = remove_path_if_present(backup_path);
        }
        let _ = std::fs::remove_file(&journal_file);
    }

    if operation == "move" {
        progress.emit("cleaning", Some(&source_path), true);
        if let Err(error) = remove_path_if_present(&source_path) {
            if let Some(backup_path) = &backup {
                let _ = remove_path_if_present(backup_path);
            }
            let _ = std::fs::remove_file(&journal_file);

            progress.emit("failed", Some(&source_path), true);
            return Err(format!(
                "The destination copy is complete, but the source could not be fully removed. The destination was kept to avoid data loss: {error}"
            ));
        }
        journal.phase = "sourceRemoved".to_string();
        let _ = persist_json(&journal_file, &journal);
    }

    if let Some(backup_path) = &backup {
        remove_path_if_present(backup_path)?;
    }
    let _ = std::fs::remove_file(&journal_file);

    progress.transferred = progress.total_bytes;
    progress.completed_entries = progress.total_entries;
    progress.emit("complete", Some(&target), true);
    Ok(())
}

fn copy_with_progress(
    src: String,
    dest: String,
    overwrite: Option<bool>,
    replace_directory: Option<bool>,
    target_name: Option<String>,
    operation_id: Option<String>,
    app: Task<'_>,
    cancel: Task<'_>,
) -> Result<(), String> {
    let operation_id = operation_id_or_legacy(operation_id);
    let result = transfer_with_progress(
        src,
        dest,
        target_name,
        overwrite.unwrap_or(false),
        replace_directory.unwrap_or(false),
        "copy",
        operation_id.clone(),
        &app,
        &cancel,
    );

    result
}

fn move_with_progress(
    src: String,
    dest: String,
    overwrite: Option<bool>,
    replace_directory: Option<bool>,
    target_name: Option<String>,
    operation_id: Option<String>,
    app: Task<'_>,
    cancel: Task<'_>,
) -> Result<(), String> {
    let operation_id = operation_id_or_legacy(operation_id);
    let result = transfer_with_progress(
        src,
        dest,
        target_name,
        overwrite.unwrap_or(false),
        replace_directory.unwrap_or(false),
        "move",
        operation_id.clone(),
        &app,
        &cancel,
    );

    result
}

fn recover_remote_source_journal(log: &Path, journal: &TransferJournal) -> OperationRecoveryReport {
    let source = PathBuf::from(&journal.source);
    let capture = journal.backup.as_deref().map(PathBuf::from);
    let result = (|| -> Result<(), String> {
        let captured = capture.as_ref().ok_or("Missing captured source")?;
        let expected = hidden_sibling(
            source.parent().ok_or("Invalid source parent")?,
            "move-source",
            &journal.operation_id,
        );
        if journal.operation != "remoteMoveSource" || !source.is_absolute() || captured != &expected
        {
            return Err("Invalid captured-source recovery record".into());
        }
        if captured.exists() {
            rename_without_replacing(captured, &source).map_err(|e| {
                format!(
                    "Source name occupied; original retained at {}: {e}",
                    captured.display()
                )
            })?;
        }
        std::fs::remove_file(log).map_err(|e| e.to_string())?;
        Ok(())
    })();
    OperationRecoveryReport{operation_id:journal.operation_id.clone(),operation:"move".into(),source:journal.source.clone(),destination:String::new(),outcome:if result.is_ok(){"moveKeptBoth"}else{"recoveryFailed"}.into(),detail:result.err().unwrap_or_else(||"Interrupted source cleanup was not replayed; any captured original was restored into a vacant name.".into()),completed_items:None,total_items:None}
}

fn recover_transfer_journal(
    journal_path: &Path,
    journal: &TransferJournal,
) -> OperationRecoveryReport {
    let source = PathBuf::from(&journal.source);
    let target = PathBuf::from(&journal.target);
    let staging = PathBuf::from(&journal.staging);
    let backup = journal.backup.as_deref().map(PathBuf::from);
    let mut errors = Vec::new();
    // A missing staging file alone is not proof of commit: cleanup or another
    // process could have removed it. Keep the backup on ambiguous recovery.
    let target_was_committed =
        target.exists() && matches!(journal.phase.as_str(), "targetCommitted" | "sourceRemoved");

    if !target.exists() {
        if let Some(backup_path) = backup.as_ref().filter(|path| path.exists()) {
            if let Err(error) = rename_without_replacing(backup_path, &target) {
                errors.push(format!(
                    "Could not restore the previous destination {}: {error}",
                    target.display()
                ));
            }
        }
    }
    if staging.exists() {
        if let Err(error) = remove_path_if_present(&staging) {
            errors.push(error);
        }
    }
    if target.exists() {
        if let Some(backup_path) = backup.as_ref().filter(|path| path.exists()) {
            if !target_was_committed {
                errors.push(format!(
                    "Destination was occupied before commit; previous data retained at {}",
                    backup_path.display()
                ));
            } else if let Err(error) = remove_path_if_present(backup_path) {
                errors.push(error);
            }
        }
    }

    let (outcome, detail) = if !errors.is_empty() {
        ("recoveryFailed", errors.join(" | "))
    } else if journal.operation == "move" && target_was_committed && source.exists() {
        (
            "moveKeptBoth",
            "The destination copy is complete and the source was kept because the app stopped before the move could be finalized.".to_string(),
        )
    } else if target_was_committed {
        (
            "completedAfterRestart",
            "The committed destination was kept and temporary recovery files were cleaned."
                .to_string(),
        )
    } else {
        (
            "partialRemoved",
            "The incomplete temporary destination was removed; the source and previous destination were kept.".to_string(),
        )
    };
    if errors.is_empty() {
        let _ = std::fs::remove_file(journal_path);
    }
    OperationRecoveryReport {
        operation_id: journal.operation_id.clone(),
        operation: journal.operation.clone(),
        source: journal.source.clone(),
        destination: journal.target.clone(),
        outcome: outcome.to_string(),
        detail,
        completed_items: None,
        total_items: None,
    }
}

fn recover_interrupted_operations(app: Task<'_>) -> Result<Vec<OperationRecoveryReport>, String> {
    let directory = operation_journal_dir(&app)?;
    let mut reports = Vec::new();
    for entry in std::fs::read_dir(&directory)
        .map_err(|error| format!("Cannot read operation journal: {error}"))?
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                reports.push(OperationRecoveryReport {
                    operation_id: "unknown".to_string(),
                    operation: "unknown".to_string(),
                    source: String::new(),
                    destination: String::new(),
                    outcome: "recoveryFailed".to_string(),
                    detail: error.to_string(),
                    completed_items: None,
                    total_items: None,
                });
                continue;
            }
        };
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let payload = match std::fs::read(&path) {
            Ok(payload) => payload,
            Err(error) => {
                reports.push(OperationRecoveryReport {
                    operation_id: name,
                    operation: "unknown".to_string(),
                    source: String::new(),
                    destination: String::new(),
                    outcome: "recoveryFailed".to_string(),
                    detail: error.to_string(),
                    completed_items: None,
                    total_items: None,
                });
                continue;
            }
        };
        if name.starts_with("remote-source-") {
            match serde_json::from_slice::<TransferJournal>(&payload) {
                Ok(journal) => reports.push(recover_remote_source_journal(&path, &journal)),
                Err(error) => reports.push(OperationRecoveryReport {
                    operation_id: name,
                    operation: "move".into(),
                    source: String::new(),
                    destination: String::new(),
                    outcome: "recoveryFailed".into(),
                    detail: format!("Unreadable captured-source journal: {error}"),
                    completed_items: None,
                    total_items: None,
                }),
            }
        } else if name.starts_with("transfer-") {
            match serde_json::from_slice::<TransferJournal>(&payload) {
                Ok(journal) => reports.push(recover_transfer_journal(&path, &journal)),
                Err(error) => reports.push(OperationRecoveryReport {
                    operation_id: name,
                    operation: "unknown".to_string(),
                    source: String::new(),
                    destination: String::new(),
                    outcome: "recoveryFailed".to_string(),
                    detail: format!("Unreadable transfer journal: {error}"),
                    completed_items: None,
                    total_items: None,
                }),
            }
        } else if name.starts_with("delete-") {
            match serde_json::from_slice::<DeleteJournal>(&payload) {
                Ok(journal) => {
                    let outcome = if journal.operation == "deletePermanent" {
                        "permanentDeleteInterrupted"
                    } else {
                        "recycleDeleteInterrupted"
                    };
                    let current = journal.current.clone().unwrap_or_default();
                    reports.push(OperationRecoveryReport {
                        operation_id: journal.operation_id,
                        operation: journal.operation,
                        source: current,
                        destination: String::new(),
                        outcome: outcome.to_string(),
                        detail: format!(
                            "{} of {} selected items were completed before RHFiles stopped.",
                            journal.completed.len(),
                            journal.paths.len()
                        ),
                        completed_items: Some(journal.completed.len()),
                        total_items: Some(journal.paths.len()),
                    });
                    let _ = std::fs::remove_file(path);
                }
                Err(error) => reports.push(OperationRecoveryReport {
                    operation_id: name,
                    operation: "delete".to_string(),
                    source: String::new(),
                    destination: String::new(),
                    outcome: "recoveryFailed".to_string(),
                    detail: format!("Unreadable delete journal: {error}"),
                    completed_items: None,
                    total_items: None,
                }),
            }
        }
    }
    Ok(reports)
}

fn batch_rename(renames: Vec<(String, String)>) -> Result<Vec<String>, String> {
    for (_, name) in &renames {
        validate_target_name(name)?;
    }
    let mut completed: Vec<(PathBuf, PathBuf)> = Vec::new();
    for (old_path, new_name) in &renames {
        validate_target_name(new_name)?;
        let p = PathBuf::from(old_path);
        let parent = p.parent().unwrap_or(&p);
        let new_path = parent.join(new_name);
        if p == new_path {
            continue;
        }
        if let Err(error) = rename_without_replacing(&p, &new_path) {
            let mut rollback_errors = Vec::new();
            for (original, renamed) in completed.iter().rev() {
                if let Err(rollback_error) = rename_without_replacing(renamed, original) {
                    rollback_errors.push(rollback_error.to_string());
                }
            }
            return Err(if rollback_errors.is_empty() {
                format!("{old_path}: {error}")
            } else {
                format!(
                    "{old_path}: {error}; rollback also failed: {}",
                    rollback_errors.join(" | ")
                )
            });
        }
        completed.push((p, new_path));
    }
    Ok(Vec::new())
}

fn folder_size(path: String) -> Result<u64, String> {
    enumerator::folder_size(&PathBuf::from(path))
}

fn create_shortcut(target: String, name: String, dest: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        validate_target_name(&name)?;
        return std::os::unix::fs::symlink(&target, Path::new(&dest).join(name))
            .map_err(|e| e.to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let dest_path = PathBuf::from(&dest);
        let lnk_path = dest_path.join(format!("{}.lnk", name));
        let target_str = target.replace("'", "''");
        let script = format!(
            "$ws = New-Object -ComObject WScript.Shell; $sc = $ws.CreateShortcut('{}'); $sc.TargetPath = '{}'; $sc.Save()",
            lnk_path.to_string_lossy(),
            target_str
        );
        std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (target, name, dest);
        Err("Not supported".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interrupted_remote_move_cleanup_only_restores_into_vacant_names() {
        for occupied in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let source = root.path().join("source");
            let captured = hidden_sibling(root.path(), "move-source", "remote-owned-test");
            std::fs::write(&captured, b"original").unwrap();
            if occupied {
                std::fs::write(&source, b"new arrival").unwrap();
            }
            let log = root.path().join("remote-source-owned.json");
            std::fs::write(&log, b"owned record").unwrap();
            let record = TransferJournal {
                schema_version: 1,
                operation_id: "remote-owned-test".into(),
                operation: "remoteMoveSource".into(),
                source: source.to_string_lossy().into_owned(),
                target: String::new(),
                staging: String::new(),
                backup: Some(captured.to_string_lossy().into_owned()),
                phase: "sourceCaptured".into(),
            };
            let report = recover_remote_source_journal(&log, &record);
            if occupied {
                assert_eq!(report.outcome, "recoveryFailed");
                assert_eq!(std::fs::read(&source).unwrap(), b"new arrival");
                assert_eq!(std::fs::read(&captured).unwrap(), b"original");
                assert!(log.exists());
            } else {
                assert_eq!(report.outcome, "moveKeptBoth");
                assert_eq!(std::fs::read(&source).unwrap(), b"original");
                assert!(!captured.exists());
                assert!(!log.exists());
            }
        }
    }

    #[test]
    fn new_folder_returns_exact_unique_path_and_preserves_old_directory() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-new-folder-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(root.join("New Folder")).unwrap();
        std::fs::write(root.join("New Folder/user.txt"), b"keep").unwrap();
        let created = new_folder(root.to_string_lossy().into(), None).unwrap();
        assert_eq!(PathBuf::from(created), root.join("New Folder (1)"));
        assert_eq!(
            std::fs::read(root.join("New Folder/user.txt")).unwrap(),
            b"keep"
        );
        let localized =
            new_folder(root.to_string_lossy().into(), Some("新建文件夹".into())).unwrap();
        assert_eq!(PathBuf::from(localized), root.join("新建文件夹"));
        let localized_second =
            new_folder(root.to_string_lossy().into(), Some("新建文件夹".into())).unwrap();
        assert_eq!(PathBuf::from(localized_second), root.join("新建文件夹 (1)"));
        assert!(new_folder(root.to_string_lossy().into(), Some("../escape".into())).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copied_files_and_directories_preserve_modification_time() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-copy-times-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let source = root.join("source");
        let target = root.join("target");
        std::fs::write(&source, b"data").unwrap();
        std::fs::write(&target, b"data").unwrap();
        let modified = UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        std::fs::File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
        preserve_copy_metadata(&source, &target).unwrap();
        assert_eq!(
            std::fs::metadata(&target).unwrap().modified().unwrap(),
            modified
        );
        let a = root.join("a");
        let b = root.join("b");
        std::fs::create_dir(&a).unwrap();
        std::fs::create_dir(&b).unwrap();
        preserve_copy_metadata(&a, &b).unwrap();
        assert_eq!(
            std::fs::metadata(&a).unwrap().modified().unwrap(),
            std::fs::metadata(&b).unwrap().modified().unwrap()
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn same_file_is_detected_across_windows_path_casing() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-same-path-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let original = root.join("MixedCase.txt");
        let alternate = root.join("MIXEDCASE.TXT");
        std::fs::write(&original, b"same").unwrap();
        assert!(paths_resolve_to_same_entry(&original, &alternate));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "uses the Windows Recycle Bin"]
    fn deleted_file_can_be_restored_to_its_original_path() {
        let unique = format!(
            "rhfiles-recycle-undo-{}-{}.txt",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let path = std::env::temp_dir().join(unique);
        std::fs::write(&path, b"RHFiles undo test").unwrap();

        enumerator::delete_to_recycle_bin(&path).unwrap();
        assert!(!path.exists(), "test file should be in the Recycle Bin");
        restore_recycled_files_windows(vec![path.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"RHFiles undo test");

        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn exact_move_round_trips_and_never_overwrites() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-exact-move-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let source = root.join("source.txt");
        let target = root.join("target.txt");
        std::fs::write(&source, b"source").unwrap();
        std::fs::write(&target, b"target").unwrap();

        assert!(move_path_to_exact(&source, &target).is_err());
        assert_eq!(std::fs::read(&source).unwrap(), b"source");
        assert_eq!(std::fs::read(&target).unwrap(), b"target");

        std::fs::remove_file(&target).unwrap();
        move_path_to_exact(&source, &target).unwrap();
        move_path_to_exact(&target, &source).unwrap();
        assert_eq!(std::fs::read(&source).unwrap(), b"source");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn exact_copy_preserves_timestamps_and_rejects_recursion_without_touching_existing_data() {
        let root = std::env::temp_dir().join(format!("rhfiles-exact-copy-{}", std::process::id()));
        let source = root.join("source");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::write(source.join("data.txt"), b"source").unwrap();
        let timestamp = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1234567890);
        std::fs::OpenOptions::new()
            .write(true)
            .open(source.join("data.txt"))
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(timestamp))
            .unwrap();
        let target = root.join("target");
        copy_path_to_exact(&source, &target).unwrap();
        assert_eq!(
            std::fs::metadata(target.join("data.txt"))
                .unwrap()
                .modified()
                .unwrap(),
            timestamp
        );
        assert!(copy_path_to_exact(&source, &source.join("child")).is_err());
        assert!(!source.join("child").exists());
        assert!(copy_path_to_exact(&source, &target).is_err());
        assert_eq!(std::fs::read(target.join("data.txt")).unwrap(), b"source");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn permanent_delete_removes_files_and_folders_without_recycle_tracking() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-permanent-delete-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let file = root.join("file.txt");
        let folder = root.join("folder");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(&file, b"permanent").unwrap();
        std::fs::write(folder.join("nested.txt"), b"permanent").unwrap();

        let totals = scan_path(&root).unwrap();
        assert_eq!(totals.entries, 4);
        assert_eq!(totals.bytes, 18);
        enumerator::delete_permanently(&file).unwrap();
        enumerator::delete_permanently(&folder).unwrap();
        assert!(!file.exists());
        assert!(!folder.exists());

        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn interrupted_copy_removes_staging_and_preserves_existing_destination() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-copy-recovery-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let source = root.join("source.txt");
        let target = root.join("target.txt");
        let staging = root.join("partial.tmp");
        let journal_file = root.join("journal.json");
        std::fs::write(&source, b"source").unwrap();
        std::fs::write(&target, b"previous").unwrap();
        std::fs::write(&staging, b"partial").unwrap();
        std::fs::write(&journal_file, b"journal").unwrap();
        let journal = TransferJournal {
            schema_version: 1,
            operation_id: "recovery-test".to_string(),
            operation: "copy".to_string(),
            source: source.to_string_lossy().into_owned(),
            target: target.to_string_lossy().into_owned(),
            staging: staging.to_string_lossy().into_owned(),
            backup: None,
            phase: "copying".to_string(),
        };

        let report = recover_transfer_journal(&journal_file, &journal);
        assert_eq!(report.outcome, "partialRemoved");
        assert_eq!(std::fs::read(&target).unwrap(), b"previous");
        assert!(source.exists());
        assert!(!staging.exists());
        assert!(!journal_file.exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn interrupted_move_keeps_complete_source_and_destination() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-move-recovery-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let source = root.join("source.txt");
        let target = root.join("target.txt");
        let staging = root.join("missing-partial.tmp");
        let backup = root.join("backup.tmp");
        let journal_file = root.join("journal.json");
        std::fs::write(&source, b"source").unwrap();
        std::fs::write(&target, b"source").unwrap();
        std::fs::write(&backup, b"previous").unwrap();
        std::fs::write(&journal_file, b"journal").unwrap();
        let journal = TransferJournal {
            schema_version: 1,
            operation_id: "recovery-test".to_string(),
            operation: "move".to_string(),
            source: source.to_string_lossy().into_owned(),
            target: target.to_string_lossy().into_owned(),
            staging: staging.to_string_lossy().into_owned(),
            backup: Some(backup.to_string_lossy().into_owned()),
            phase: "targetCommitted".to_string(),
        };

        let report = recover_transfer_journal(&journal_file, &journal);
        assert_eq!(report.outcome, "moveKeptBoth");
        assert_eq!(std::fs::read(&source).unwrap(), b"source");
        assert_eq!(std::fs::read(&target).unwrap(), b"source");
        assert!(!backup.exists());
        assert!(!journal_file.exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}

rhfiles_desktop_contract::provider!("desktop-files", |task, op, input| {
    match op {
        "get_drives" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(get_drives()?)).map_err(|e| e.to_string())
        }
        "parent_path" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(parent_path(path)?)).map_err(|e| e.to_string())
        }
        "delete_file" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(delete_file(path)?)).map_err(|e| e.to_string())
        }
        "delete_files" => {
            let (paths, operation_id): (Vec<String>, Option<String>) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(delete_files(paths, operation_id, task, task)))
                .map_err(|e| e.to_string())
        }
        "delete_files_permanently" => {
            let (paths, operation_id): (Vec<String>, Option<String>) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(delete_files_permanently(paths, operation_id, task, task)))
                .map_err(|e| e.to_string())
        }
        "restore_recycled_files" => {
            let (paths,): (Vec<String>,) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(restore_recycled_files(paths)?)).map_err(|e| e.to_string())
        }
        "rename_file" => {
            let (path, new_name): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(rename_file(path, new_name)?)).map_err(|e| e.to_string())
        }
        "inspect_rename_target" => {
            let (path, new_name): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(inspect_rename_target(path, new_name)?)).map_err(|e| e.to_string())
        }
        "new_folder" => {
            let (parent, base_name): (String, Option<String>) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(new_folder(parent, base_name)?)).map_err(|e| e.to_string())
        }
        "copy_path" => {
            let (src, dest): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(copy_path(src, dest)?)).map_err(|e| e.to_string())
        }
        "move_path_cmd" => {
            let (src, dest): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(move_path_cmd(src, dest)?)).map_err(|e| e.to_string())
        }
        "copy_path_exact" => {
            let (src, dest): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(copy_path_exact(src, dest)?)).map_err(|e| e.to_string())
        }
        "move_path_exact" => {
            let (src, dest): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(move_path_exact(src, dest)?)).map_err(|e| e.to_string())
        }
        "move_paths_exact" => {
            let (moves,): (Vec<(String, String)>,) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(move_paths_exact(moves)?)).map_err(|e| e.to_string())
        }
        "copy_with_progress" => {
            let (src, dest, overwrite, replace_directory, target_name, operation_id): (
                String,
                String,
                Option<bool>,
                Option<bool>,
                Option<String>,
                Option<String>,
            ) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(copy_with_progress(
                    src,
                    dest,
                    overwrite,
                    replace_directory,
                    target_name,
                    operation_id,
                    task,
                    task,
                )?),
            )
            .map_err(|e| e.to_string())
        }
        "move_with_progress" => {
            let (src, dest, overwrite, replace_directory, target_name, operation_id): (
                String,
                String,
                Option<bool>,
                Option<bool>,
                Option<String>,
                Option<String>,
            ) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(move_with_progress(
                    src,
                    dest,
                    overwrite,
                    replace_directory,
                    target_name,
                    operation_id,
                    task,
                    task,
                )?),
            )
            .map_err(|e| e.to_string())
        }
        "recover_interrupted_operations" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(recover_interrupted_operations(task)?)).map_err(|e| e.to_string())
        }
        "batch_rename" => {
            let (renames,): (Vec<(String, String)>,) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(batch_rename(renames)?)).map_err(|e| e.to_string())
        }
        "folder_size" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(folder_size(path)?)).map_err(|e| e.to_string())
        }
        "create_shortcut" => {
            let (target, name, dest): (String, String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(create_shortcut(target, name, dest)?)).map_err(|e| e.to_string())
        }
        "validate_target_name" => {
            let (name,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(validate_target_name(&name)?)).map_err(|e| e.to_string())
        }
        "commit_remote_download" => {
            let (source, staging, target, expected, id): (
                String,
                PathBuf,
                PathBuf,
                Option<String>,
                String,
            ) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(commit_remote_download(
                    &task,
                    &source,
                    &staging,
                    &target,
                    expected.as_deref(),
                    &id,
                )?),
            )
            .map_err(|e| e.to_string())
        }
        "remove_local_transferred_file" => {
            let (path, expected, id, directory): (PathBuf, String, String, bool) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(remove_local_transferred_file(&task, &path, &expected, &id, directory)?),
            )
            .map_err(|e| e.to_string())
        }
        "plan_folder_merge" => {
            let (src, dest, operation, operation_id): (String, String, String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(
                &(plan_folder_merge(src, dest, operation, operation_id, task, task)?),
            )
            .map_err(|e| e.to_string())
        }
        "remove_empty_merge_folders" => {
            let (paths,): (Vec<String>,) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(remove_empty_merge_folders(paths)?)).map_err(|e| e.to_string())
        }
        "ensure_merge_folder" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(ensure_merge_folder(path)?)).map_err(|e| e.to_string())
        }
        _ => Err(format!("Unsupported desktop-files operation: {op}")),
    }
});
