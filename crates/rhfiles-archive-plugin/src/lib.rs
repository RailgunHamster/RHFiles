mod archive;
#[cfg(test)]
#[path = "../../../src-tauri/src/test_support.rs"]
mod test_support;
mod types;

use archive::*;
use rhfiles_module_abi::{self as abi, RequestV1, ServiceV1, TaskV1, BAD_ABI};
use serde_json::Value;
use std::{ffi::c_void, mem::size_of, path::Path};

/// References to the operation's cancellation and progress endpoints live
/// only for this call. Reader threads feed the calling worker through a queue.
struct Task<'a> {
    tool: Option<String>,
    callbacks: Option<&'a TaskV1>,
}
impl Task<'_> {
    #[cfg(test)]
    fn fixture(tool: String) -> Self {
        Self {
            tool: Some(tool),
            callbacks: None,
        }
    }
    fn cancelled(&self) -> Result<bool, String> {
        let Some(t) = self.callbacks else {
            return Ok(false);
        };
        match t.cancelled.map(|f| unsafe { f(t.context) }) {
            Some(0) | None => Ok(false),
            Some(1) => Ok(true),
            _ => Err("取消状态不可用".into()),
        }
    }
    fn progress(&self, value: Value) -> Result<(), String> {
        if let Some(t) = self.callbacks {
            if let Some(emit) = t.progress {
                let bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
                if unsafe { emit(t.context, bytes.as_slice().into()) } != 1 {
                    return Err("无法发送解压进度".into());
                }
            }
        }
        Ok(())
    }
}
fn selected(
    task: &Task,
    path: String,
    entry: Option<String>,
    password: Option<String>,
) -> Result<Vec<types::ArchiveEntry>, String> {
    selected_manifest(
        task,
        Path::new(&path),
        entry.as_deref(),
        password.as_deref(),
    )
}
unsafe extern "C" fn invoke(_: *const c_void, request: *const RequestV1) -> i32 {
    let Some(r) = request.as_ref() else {
        return BAD_ABI;
    };
    if r.version != 1
        || r.size < size_of::<RequestV1>() as u32
        || r.input.len != size_of::<TaskV1>()
        || r.input.data.is_null()
    {
        return BAD_ABI;
    }
    let callbacks = r.input.data.cast::<TaskV1>().read_unaligned();
    let Some(tool) = callbacks
        .tool
        .view()
        .and_then(|b| std::str::from_utf8(b).ok())
    else {
        return BAD_ABI;
    };
    let task = &Task {
        tool: (!tool.is_empty()).then(|| tool.to_owned()),
        callbacks: Some(&callbacks),
    };
    let input = RequestV1 {
        input: callbacks.arguments,
        ..*r
    };
    abi::serve_json(&input, |op, bytes| {
        abi::json_commands!(@with (task) op,bytes;
            list_archive(path:String), archive_encryption_probe(path:String),
            verify_archive_password(path:String,entry:String,password:String),
            inspect_archive_extraction(path:String,dest:String,entry_path:Option<String>,password:Option<String>),
            selected(path:String,entry:Option<String>,password:Option<String>),
            extract_archive(path:String,dest:String,entry_path:Option<String>,password:Option<String>,operation_id:Option<String>,overwrite:Option<String>),
            create_archive(sources:Vec<String>,dest:String),extract_7z(archive:String,dest:String,password:Option<String>,operation_id:Option<String>,overwrite:Option<String>),
            create_7z(sources:Vec<String>,archive:String),is_7z_available()
        )
    })
}
#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, size: usize) -> i32 {
    abi::export(out, size, b"archive-engine", invoke)
}
