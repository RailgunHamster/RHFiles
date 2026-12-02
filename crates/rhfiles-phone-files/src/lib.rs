mod batch;
#[path = "../../../android/src-tauri/src/fs_ops.rs"]
mod entry;
mod files;
mod thumbnail;

use files::*;
use rhfiles_module_abi::{self as abi, PhoneFilesV1, RequestV1, ServiceV1, BAD_ABI};
use std::{ffi::c_void, mem::size_of};
use thumbnail::read_thumbnail;

mod log {
    use rhfiles_module_abi::LogMessage;
    use std::cell::Cell;
    thread_local! { static SINK: Cell<Option<LogMessage>> = const { Cell::new(None) }; }
    pub struct Guard(Option<LogMessage>);
    impl Drop for Guard {
        fn drop(&mut self) {
            SINK.set(self.0);
        }
    }
    pub fn bind(sink: Option<LogMessage>) -> Guard {
        Guard(SINK.replace(sink))
    }
    fn write(level: u32, scope: &str, message: String) {
        if let Some(sink) = SINK.get() {
            unsafe { sink(level, scope.as_bytes().into(), message.as_bytes().into()) }
        }
    }
    pub fn info(s: &str, m: String) {
        write(0, s, m)
    }
    pub fn warn(s: &str, m: String) {
        write(1, s, m)
    }
    pub fn error(s: &str, m: String) {
        write(2, s, m)
    }
}

unsafe extern "C" fn invoke(_: *const c_void, request: *const RequestV1) -> i32 {
    let Some(r) = request.as_ref() else {
        return BAD_ABI;
    };
    if r.version != 1
        || r.size < size_of::<RequestV1>() as u32
        || r.input.data.is_null()
        || r.input.len != size_of::<PhoneFilesV1>()
    {
        return BAD_ABI;
    }
    let call = r.input.data.cast::<PhoneFilesV1>().read_unaligned();
    let _log = log::bind(call.log);
    let input = RequestV1 {
        input: call.arguments,
        ..*r
    };
    if r.operation.view() == Some(b"list_dir_batch") {
        let (Some(encode), Some(bytes), Some(write)) =
            (call.encode, call.arguments.view(), r.write)
        else {
            return BAD_ABI;
        };
        #[derive(serde::Deserialize)]
        struct Args {
            path: String,
        }
        let result = std::panic::catch_unwind(|| {
            let args: Args = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
            batch::listing(args.path, encode, &input)
        });
        return match result {
            Ok(Ok(status)) => status,
            Ok(Err(message)) if write(r.context, message.as_bytes().into()) == 1 => -2,
            _ => BAD_ABI,
        };
    }
    abi::serve_json(&input, |op, bytes| {
        abi::json_commands!(op,bytes;
            list_dir(path:String), create_directory(parent:String,name:String),
            create_file(parent:String,name:String),rename_entry(path:String,new_name:String),entry_exists(path:String),
            delete_entries(paths:Vec<String>,permanent:bool),copy_entries(sources:Vec<String>,destination:String),
            move_entries(sources:Vec<String>,destination:String),file_hash(path:String,algorithm:Option<String>),
            read_text_preview(path:String,max_bytes:Option<u64>),read_thumbnail(path:String,max_edge:Option<u32>)
        )
    })
}
#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, size: usize) -> i32 {
    abi::export(out, size, b"phone-files", invoke)
}
