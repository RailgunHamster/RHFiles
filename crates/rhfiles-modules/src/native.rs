//! Mount a linked native implementation in an existing feature slot. A module
//! may implement only some operations and leave the others with the platform.
use crate::{
    cordis::{Descriptor, PluginInfo, Services},
    rhfiles_module_call_v1, Bytes, RequestV1, ServiceV1, BAD_ABI, MANIFEST_OP, V1,
};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    ffi::c_void,
    mem::size_of,
    sync::{Arc, OnceLock, RwLock},
};

pub type Factory = unsafe extern "C" fn(*mut ServiceV1, usize) -> i32;
static MOUNTS: OnceLock<RwLock<Services<Factory>>> = OnceLock::new();
static UPDATES: OnceLock<RwLock<Arc<Generation>>> = OnceLock::new();

const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_DYNAMIC_COMMANDS: usize = 512;

#[derive(Default)]
pub struct Generation {
    services: Services<Factory>,
    dynamic_commands: HashMap<String, (String, Factory)>,
    restart_required: BTreeSet<String>,
}
impl Generation {
    pub fn get(&self, name: &str) -> Option<Factory> {
        self.services.with_named(name, |factory| *factory)
    }
    pub fn snapshot(&self, scope: &str) -> Vec<PluginInfo> {
        self.services.snapshot(scope)
    }
    pub fn requires_restart(&self, id: &str) -> bool {
        self.restart_required.contains(id)
    }
}

#[derive(Default)]
struct PluginManifest {
    commands: Vec<String>,
    requires_restart: bool,
}

