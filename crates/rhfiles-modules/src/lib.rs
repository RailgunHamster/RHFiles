//! Linked feature providers. Platform messages retain the caller's identity,
//! resolver and thread affinity. Byte providers use the same versioned entry.
use std::{collections::HashMap, ffi::c_void, mem::size_of};
pub mod cordis;
pub mod directory;
pub mod native;
pub mod seed;
#[cfg(feature = "tauri-host")]
pub mod tauri_host;

pub use rhfiles_module_abi::{
    Bytes, DesktopBootV1, HostV1, RequestV1, ServiceV1, BAD_ABI, DESKTOP_BOOT_V1,
    DESKTOP_MODE_RUN, DESKTOP_MODE_UNINSTALL, HOST_V1, INIT_HOST_OP, MANIFEST_OP, V1,
};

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
    plugin: String,
    invoke: Box<dyn Fn(usize, T) -> bool + Send + Sync>,
}

pub struct Registry<T> {
    operations: HashMap<String, (usize, usize)>,
    providers: cordis::Services<std::sync::Arc<Platform<T>>>,
    transport: Option<Transport<T>>,
    protected_domains: std::collections::HashSet<String>,
}

pub struct Transport<T> {
    pub input: fn(&T) -> Result<std::borrow::Cow<'_, [u8]>, String>,
    pub complete: fn(T, native::Reply),
}

impl<T> Default for Registry<T> {
    fn default() -> Self {
        Self {
            operations: HashMap::new(),
            providers: Default::default(),
            transport: None,
            protected_domains: Default::default(),
        }
    }
}

