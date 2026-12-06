//! C99 interface shared by the shell and independently built providers.
use std::{ffi::c_void, mem::size_of};
pub const V1: u32 = 1;
pub const HOST_V1: u32 = 1;
pub const DESKTOP_BOOT_V1: u32 = 1;
pub const DESKTOP_MODE_RUN: u32 = 0;
pub const DESKTOP_MODE_UNINSTALL: u32 = 1;
pub const BAD_ABI: i32 = -1;
pub const MANIFEST_OP: &str = "__rhfiles.manifest";
pub const INIT_HOST_OP: &str = "__rhfiles.init_host";

#[derive(Clone, Copy)]
#[repr(C)]
pub struct Bytes {
    pub data: *const u8,
    pub len: usize,
}

impl From<&[u8]> for Bytes {
    fn from(bytes: &[u8]) -> Self {
        Self {
            data: bytes.as_ptr(),
            len: bytes.len(),
        }
    }
}

#[repr(C)]
pub struct RequestV1 {
    pub size: u32,
    pub version: u32,
    pub operation: Bytes,
    pub input: Bytes,
    pub context: *mut c_void,
    pub write: Option<unsafe extern "C" fn(*mut c_void, Bytes) -> i32>,
}

#[repr(C)]
pub struct ServiceV1 {
    pub size: u32,
    pub version: u32,
    pub name: Bytes,
    pub context: *const c_void,
    pub invoke: Option<unsafe extern "C" fn(*const c_void, *const RequestV1) -> i32>,
}

/// Additive thin-shell host callback table passed via `INIT_HOST_OP` so
/// hot-updated native engines can call host primitives (windows, events, tray).
#[repr(C)]
pub struct HostV1 {
    pub size: u32,
    pub version: u32,
    pub context: *const c_void,
    pub invoke: Option<unsafe extern "C" fn(*const c_void, *const RequestV1) -> i32>,
}

/// Launch parameters handed from the thin desktop launcher EXE into the
/// selected `desktop-runtime` dynamic library.
#[repr(C)]
pub struct DesktopBootV1 {
    pub size: u32,
    pub version: u32,
    pub mode: u32,
    pub launcher_guarded: u32,
    pub rolled_back: u32,
    pub selected_sequence: u64,
    pub selected_revision: Bytes,
    pub diagnostic: Bytes,
}

/// Local JNI references valid on the calling thread until start returns.
/// The provider creates its own JavaVM/global reference for group callbacks.
#[repr(C)]
pub struct AndroidServiceStart {
    pub env: *mut c_void,
    pub config: *mut c_void,
    pub authority: *mut c_void,
}

pub type Factory = unsafe extern "C" fn(*mut ServiceV1, usize) -> i32;

/// The group authority belongs to the desktop process and outlives the
/// listener's worker threads. Only borrowed, encoded requests cross this ABI.
#[repr(C)]
pub struct DesktopServiceStart {
    pub config: Bytes,
    pub authority: Option<Factory>,
}

/// The shell owns cancellation and progress for a synchronous task, including
/// one executing on a blocking worker. Callbacks must return before invoke
/// returns. The tool path is chosen by the shell for the current platform.
#[repr(C)]
pub struct TaskV1 {
    pub arguments: Bytes,
    pub tool: Bytes,
    pub context: *const c_void,
    pub cancelled: Option<unsafe extern "C" fn(*const c_void) -> i32>,
    pub progress: Option<unsafe extern "C" fn(*const c_void, Bytes) -> i32>,
}

pub type EncodeDirectory = unsafe extern "C" fn(*const directory::View, *const RequestV1) -> i32;
pub type LogMessage = unsafe extern "C" fn(u32, Bytes, Bytes);
#[repr(C)]
pub struct PhoneFilesV1 {
    pub arguments: Bytes,
    pub encode: Option<EncodeDirectory>,
    pub log: Option<LogMessage>,
}

impl Bytes {
    /// # Safety
    /// The provider guarantees this memory is readable for the returned lifetime.
    pub unsafe fn view<'a>(self) -> Option<&'a [u8]> {
        if self.len == 0 {
            return Some(&[]);
        }
        if self.data.is_null() || self.len > isize::MAX as usize {
            return None;
        }
        Some(std::slice::from_raw_parts(self.data, self.len))
    }
}

/// # Safety
/// The caller owns the output buffer. The callback and name must remain
/// callable for the lifetime of the application process.
pub unsafe fn export(
    out: *mut ServiceV1,
    capacity: usize,
    name: &'static [u8],
    invoke: unsafe extern "C" fn(*const c_void, *const RequestV1) -> i32,
) -> i32 {
    if out.is_null() || capacity < size_of::<ServiceV1>() {
        return BAD_ABI;
    }
    out.write(ServiceV1 {
        size: size_of::<ServiceV1>() as u32,
        version: V1,
        name: name.into(),
        context: std::ptr::null(),
        invoke: Some(invoke),
    });
    1
}

