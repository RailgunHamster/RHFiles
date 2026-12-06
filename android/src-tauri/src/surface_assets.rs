use jni::{
    objects::{JObject, JString},
    sys::{jbyteArray, jlong},
    JNIEnv,
};
use rhfiles_plugin_updates::host::AndroidSurface;
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex, OnceLock,
    },
};

static SESSIONS: OnceLock<Mutex<HashMap<i64, Arc<AndroidSurface>>>> = OnceLock::new();
static NEXT_ID: AtomicI64 = AtomicI64::new(1);

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_SurfaceNative_pin(
    mut env: JNIEnv<'_>,
    _: JObject<'_>,
    data: JString<'_>,
    scope: JString<'_>,
) -> jlong {
    let open = (|| -> Result<_, String> {
        let data: String = env.get_string(&data).map_err(|e| e.to_string())?.into();
        let scope: String = env.get_string(&scope).map_err(|e| e.to_string())?.into();
        let surface = AndroidSurface::open(Path::new(&data), env!("CARGO_PKG_VERSION"), &scope)?;
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        SESSIONS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "Surface registry unavailable")?
            .insert(id, Arc::new(surface));
        Ok(id)
    })();
    open.unwrap_or_else(|e| {
        let _ = env.throw_new("java/io/IOException", e);
        0
    })
}

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_SurfaceNative_read(
    mut env: JNIEnv<'_>,
    _: JObject<'_>,
    id: jlong,
    name: JString<'_>,
) -> jbyteArray {
    let read = (|| -> Result<_, String> {
        let name: String = env.get_string(&name).map_err(|e| e.to_string())?.into();
        let surface = SESSIONS
            .get()
            .and_then(|s| s.lock().ok()?.get(&id).cloned())
            .ok_or("Closed Cordis surface")?;
        Ok(match surface.read(&name)? {
            Some(bytes) => env
                .byte_array_from_slice(bytes)
                .map_err(|e| e.to_string())?
                .into_raw(),
            None => std::ptr::null_mut(),
        })
    })();
    read.unwrap_or_else(|error| {
        let _ = env.throw_new("java/io/FileNotFoundException", error);
        std::ptr::null_mut()
    })
}
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_SurfaceNative_close(
    _: JNIEnv<'_>,
    _: JObject<'_>,
    id: jlong,
) {
    if let Some(mut sessions) = SESSIONS.get().and_then(|s| s.lock().ok()) {
        sessions.remove(&id);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_SurfaceNative_readManaged(
    mut env: JNIEnv<'_>,
    _: JObject<'_>,
    data: JString<'_>,
    group: JString<'_>,
) -> jbyteArray {
    let result = (|| -> Result<Option<(String, Vec<u8>)>, String> {
        let data: String = env.get_string(&data).map_err(|e| e.to_string())?.into();
        let group: String = env.get_string(&group).map_err(|e| e.to_string())?.into();
        AndroidSurface::read_managed(Path::new(&data), env!("CARGO_PKG_VERSION"), &group)
    })();
    match result {
        Ok(Some((digest, code))) => {
            let mut bytes = digest.into_bytes();
            bytes.extend_from_slice(&code);
            env.byte_array_from_slice(&bytes)
                .map(|arr| arr.into_raw())
                .unwrap_or_else(|_| std::ptr::null_mut())
        }
        Ok(None) => std::ptr::null_mut(),
        Err(error) => {
            let _ = env.throw_new("java/io/IOException", error);
            std::ptr::null_mut()
        }
    }
}
