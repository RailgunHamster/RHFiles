use crate::types::{ArchiveEntry, CancelFlag};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::Path;
fn find_7z() -> Option<String> {
    #[cfg(windows)]
    if let Some(root) = rhfiles_plugin_updates::host::runtime_directory("sevenzip") {
        return Some(root.join("7z.exe").to_string_lossy().into_owned());
    }
    #[cfg(target_os = "macos")]
    return crate::macos::archive_tool().map(|p| p.to_string_lossy().into_owned());
    // Prefer the copy bundled with RHFiles: portable builds keep 7z.exe and
    // its engine 7z.dll next to RHFiles.exe. Both must exist, 7z.exe alone
    // cannot run.
    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(dir) = current_exe.parent() {
            let bundled = dir.join("7z.exe");
            if bundled.is_file() && dir.join("7z.dll").is_file() {
                return Some(bundled.to_string_lossy().into_owned());
            }
        }
    }
    let candidates = [
        r"C:\Program Files\7-Zip\7z.exe",
        r"C:\Program Files (x86)\7-Zip\7z.exe",
    ];
    for c in &candidates {
        if Path::new(c).exists() {
            return Some(c.to_string());
        }
    }
    let mut command = std::process::Command::new("where");
    command.arg("7z.exe");
    #[cfg(target_os = "windows")]
    command.creation_flags(0x0800_0000);
    command.output().ok().and_then(|o| {
        if o.status.success() {
            String::from_utf8(o.stdout)
                .ok()
                .map(|s| s.trim().to_string())
        } else {
            None
        }
    })
}

struct CancelClearGuard<'a> {
    cancel: &'a CancelFlag,
    operation_id: &'a str,
}

impl Drop for CancelClearGuard<'_> {
    fn drop(&mut self) {
        self.cancel.clear(Some(self.operation_id));
    }
}

use rhfiles_module_abi::{Bytes, TaskV1};
use rhfiles_modules::{
    native::{self, Reply},
    seed::Seed,
};
use serde_json::{json, Value};
use std::ffi::c_void;
use tauri::{Emitter, Manager};

static PROVIDER: Seed = Seed::new("archive-engine", "rhfiles_archive_plugin");
struct Progress<'a> {
    app: &'a tauri::AppHandle,
    cancel: &'a CancelFlag,
    id: &'a str,
}
unsafe extern "C" fn cancelled(context: *const c_void) -> i32 {
    let p = unsafe { &*context.cast::<Progress>() };
    p.cancel
        .is_cancelled(Some(p.id))
        .map(i32::from)
        .unwrap_or(-1)
}
unsafe extern "C" fn emit(context: *const c_void, bytes: Bytes) -> i32 {
    let p = unsafe { &*context.cast::<Progress>() };
    let Some(value) = (unsafe { bytes.view() })
        .and_then(|b| serde_json::from_slice::<Value>(b).ok())
    else {
        return 0;
    };
    if value["operationId"].as_str() != Some(p.id) {
        return 0;
    }
    i32::from(p.app.emit("op-progress", value).is_ok())
}
fn invoke(op: &str, args: &Value, progress: Option<&Progress>) -> Result<Value, String> {
    let factory = PROVIDER.factory()?;
    let args = serde_json::to_vec(args).map_err(|e| e.to_string())?;
    let tool = if op == "create_archive" {
        None
    } else {
        find_7z()
    }
    .unwrap_or_default();
    let task = TaskV1 {
        arguments: args.as_slice().into(),
        tool: tool.as_bytes().into(),
        context: progress.map_or(std::ptr::null(), |p| std::ptr::from_ref(p).cast()),
        cancelled: progress.map(|_| cancelled as _),
        progress: progress.map(|_| emit as _),
    };
    match unsafe { native::call_record(factory, op, &task) } {
        Some(Reply::Json(output)) => serde_json::from_slice(&output).map_err(|e| e.to_string()),
        Some(Reply::Error(error)) => Err(error),
        _ => Err("压缩插件未返回有效结果".into()),
    }
}
pub(crate) fn selected_manifest(
    path: &Path,
    entry: Option<&str>,
    password: Option<&str>,
) -> Result<Vec<ArchiveEntry>, String> {
    serde_json::from_value(invoke(
        "selected",
        &json!({"path":path,"entry":entry,"password":password}),
        None,
    )?)
    .map_err(|e| e.to_string())
}
async fn execute(
    op: &'static str,
    request: tauri::ipc::Request<'_>,
    app: tauri::AppHandle,
) -> Result<Value, String> {
    let tauri::ipc::InvokeBody::Json(args) = request.body() else {
        return Err("Expected JSON arguments".into());
    };
    let args = args.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cancel = app.state::<CancelFlag>();
        match op {
            "extract_archive" | "extract_7z" => {
                let id = args["operationId"].as_str().unwrap_or("legacy");
                cancel.reset(Some(id))?;
                let _clear = CancelClearGuard {
                    cancel: &cancel,
                    operation_id: id,
                };
                invoke(
                    op,
                    &args,
                    Some(&Progress {
                        app: &app,
                        cancel: &cancel,
                        id,
                    }),
                )
            }
            "create_archive" | "create_7z" => {
                let _operation = cancel.begin("compress")?;
                invoke(op, &args, None)
            }
            _ => invoke(op, &args, None),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
macro_rules! commands {
    ($( $op:ident ),+ $(,)?) => {$(
        #[tauri::command]
        pub async fn $op(request:tauri::ipc::Request<'_>,app:tauri::AppHandle)->Result<Value,String>{
            execute(stringify!($op),request,app).await
        }
    )+}
}
commands!(
    list_archive,
    archive_encryption_probe,
    verify_archive_password,
    inspect_archive_extraction,
    extract_archive,
    create_archive,
    extract_7z,
    create_7z,
    is_7z_available
);