/// Dispatch a synchronous byte command and copy its result while both sides
/// still own their buffers. Panics never cross the foreign call boundary.
///
/// # Safety
/// The host must supply a valid request and writable callback for this call.
pub unsafe fn serve_json(
    request: *const RequestV1,
    dispatch: impl FnOnce(&str, &[u8]) -> Result<Option<Vec<u8>>, String>,
) -> i32 {
    let Some(r) = request.as_ref() else {
        return BAD_ABI;
    };
    if r.version != V1 || r.size < size_of::<RequestV1>() as u32 {
        return BAD_ABI;
    }
    let (Some(write), Some(op), Some(bytes)) = (r.write, r.operation.view(), r.input.view()) else {
        return BAD_ABI;
    };
    let Ok(op) = std::str::from_utf8(op) else {
        return BAD_ABI;
    };
    let (status, output) =
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| dispatch(op, bytes))) {
            Ok(Ok(Some(output))) => (1, output),
            Ok(Ok(None)) => return 0,
            Ok(Err(message)) => (-2, message.into_bytes()),
            Err(_) => (-2, b"Cordis command panicked".to_vec()),
        };
    if write(r.context, output.as_slice().into()) == 1 {
        status
    } else {
        BAD_ABI
    }
}

/// Bridges typed application functions to their existing camelCase JSON IPC
/// payload. The implementation crate supplies serde and serde_json.
#[macro_export]
macro_rules! json_commands {
    ($op:expr, $bytes:expr; $($commands:tt)+) => {
        $crate::json_commands!(@with () $op, $bytes; $($commands)+)
    };
    (@with $context:tt $op:expr, $bytes:expr; $( $(#[$attr:meta])* $name:ident($($arg:ident: $ty:ty),*) ),+ $(,)?) => {
        match $op {
            $( $(#[$attr])* stringify!($name) => {
                #[derive(serde::Deserialize)]
                #[serde(rename_all="camelCase")]
                struct Args { $( $arg: $ty, )* }
                let Args { $( $arg, )* } = serde_json::from_slice::<Args>($bytes).map_err(|e| e.to_string())?;
                let value = $crate::json_commands!(@call $context $name ($($arg),*))?;
                serde_json::to_vec(&value).map(Some).map_err(|e| e.to_string())
            }, )+
            _ => Ok(None),
        }
    };
    (@call () $name:ident ($($arg:ident),*)) => { $name($($arg),*) };
    (@call ($context:ident) $name:ident ($($arg:ident),*)) => { $name($context, $($arg),*) };
}

/// Export a first-party library whose operations use the RHFiles JSON contract.
#[macro_export]
macro_rules! json_plugin {
    ($id:literal; $($operations:tt)+) => {
        unsafe extern "C" fn invoke(_: *const std::ffi::c_void, request: *const $crate::RequestV1)->i32 {
            $crate::serve_json(request, |op,bytes| $crate::json_commands!(op,bytes; $($operations)+))
        }
        #[no_mangle]
        pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out:*mut $crate::ServiceV1,size:usize)->i32 {
            $crate::export(out,size,$id.as_bytes(),invoke)
        }
    };
}

pub mod directory {
    use super::*;
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct Row {
        pub flags: u32,
        pub mode: u32,
        pub size: u64,
        pub modified_ms: i64,
        pub created_ms: i64,
        pub folder_size: u64,
        pub lengths: [u32; 6],
    }
    const _: () = assert!(size_of::<Row>() == 64);

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct View {
        pub rows: *const Row,
        pub count: usize,
        pub text: Bytes,
        pub metadata: Bytes,
    }

    #[derive(Default)]
    pub struct Batch {
        rows: Vec<Row>,
        text: Vec<u8>,
    }
    impl Batch {
        pub fn push(&mut self, mut row: Row, columns: [&str; 6]) -> Result<(), String> {
            for (length, value) in row.lengths.iter_mut().zip(columns) {
                *length = value
                    .len()
                    .try_into()
                    .map_err(|_| "Directory string exceeds 4 GiB")?;
                self.text.extend_from_slice(value.as_bytes());
            }
            self.rows.push(row);
            Ok(())
        }
        pub fn with_view<T>(&self, metadata: &[u8], encode: impl FnOnce(&View) -> T) -> T {
            encode(&View {
                rows: self.rows.as_ptr(),
                count: self.rows.len(),
                text: self.text.as_slice().into(),
                metadata: metadata.into(),
            })
        }
    }
}