fn valid_command_name(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

fn parse_manifest(bytes: &[u8]) -> Result<PluginManifest, String> {
    if bytes.len() > MAX_MANIFEST_BYTES {
        return Err("Plugin manifest exceeds size limit".into());
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "Plugin manifest is not UTF-8")?;
    let mut i = 0usize;
    let raw = text.as_bytes();
    let skip_ws = |pos: &mut usize| {
        while *pos < raw.len() && raw[*pos].is_ascii_whitespace() {
            *pos += 1;
        }
    };
    let read_str = |pos: &mut usize| -> Result<String, String> {
        skip_ws(pos);
        if raw.get(*pos) != Some(&b'"') {
            return Err("Expected JSON string in plugin manifest".into());
        }
        *pos += 1;
        let start = *pos;
        while *pos < raw.len() {
            let b = raw[*pos];
            if b == b'\\' || b < 0x20 {
                return Err("Unsupported escape or control character in plugin manifest".into());
            }
            if b == b'"' {
                let s = &text[start..*pos];
                *pos += 1;
                return Ok(s.to_owned());
            }
            *pos += 1;
        }
        Err("Unterminated string in plugin manifest".into())
    };
    let expect_byte = |pos: &mut usize, expected: u8| -> Result<(), String> {
        skip_ws(pos);
        if raw.get(*pos) == Some(&expected) {
            *pos += 1;
            Ok(())
        } else {
            Err("Malformed JSON in plugin manifest".into())
        }
    };

    expect_byte(&mut i, b'{')?;
    let mut out = PluginManifest::default();
    let mut seen_commands = false;
    let mut seen_restart = false;
    skip_ws(&mut i);
    if raw.get(i) != Some(&b'}') {
        loop {
            let key = read_str(&mut i)?;
            expect_byte(&mut i, b':')?;
            skip_ws(&mut i);
            match key.as_str() {
                "commands" if !seen_commands => {
                    seen_commands = true;
                    expect_byte(&mut i, b'[')?;
                    skip_ws(&mut i);
                    if raw.get(i) != Some(&b']') {
                        loop {
                            let cmd = read_str(&mut i)?;
                            if !valid_command_name(&cmd) {
                                return Err(format!("Invalid dynamic command name: {cmd}"));
                            }
                            if out.commands.len() >= MAX_DYNAMIC_COMMANDS {
                                return Err("Plugin manifest exceeds command limit".into());
                            }
                            out.commands.push(cmd);
                            skip_ws(&mut i);
                            if raw.get(i) == Some(&b',') {
                                i += 1;
                            } else {
                                break;
                            }
                        }
                    }
                    expect_byte(&mut i, b']')?;
                }
                "requiresRestart" if !seen_restart => {
                    seen_restart = true;
                    if text[i..].starts_with("true") {
                        out.requires_restart = true;
                        i += 4;
                    } else if text[i..].starts_with("false") {
                        out.requires_restart = false;
                        i += 5;
                    } else {
                        return Err("Invalid requiresRestart boolean in plugin manifest".into());
                    }
                }
                _ => return Err(format!("Unexpected or duplicate manifest field: {key}")),
            }
            skip_ws(&mut i);
            if raw.get(i) == Some(&b',') {
                i += 1;
            } else {
                break;
            }
        }
    }
    expect_byte(&mut i, b'}')?;
    skip_ws(&mut i);
    if i != raw.len() {
        return Err("Trailing data in plugin manifest".into());
    }
    Ok(out)
}

/// # Safety
/// Factories must have passed ABI validation and remain callable until process
/// exit, including after replacement. V1 providers may have background users.
pub unsafe fn prepare_generation(
    factories: &[(String, Factory)],
) -> Result<Arc<Generation>, String> {
    let mut next = Services::default();
    let mut dynamic_commands = HashMap::new();
    let mut restart_required = BTreeSet::new();
    for (id, factory) in factories {
        let factory = *factory;
        next.register(Descriptor::new(id), factory)?;
        match call(factory, MANIFEST_OP, b"") {
            None => {}
            Some(Reply::Json(bytes)) => {
                let manifest = parse_manifest(&bytes)?;
                if manifest.requires_restart {
                    restart_required.insert(id.clone());
                }
                for cmd in manifest.commands {
                    if dynamic_commands.contains_key(&cmd) {
                        return Err(format!("Duplicate dynamic command {cmd}"));
                    }
                    dynamic_commands.insert(cmd, (id.clone(), factory));
                }
            }
            Some(Reply::Error(err)) => {
                return Err(format!("Plugin {id} manifest failed: {err}"));
            }
            Some(Reply::Binary(_)) => {
                return Err(format!("Plugin {id} returned non-JSON manifest"));
            }
        }
    }
    Ok(Arc::new(Generation {
        services: next,
        dynamic_commands,
        restart_required,
    }))
}

pub fn activate_generation(next: Arc<Generation>) {
    *UPDATES
        .get_or_init(Default::default)
        .write()
        .expect("native plugin generation") = next;
}

pub fn dynamic_owner(operation: &str) -> Option<(String, Factory)> {
    UPDATES
        .get()?
        .read()
        .ok()?
        .dynamic_commands
        .get(operation)
        .cloned()
}

pub fn dynamic_catalog() -> BTreeMap<String, Vec<String>> {
    let mut out = BTreeMap::<String, Vec<String>>::new();
    let Some(updates) = UPDATES.get().and_then(|lock| lock.read().ok()) else {
        return out;
    };
    for (cmd, (plugin_id, _)) in &updates.dynamic_commands {
        out.entry(plugin_id.clone()).or_default().push(cmd.clone());
    }
    for cmds in out.values_mut() {
        cmds.sort_unstable();
    }
    out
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
                toggleable: false,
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

/// Pin a complete set of signed providers for a composite operation. In
/// particular, the workspace must never paint a frame with a mixed generation.
pub fn generation() -> Option<Arc<Generation>> {
    UPDATES.get()?.read().ok().map(|v| Arc::clone(&v))
}

pub fn mounted(name: &str) -> Option<Factory> {
    if let Some(factory) = UPDATES.get().and_then(|lock| lock.read().ok()?.get(name)) {
        return Some(factory);
    }
    mounted_core(name)
}

pub fn mounted_core(name: &str) -> Option<Factory> {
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
