//! Desktop services share serialized values, not Rust object layouts.
//! Task callbacks are borrowed only for the duration of one synchronous call.
pub use rhfiles_module_abi as abi;
use serde::Serialize;
use std::path::PathBuf;

#[derive(Clone, Copy)]
pub struct Task<'a>(&'a abi::TaskV1);

impl<'a> Task<'a> {
    /// # Safety
    /// The runtime owns the record and all its fields for this invocation.
    pub unsafe fn borrow(record: &'a abi::TaskV1) -> Self {
        Self(record)
    }
    pub fn path(self) -> Result<Option<PathBuf>, String> {
        let bytes = unsafe { self.0.tool.view() }.ok_or("Missing tool context")?;
        serde_json::from_slice(bytes).map_err(|e| e.to_string())
    }
    pub fn is_cancelled(&self, _: Option<&str>) -> Result<bool, String> {
        match self.0.cancelled.map(|f| unsafe { f(self.0.context) }) {
            Some(0) => Ok(false),
            Some(1) => Ok(true),
            _ => Err("No task cancellation context".into()),
        }
    }
    pub fn emit(&self, event: &str, value: impl Serialize) -> Result<(), String> {
        let send = self.0.progress.ok_or("Missing task event sink")?;
        let bytes = serde_json::to_vec(&(event, value)).map_err(|e| e.to_string())?;
        if unsafe { send(self.0.context, bytes.as_slice().into()) } == 1 {
            Ok(())
        } else {
            Err("Task event rejected".into())
        }
    }
}

/// Only private calls issued by the typed desktop host carry TaskV1. The
/// public command manifest stays empty, so a WebView cannot supply pointers.
#[macro_export]
macro_rules! provider {
    ($id:literal, |$task:ident,$op:ident,$input:ident| $body:block) => {
        unsafe extern "C" fn invoke(
            _: *const std::ffi::c_void,
            req: *const $crate::abi::RequestV1,
        ) -> i32 {
            use $crate::abi;
            unsafe {
                abi::serve_json(req, |name, raw| {
                    let Some($op) = name.strip_prefix("desktop.task/") else {
                        return Ok(None);
                    };
                    if raw.len() != std::mem::size_of::<abi::TaskV1>()
                        || !raw.as_ptr().cast::<abi::TaskV1>().is_aligned()
                    {
                        return Err("Invalid desktop task record".into());
                    }
                    let record = &*raw.as_ptr().cast::<abi::TaskV1>();
                    let $input = record.arguments.view().ok_or("Missing task arguments")?;
                    let $task = $crate::Task::borrow(record);
                    let _ = &$task;
                    let result: Result<Vec<u8>, String> = (|| $body)();
                    result.map(Some)
                })
            }
        }
        #[unsafe(no_mangle)]
        pub unsafe extern "C" fn rhfiles_plugin_factory_v1(
            out: *mut $crate::abi::ServiceV1,
            size: usize,
        ) -> i32 {
            unsafe { $crate::abi::export(out, size, $id.as_bytes(), invoke) }
        }
    };
}
#[derive(Serialize, serde::Deserialize, Clone)]
pub struct FileInfo {
    pub name: String,
    pub path: String,
    pub extension: String,
    pub is_dir: bool,
    pub is_hidden: bool,
    pub is_system: bool,
    pub is_dot: bool,
    pub size: u64,
    pub size_display: String,
    pub modified: String,
    pub created: String,
    pub modified_ts: i64,
    pub created_ts: i64,
    pub folder_size: Option<u64>,
}

#[derive(Serialize, serde::Deserialize, Clone)]
pub struct DriveInfoSer {
    pub letter: String,
    pub label: String,
    pub free: String,
    pub path: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Serialize, serde::Deserialize, Clone)]
pub struct TreeEntry {
    pub name: String,
    pub path: String,
    pub has_children: bool,
    pub is_hidden: bool,
    pub is_system: bool,
    pub is_dot: bool,
}

#[derive(Serialize, serde::Deserialize, Clone)]
pub struct ArchiveEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: String,
    pub encrypted: bool,
}

#[derive(Serialize, serde::Deserialize)]
pub struct FilePreview {
    pub preview_type: String,
    pub text_content: Option<String>,
    pub truncated: bool,
    pub image_data: Option<String>,
    pub size: u64,
}

#[derive(Serialize, serde::Deserialize)]
pub struct FileDetailInfo {
    pub name: String,
    pub path: String,
    pub extension: String,
    pub is_dir: bool,
    pub size: u64,
    pub size_display: String,
    pub folder_size: Option<u64>,
    pub folder_size_display: Option<String>,
    pub modified: String,
    pub created: String,
    pub readonly: bool,
    pub attributes: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct NetworkFavorite {
    pub id: i64,
    pub protocol: String,
    pub host: String,
    pub port: i32,
    pub path: String,
    pub username: String,
    pub display_name: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub struct RecentItem {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub ext: String,
    pub access_count: i32,
    pub last_accessed: String,
}

#[derive(Serialize, serde::Deserialize)]
pub struct I18nFileInfo {
    pub code: String,
    pub name: String,
    pub url: String,
}

pub fn format_size(bytes: u64) -> String {
    let b = bytes as f64;
    if b < 1024.0 {
        format!("{} B", bytes)
    } else if b < 1024.0 * 1024.0 {
        format!("{:.1} KB", b / 1024.0)
    } else if b < 1024.0 * 1024.0 * 1024.0 {
        format!("{:.1} MB", b / (1024.0 * 1024.0))
    } else {
        format!("{:.1} GB", b / (1024.0 * 1024.0 * 1024.0))
    }
}

#[cfg(feature = "database")]
pub mod schema;
pub mod text;
