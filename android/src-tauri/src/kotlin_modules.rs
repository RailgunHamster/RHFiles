use jni::{
    objects::{JObject, JString, JValue},
    sys::{jboolean, jobject},
    JNIEnv,
};
use rhfiles_modules::{native::Reply, Registry, Transport};
use std::{collections::HashSet, sync::OnceLock};

type ManagedStatus = std::collections::BTreeMap<String, (String, Option<String>)>;
static MANAGED_STATUS: OnceLock<std::sync::Mutex<ManagedStatus>> = OnceLock::new();
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_ManagedNative_status(
    mut env: JNIEnv,
    _: JObject,
    group: JString,
    digest: JString,
    error: JString,
) {
    let (Ok(group), Ok(digest)) = (
        env.get_string(&group).map(String::from),
        env.get_string(&digest).map(String::from),
    ) else {
        return;
    };
    let error = (!error.is_null())
        .then(|| env.get_string(&error).map(String::from).ok())
        .flatten();
    if let Ok(mut state) = MANAGED_STATUS.get_or_init(Default::default).lock() {
        state.insert(group, (digest, error));
    }
}

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_ManagedNative_change(
    mut env: JNIEnv,
    _: JObject,
    group: JString,
    digest: JString,
) -> jni::sys::jbyteArray {
    let result = (|| -> jni::errors::Result<_> {
        let id: String = env.get_string(&group)?.into();
        let previous: String = env.get_string(&digest)?.into();
        match rhfiles_plugin_updates::host::managed_change(&id, &previous) {
            Some((digest, code)) => {
                let mut bytes = digest.into_bytes();
                bytes.extend_from_slice(&code);
                Ok(env.byte_array_from_slice(&bytes)?.into_raw())
            }
            None => Ok(std::ptr::null_mut()),
        }
    })();
    result.unwrap_or_else(|error| {
        let _ = env.throw_new("java/lang/IllegalStateException", error.to_string());
        std::ptr::null_mut()
    })
}

// No Activity, JNIEnv or Java global reference is retained by the registry.
struct Invocation {
    env: *mut jni::sys::JNIEnv,
    target: jobject,
}

impl Invocation {
    fn input(&self) -> Result<std::borrow::Cow<'_, [u8]>, String> {
        // JNI locals are borrowed for this single synchronous bridge call.
        unsafe {
            let mut env = JNIEnv::from_raw(self.env).map_err(|e| e.to_string())?;
            let target = JObject::from_raw(self.target);
            let array = env
                .call_method(target, "input", "()[B", &[])
                .and_then(|v| v.l())
                .map_err(|e| e.to_string())?;
            env.convert_byte_array(jni::objects::JByteArray::from(array))
                .map(std::borrow::Cow::Owned)
                .map_err(|e| e.to_string())
        }
    }

    fn complete(self, reply: Reply) {
        let (status, bytes) = match reply {
            Reply::Json(bytes) => (1, bytes),
            Reply::Binary(bytes) => (2, bytes),
            Reply::Error(error) => (-2, error.into_bytes()),
        };
        unsafe {
            let Ok(mut env) = JNIEnv::from_raw(self.env) else {
                return;
            };
            let Ok(array) = env.byte_array_from_slice(&bytes) else {
                return;
            };
            let target = JObject::from_raw(self.target);
            let _ = env.call_method(
                target,
                "complete",
                "(I[B)V",
                &[JValue::Int(status), JValue::Object(array.as_ref())],
            );
        }
    }

    fn run(self, slot: usize) -> bool {
        // Both are local references on the calling thread; dispatch is synchronous.
        unsafe {
            let Ok(mut env) = JNIEnv::from_raw(self.env) else {
                return false;
            };
            let target = JObject::from_raw(self.target);
            env.call_method(&target, "execute", "(I)V", &[JValue::Int(slot as i32)])
                .is_ok()
        }
    }
}

type Schema = Vec<(String, Vec<String>)>;
type Surface = OnceLock<(Schema, Registry<Invocation>)>;
static SURFACES: [Surface; 3] = [const { OnceLock::new() }; 3];

// Names and scope numbers form the Activity bridge protocol. Until an Activity
// first binds its table there is no callable service for that surface.
const SCOPES: [&str; 3] = ["android-main", "android-reader", "android-rhvideo"];
const LAZY_MODULES: [Option<&str>; 3] = [None, Some("reader"), Some("rhvideo")];

// The e-book sandbox has a separate process. Its native table holds an exclusive
// file lock for its lifetime. The OS releases it on death. Shared, nonblocking
// probes neither start the reader nor mistake another settings reader for it.
static READER_MARKER: OnceLock<std::path::PathBuf> = OnceLock::new();
static READER_LEASE: OnceLock<std::io::Result<std::fs::File>> = OnceLock::new();

fn open_marker(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    match std::fs::File::open(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path),
        result => result,
    }
}