impl<T: 'static> Registry<T> {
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
        self.register_plugin(cordis::Descriptor::new(name), operations, invoke);
    }

    pub fn register_plugin(
        &mut self,
        descriptor: cordis::Descriptor<'_>,
        operations: &[&str],
        invoke: impl Fn(usize, T) -> bool + Send + Sync + 'static,
    ) {
        self.register_domain(descriptor.id, descriptor, operations, invoke);
    }

    pub fn register_domain(
        &mut self,
        domain: &str,
        mut descriptor: cordis::Descriptor<'_>,
        operations: &[&str],
        invoke: impl Fn(usize, T) -> bool + Send + Sync + 'static,
    ) {
        let mut unique = std::collections::HashSet::new();
        for &operation in operations {
            assert!(
                !operation.is_empty()
                    && !self.operations.contains_key(operation)
                    && unique.insert(operation),
                "duplicate operation {operation}"
            );
        }
        descriptor.supported &= !operations.is_empty();
        let provider = std::sync::Arc::new(Platform {
            name: domain.to_owned(),
            plugin: descriptor.id.to_owned(),
            invoke: Box::new(invoke),
        });
        let index = self
            .providers
            .register(descriptor, provider).expect("invalid RHFiles IPC plugin declaration");
        for (slot, &operation) in operations.iter().enumerate() {
            self.operations.insert(operation.to_owned(), (index, slot));
        }
    }

    pub fn protect_domain(&mut self, domain: &str) {
        self.protected_domains.insert(domain.to_owned());
    }

    pub fn set_toggleable(&mut self, id: &str) {
        self.providers.set_toggleable(id);
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> Result<cordis::PluginInfo, String> {
        self.providers.set_enabled(id, enabled)
    }

    pub fn is_plugin_enabled(&self, id: &str) -> bool {
        self.providers.is_active(id)
    }

    pub fn plugins(&self, scope: &str) -> Vec<cordis::PluginInfo> {
        self.providers.snapshot(scope)
    }

    pub fn describe(&self) -> std::collections::BTreeMap<String, Vec<String>> {
        let mut modules = std::collections::BTreeMap::<_, Vec<_>>::new();
        for (operation, &(index, _)) in &self.operations {
            let Some(name) = self.providers.with_service(index, |provider| provider.name.clone()) else {
                continue;
            };
            modules
                .entry(name)
                .or_default()
                .push(operation.clone());
        }
        for (plugin, ops) in native::dynamic_catalog() {
            if self.protected_domains.contains(&plugin) {
                continue;
            }
            let entry = modules.entry(plugin).or_default();
            for op in ops {
                if !entry.contains(&op) {
                    entry.push(op);
                }
            }
        }
        for operations in modules.values_mut() {
            operations.sort_unstable();
        }
        modules
    }

    pub fn dispatch(&self, operation: &str, argument: T) -> bool {
        self.dispatch_name(operation, argument)
    }

    pub fn dispatch_by(&self, argument: T, key: impl FnOnce(&T) -> &str) -> bool {
        let name = key(&argument).to_owned();
        self.dispatch_name(&name, argument)
    }

    fn dispatch_name(&self, operation: &str, argument: T) -> bool {
        if let Some((name, &index)) = self.operations.get_key_value(operation) {
            return self.invoke(index, name, argument);
        }
        if let (Some(transport), Some((plugin_id, factory))) =
            (self.transport.as_ref(), native::dynamic_owner(operation))
        {
            if !self.protected_domains.contains(&plugin_id) {
                let reply = match (transport.input)(&argument) {
                    Ok(input) => unsafe { native::call(factory, operation, &input) },
                    Err(error) => Some(native::Reply::Error(error)),
                };
                if let Some(reply) = reply {
                    (transport.complete)(argument, reply);
                    return true;
                }
            }
        }
        false
    }

    fn invoke(&self, (index, slot): (usize, usize), operation: &str, argument: T) -> bool {
        self.providers.with_service(index, |provider| {
            self.invoke_provider(provider, slot, operation, argument)
        }).unwrap_or(false)
    }

    fn invoke_provider(&self, provider: &Platform<T>, slot: usize, operation: &str, argument: T) -> bool {
        if let Some(transport) = self.transport.as_ref() {
            let mut candidates: Vec<native::Factory> = Vec::new();
            let protected = self.protected_domains.contains(&provider.name);
            if !protected {
                if let Some((plugin_id, factory)) = native::dynamic_owner(operation) {
                    if !self.protected_domains.contains(&plugin_id) {
                        candidates.push(factory);
                    }
                }
            }
            let domain = (provider.name != provider.plugin).then_some(&provider.name);
            for factory in std::iter::once(&provider.plugin)
                .chain(domain)
                .filter_map(|id| {
                    if protected {
                        native::mounted_core(id)
                    } else {
                        native::mounted(id)
                    }
                })
            {
                if !candidates.iter().any(|existing| std::ptr::fn_addr_eq(*existing, factory)) {
                    candidates.push(factory);
                }
            }
            for factory in candidates {
                let reply = match (transport.input)(&argument) {
                    Ok(input) => unsafe { native::call(factory, operation, &input) },
                    Err(error) => Some(native::Reply::Error(error)),
                };
                if let Some(reply) = reply {
                    (transport.complete)(argument, reply);
                    return true;
                }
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
    ($registry:ident; $( $name:literal $(in $domain:literal)? $(requires [$($dependency:literal),*])? => [ $( $(#[$meta:meta])* $($segment:ident)::+ ),* $(,)? ] ),* $(,)?) => {{
        $(
            $registry.register_domain($crate::tauri_modules!(@domain $name $(, $domain)?), $crate::cordis::Descriptor {
                $( requires: &[$($dependency),*], )?
                ..$crate::cordis::Descriptor::new($name)
            }, &[$(
                $(#[$meta])* $crate::command_name!($($segment)::+)
            ),*], |_, message| {
                let handle: fn(tauri::ipc::Invoke<_>) -> bool =
                    tauri::generate_handler![$($(#[$meta])* $($segment)::+),*];
                handle(message)
            });
        )*
    }};
    (@domain $name:literal) => { $name };
    (@domain $name:literal, $domain:literal) => { $domain };
}

#[doc(hidden)]
#[macro_export]
macro_rules! command_name {
    ($head:ident :: $($tail:ident)::+) => { $crate::command_name!($($tail)::+) };
    ($last:ident) => { stringify!($last) };
}
