//! Mount a linked native implementation in an existing feature slot. A module
//! may implement only some operations and leave the others with the platform.
use crate::{
    cordis::{Descriptor, PluginInfo, Services},
    rhfiles_module_call_v1, Bytes, RequestV1, ServiceV1, BAD_ABI, V1,
};
use std::{
    ffi::c_void,
    mem::size_of,
    sync::{Arc, OnceLock, RwLock},
};

pub type Factory = unsafe extern "C" fn(*mut ServiceV1, usize) -> i32;
static MOUNTS: OnceLock<RwLock<Services<Factory>>> = OnceLock::new();
static UPDATES: OnceLock<RwLock<Arc<Generation>>> = OnceLock::new();

#[derive(Default)]
pub struct Generation(Services<Factory>);
impl Generation {
    pub fn get(&self, name: &str) -> Option<Factory> {
        self.0.with_named(name, |factory| *factory)
    }
    pub fn snapshot(&self, scope: &str) -> Vec<PluginInfo> {
        self.0.snapshot(scope)
    }
}

/// # Safety
/// Factories must have passed ABI validation and remain callable until process
/// exit, including after replacement. V1 providers may have background users.
pub unsafe fn prepare_generation(
    factories: &[(String, Factory)],
) -> Result<Arc<Generation>, String> {
    let mut next = Services::default();
    for (id, factory) in factories {
        let factory = *factory;
        next.register(Descriptor::new(id), factory)?;
    }
    Ok(Arc::new(Generation(next)))
}

pub fn activate_generation(next: Arc<Generation>) {
    *UPDATES
        .get_or_init(Default::default)
        .write()
        .expect("native plugin generation") = next;
}

/// # Safety
/// A signed plugin factory must obey the C ABI and return valid borrowed views.
pub unsafe fn identifies(factory: Factory, id: &str) -> bool {
    let Some(service) = table(factory) else {
        return false;
    };
    !service.name.data.is_null()
        && service.name.len == id.len()
        && std::slice::from_raw_parts(service.name.data, service.name.len) == id.as_bytes()
}

fn mounts() -> &'static RwLock<Services<Factory>> {
    MOUNTS.get_or_init(|| {
        let mut core = Services::default();
        core.register(
            Descriptor::new("directory.encode"),
            crate::directory::rhfiles_directory_service_v1 as Factory,
        )
        .expect("built-in directory encoder");
        RwLock::new(core)
    })
}

pub fn plugins() -> Vec<PluginInfo> {
    let mut rows = mounts()
        .read()
        .expect("native plugin host")
        .snapshot("native");
    if let Some(updates) = UPDATES.get().and_then(|lock| lock.read().ok()) {
        for row in updates.snapshot("native") {
            rows.retain(|p| p.id != row.id);
            rows.push(row);
        }
    }
    let seeds: &[&str] = include!(concat!(env!("OUT_DIR"), "/native-seeds.rs"));
    for id in seeds {
        if !rows.iter().any(|row| &row.id == id) {
            let state = if mounted(id).is_some() {
                crate::cordis::State::Active
            } else {
                crate::cordis::State::Pending
            };
            rows.push(PluginInfo {
                scope: "native".into(),
                id: (*id).into(),
                state,
                detail: vec![],
            });
        }
    }
    rows
}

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
    let Ok(mut mounts) = mounts().write() else {
        return BAD_ABI;
    };
    mounts
        .register(Descriptor::new(&name), factory)
        .map_or(BAD_ABI, |_| 1)
}

pub fn mounted(name: &str) -> Option<Factory> {
    if let Some(factory) = UPDATES.get().and_then(|lock| lock.read().ok()?.get(name)) {
        return Some(factory);
    }
    let core = mounts().read().ok()?;
    core.with_named(name, |factory| *factory)
}

pub enum Reply {
    Json(Vec<u8>),
    Binary(Vec<u8>),
    Error(String),
}

/// Invoke a private, host-selected service with a borrowed C record. Callers
/// keep the factory for the lifetime of any running service instance.
///
/// # Safety
/// The selected provider must accept this particular C record. All fields,
/// including any referenced platform handles, must be valid for this call.
pub unsafe fn call_record<T>(factory: Factory, operation: &str, input: &T) -> Option<Reply> {
    call_view(
        factory,
        operation,
        Bytes {
            data: std::ptr::from_ref(input).cast(),
            len: size_of::<T>(),
        },
    )
}

/// # Safety
/// The factory must implement V1 and accept untrusted bytes for this operation.
/// Pointer-bearing records are only valid through the typed call_record path.
pub unsafe fn call(factory: Factory, operation: &str, input: &[u8]) -> Option<Reply> {
    call_view(factory, operation, input.into())
}

fn call_view(factory: Factory, operation: &str, input: Bytes) -> Option<Reply> {
    let Some(service) = table(factory) else {
        return Some(Reply::Error("Incompatible module".into()));
    };
    let mut output = Output::default();
    let request = RequestV1 {
        size: size_of::<RequestV1>() as u32,
        version: V1,
        operation: operation.as_bytes().into(),
        input,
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
