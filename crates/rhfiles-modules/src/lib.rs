//! Linked feature providers. Platform messages retain the caller's identity,
//! resolver and thread affinity. Byte providers use the same versioned entry.
use std::{collections::HashMap, ffi::c_void, mem::size_of};
pub mod directory;
pub mod native;
#[cfg(feature = "tauri-host")]
pub mod tauri_host;

pub const V1: u32 = 1;
pub const BAD_ABI: i32 = -1;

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

#[repr(C)]
struct Header {
    size: u32,
    version: u32,
}

/// # Safety
/// Non-null arguments must point to aligned, readable headers, followed by at
/// least their declared size in bytes. The provider and caller must agree on
/// the operation contract and keep their views and callbacks live for this call.
#[no_mangle]
pub unsafe extern "C" fn rhfiles_module_call_v1(
    service: *const ServiceV1,
    request: *const RequestV1,
) -> i32 {
    let valid = |header: *const Header, min: usize| {
        !header.is_null() && (*header).version == V1 && (*header).size as usize >= min
    };
    if !valid(service.cast(), size_of::<ServiceV1>())
        || !valid(request.cast(), size_of::<RequestV1>())
    {
        return BAD_ABI;
    }
    let service = &*service;
    let call = &*request;
    if call.operation.len == 0
        || call.operation.len > isize::MAX as usize
        || call.input.len > isize::MAX as usize
        || call.operation.data.is_null()
        || (call.input.len > 0 && call.input.data.is_null())
    {
        return BAD_ABI;
    }
    match service.invoke {
        Some(invoke) => invoke(service.context, request),
        None => BAD_ABI,
    }
}

/// The platform adapter is monomorphized together with its host. Opaque
/// Tauri/JNI state is private to that pair; external byte providers use input/write.
struct Platform<T> {
    name: String,
    invoke: Box<dyn Fn(usize, T) -> bool + Send + Sync>,
}

pub struct Registry<T> {
    operations: HashMap<String, (usize, usize)>,
    providers: Vec<Platform<T>>,
    transport: Option<Transport<T>>,
}

pub struct Transport<T> {
    pub input: fn(&T) -> Result<std::borrow::Cow<'_, [u8]>, String>,
    pub complete: fn(T, native::Reply),
}

impl<T> Default for Registry<T> {
    fn default() -> Self {
        Self {
            operations: HashMap::new(),
            providers: Vec::new(),
            transport: None,
        }
    }
}

impl<T> Registry<T> {
    pub fn with_transport(transport: Transport<T>) -> Self {
        Self {
            transport: Some(transport),
            ..Self::default()
        }
    }
    pub fn register(
        &mut self,
        name: &str,
        operations: &[&str],
        invoke: impl Fn(usize, T) -> bool + Send + Sync + 'static,
    ) {
        if operations.is_empty() {
            return;
        }
        assert!(
            !self.providers.iter().any(|provider| provider.name == name),
            "duplicate module {name}"
        );
        let mut unique = std::collections::HashSet::new();
        for &operation in operations {
            assert!(
                !operation.is_empty()
                    && !self.operations.contains_key(operation)
                    && unique.insert(operation),
                "duplicate operation {operation}"
            );
        }
        for (slot, &operation) in operations.iter().enumerate() {
            self.operations
                .insert(operation.to_owned(), (self.providers.len(), slot));
        }
        self.providers.push(Platform {
            name: name.to_owned(),
            invoke: Box::new(invoke),
        });
    }

    pub fn describe(&self) -> std::collections::BTreeMap<String, Vec<String>> {
        let mut modules = std::collections::BTreeMap::<_, Vec<_>>::new();
        for (operation, &(index, _)) in &self.operations {
            modules
                .entry(self.providers[index].name.clone())
                .or_default()
                .push(operation.clone());
        }
        for operations in modules.values_mut() {
            operations.sort_unstable();
        }
        modules
    }

    pub fn dispatch(&self, operation: &str, argument: T) -> bool {
        let Some((name, &index)) = self.operations.get_key_value(operation) else {
            return false;
        };
        self.invoke(index, name, argument)
    }

    pub fn dispatch_by(&self, argument: T, key: impl FnOnce(&T) -> &str) -> bool {
        let Some((name, &index)) = self.operations.get_key_value(key(&argument)) else {
            return false;
        };
        self.invoke(index, name, argument)
    }

    fn invoke(&self, (index, slot): (usize, usize), operation: &str, argument: T) -> bool {
        let provider = &self.providers[index];
        if let Some((transport, factory)) = self.transport.as_ref().and_then(|transport| {
            native::mounted(&provider.name).map(|factory| (transport, factory))
        }) {
            let reply = match (transport.input)(&argument) {
                Ok(input) => native::call(factory, operation, &input),
                Err(error) => Some(native::Reply::Error(error)),
            };
            if let Some(reply) = reply {
                (transport.complete)(argument, reply);
                return true;
            }
        }
        let service = ServiceV1 {
            size: size_of::<ServiceV1>() as u32,
            version: V1,
            name: provider.name.as_bytes().into(),
            context: std::ptr::from_ref(provider).cast(),
            invoke: Some(invoke_platform::<T>),
        };
        let mut ticket = Ticket {
            slot,
            argument: Some(argument),
            panic: None,
        };
        let request = RequestV1 {
            size: size_of::<RequestV1>() as u32,
            version: V1,
            operation: operation.as_bytes().into(),
            input: (&[][..]).into(),
            context: std::ptr::from_mut(&mut ticket).cast(),
            write: None,
        };
        // Both records and the provider live through this synchronous hand-off.
        let status = unsafe { rhfiles_module_call_v1(&service, &request) };
        if let Some(panic) = ticket.panic {
            std::panic::resume_unwind(panic);
        }
        status == 1
    }
}

struct Ticket<T> {
    slot: usize,
    argument: Option<T>,
    panic: Option<Box<dyn std::any::Any + Send>>,
}

unsafe extern "C" fn invoke_platform<T>(ctx: *const c_void, request: *const RequestV1) -> i32 {
    let provider = &*ctx.cast::<Platform<T>>();
    let ticket = &mut *(*request).context.cast::<Ticket<T>>();
    let Some(argument) = ticket.argument.take() else {
        return BAD_ABI;
    };
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        (provider.invoke)(ticket.slot, argument)
    })) {
        Ok(handled) => i32::from(handled),
        Err(panic) => {
            ticket.panic = Some(panic);
            BAD_ABI
        }
    }
}

/// Build the platform's operation index and each module's real Tauri handler
/// from the same declaration, including per-operation build conditions.
#[macro_export]
macro_rules! tauri_modules {
    ($registry:ident; $( $name:literal => [ $( $(#[$meta:meta])* $($segment:ident)::+ ),* $(,)? ] ),* $(,)?) => {{
        $(
            $registry.register($name, &[$(
                $(#[$meta])* $crate::command_name!($($segment)::+)
            ),*], |_, message| {
                let handle: fn(tauri::ipc::Invoke<_>) -> bool =
                    tauri::generate_handler![$($(#[$meta])* $($segment)::+),*];
                handle(message)
            });
        )*
    }};
}

#[doc(hidden)]
#[macro_export]
macro_rules! command_name {
    ($head:ident :: $($tail:ident)::+) => { $crate::command_name!($($tail)::+) };
    ($last:ident) => { stringify!($last) };
}
