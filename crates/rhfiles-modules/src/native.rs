//! Mount a linked native implementation in an existing feature slot. A module
//! may implement only some operations and leave the others with the platform.
use crate::{rhfiles_module_call_v1, Bytes, RequestV1, ServiceV1, BAD_ABI, V1};
use std::{
    collections::HashMap,
    ffi::c_void,
    mem::size_of,
    sync::{OnceLock, RwLock},
};

type Factory = unsafe extern "C" fn(*mut ServiceV1, usize) -> i32;
static MOUNTS: OnceLock<RwLock<HashMap<String, Factory>>> = OnceLock::new();

pub(crate) fn table(factory: Factory) -> Option<ServiceV1> {
    let mut service = ServiceV1 {
        size: 0,
        version: 0,
        name: (&[][..]).into(),
        context: std::ptr::null(),
        invoke: None,
    };
    // Registered factories remain loaded for the lifetime of this process.
    let status = unsafe { factory(&mut service, size_of::<ServiceV1>()) };
    (status == 1
        && service.version == V1
        && service.size as usize == size_of::<ServiceV1>()
        && service.invoke.is_some())
    .then_some(service)
}

/// # Safety
/// The factory and its service must be thread-safe, remain callable until
/// process exit and obey the borrowed-buffer contract in rhfiles_module.h.
#[no_mangle]
pub unsafe extern "C" fn rhfiles_module_register_v1(factory: Option<Factory>) -> i32 {
    let Some(factory) = factory else {
        return BAD_ABI;
    };
    let Some(service) = table(factory) else {
        return BAD_ABI;
    };
    if service.name.data.is_null() || !(1..=96).contains(&service.name.len) {
        return BAD_ABI;
    }
    let bytes = std::slice::from_raw_parts(service.name.data, service.name.len);
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
    {
        return BAD_ABI;
    }
    let name = String::from_utf8_lossy(bytes);
    let Ok(mut mounts) = MOUNTS.get_or_init(Default::default).write() else {
        return BAD_ABI;
    };
    if mounts.contains_key(name.as_ref()) {
        return BAD_ABI;
    }
    mounts.insert(name.into_owned(), factory);
    1
}

pub(crate) fn mounted(name: &str) -> Option<Factory> {
    MOUNTS.get()?.read().ok()?.get(name).copied()
}

pub enum Reply {
    Json(Vec<u8>),
    Binary(Vec<u8>),
    Error(String),
}

pub(crate) fn call(factory: Factory, operation: &str, input: &[u8]) -> Option<Reply> {
    let Some(service) = table(factory) else {
        return Some(Reply::Error("Incompatible module".into()));
    };
    let mut output = Output::default();
    let request = RequestV1 {
        size: size_of::<RequestV1>() as u32,
        version: V1,
        operation: operation.as_bytes().into(),
        input: input.into(),
        context: std::ptr::from_mut(&mut output).cast(),
        write: Some(write),
    };
    let status = unsafe { rhfiles_module_call_v1(&service, &request) };
    if output.failed {
        return Some(Reply::Error("Module output could not be buffered".into()));
    }
    match status {
        0 if !output.started => None,
        1 => Some(Reply::Json(output.data)),
        2 => Some(Reply::Binary(output.data)),
        -2 => Some(Reply::Error(
            String::from_utf8_lossy(&output.data).into_owned(),
        )),
        _ => Some(Reply::Error("Module returned an invalid response".into())),
    }
}

#[derive(Default)]
struct Output {
    data: Vec<u8>,
    started: bool,
    failed: bool,
}

unsafe extern "C" fn write(context: *mut c_void, bytes: Bytes) -> i32 {
    let output = &mut *context.cast::<Output>();
    output.started = true;
    if output.failed {
        return 0;
    }
    if bytes.len == 0 {
        return 1;
    }
    if bytes.data.is_null()
        || bytes.len > isize::MAX as usize
        || output.data.try_reserve(bytes.len).is_err()
    {
        output.failed = true;
        return 0;
    }
    output
        .data
        .extend_from_slice(std::slice::from_raw_parts(bytes.data, bytes.len));
    1
}