fn lock_marker(file: &std::fs::File, flags: libc::c_int) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    loop {
        // Android's std File locking backend is unsupported. Bionic provides
        // flock; the borrowed descriptor stays live for the entire syscall.
        if unsafe { libc::flock(file.as_raw_fd(), flags) } == 0 {
            return Ok(());
        }
        let error = std::io::Error::last_os_error();
        if error.kind() != std::io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn reader_loaded() -> std::io::Result<bool> {
    let Some(path) = READER_MARKER.get() else {
        return Ok(false);
    };
    let file = open_marker(path)?;
    match lock_marker(&file, libc::LOCK_SH | libc::LOCK_NB) {
        Ok(()) => Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => Ok(true),
        Err(error) => Err(error),
    }
}

pub fn plugins() -> Vec<rhfiles_modules::cordis::PluginInfo> {
    use rhfiles_modules::cordis::{PluginInfo, State};
    let mut rows = Vec::new();
    for (index, surface) in SURFACES.iter().enumerate() {
        if let Some((_, registry)) = surface.get() {
            rows.extend(registry.plugins(SCOPES[index]));
        } else if let Some(id) = LAZY_MODULES[index] {
            let (state, detail) = if index == 1 {
                match reader_loaded() {
                    Ok(true) => (State::Active, vec![]),
                    Ok(false) => (State::Pending, vec![]),
                    Err(error) => (State::Unknown, vec![error.to_string()]),
                }
            } else {
                (State::Pending, vec![])
            };
            rows.push(PluginInfo {
                scope: SCOPES[index].into(),
                id: id.into(),
                state,
                detail,
                toggleable: false,
            });
        }
    }
    if let Some(status) = MANAGED_STATUS.get().and_then(|lock| lock.lock().ok()) {
        for (group, (digest, error)) in status.iter() {
            let mut detail = Vec::new();
            if !digest.is_empty() {
                detail.push(digest.clone());
            }
            if let Some(error) = error {
                detail.push(error.clone());
            }
            rows.push(PluginInfo {
                id: group.clone(),
                scope: "android-managed".into(),
                state: if error.is_some() {
                    State::Failed
                } else {
                    State::Active
                },
                detail,
                toggleable: false,
            });
        }
    }
    rows
}

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_FeatureBridge_bind(
    mut env: JNIEnv,
    _: JObject,
    scope: i32,
    catalog: JString,
    files_dir: JString,
) {
    let mut bind = || -> Option<()> {
        let surface = SURFACES.get(scope as usize)?;
        let text: String = env.get_string(&catalog).ok()?.into();
        let dir: String = env.get_string(&files_dir).ok()?.into();
        let marker =
            READER_MARKER.get_or_init(|| std::path::Path::new(&dir).join("cordis-reader.lock"));
        let schema: Schema = serde_json::from_str(&text).ok()?;
        if let Some(id) = LAZY_MODULES[scope as usize] {
            if schema.len() != 1 || schema[0].0 != id {
                return None;
            }
        }
        let mut groups = HashSet::new();
        let mut commands = HashSet::new();
        for (name, ops) in &schema {
            if name.is_empty()
                || ops.is_empty()
                || !groups.insert(name)
                || ops.iter().any(|op| op.is_empty() || !commands.insert(op))
            {
                return None;
            }
        }
        let (active, _) = surface.get_or_init(|| {
            let mut modules = Registry::with_transport(Transport {
                input: Invocation::input,
                complete: Invocation::complete,
            });
            let mut offset = 0;
            for (name, ops) in &schema {
                let base = offset;
                let keys: Vec<_> = ops.iter().map(String::as_str).collect();
                modules.register(name, &keys, move |slot, call: Invocation| {
                    call.run(base + slot)
                });
                offset += ops.len();
            }
            (schema.clone(), modules)
        });
        if active != &schema {
            return None;
        }
        if scope == 1 {
            // Telemetry must never block opening a book if storage is unavailable.
            READER_LEASE.get_or_init(|| {
                let file = open_marker(marker)?;
                lock_marker(&file, libc::LOCK_EX)?;
                Ok(file)
            });
        }
        Some(())
    };
    if bind().is_none() {
        let _ = env.throw_new(
            "java/lang/IllegalStateException",
            "Invalid Android module catalog",
        );
    }
}

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_FeatureBridge_invoke(
    mut env: JNIEnv,
    _: JObject,
    scope: i32,
    operation: JString,
    target: JObject,
) -> jboolean {
    let Some((_, modules)) = SURFACES.get(scope as usize).and_then(OnceLock::get) else {
        return 0;
    };
    let Ok(name) = env.get_string(&operation) else {
        return 0;
    };
    let Ok(name) = name.to_str() else { return 0 };
    modules.dispatch(
        name,
        Invocation {
            env: env.get_raw(),
            target: target.into_raw(),
        },
    ) as jboolean
}
