//! The shell supplies the current profile directory. Stop, progress and
//! cancellation continue to address the factory that started the transfer.
use rhfiles_modules::{
    native::{Factory, Reply},
    seed::Seed,
};
use serde_json::{json, Value};
use std::sync::Mutex;

static PLUGIN: Seed = Seed::new("nearby-transfer", "rhfiles_nearby_plugin");
static SESSION: Mutex<Option<Factory>> = Mutex::new(None);
fn call(factory: Factory, op: &str, args: Value) -> Result<Value, String> {
    let bytes = serde_json::to_vec(&args).map_err(|e| e.to_string())?;
    match unsafe { rhfiles_modules::native::call(factory, op, &bytes) } {
        Some(Reply::Json(v)) => serde_json::from_slice(&v).map_err(|e| e.to_string()),
        Some(Reply::Error(message)) => Err(message),
        _ => Err("附近互传插件未返回有效结果".into()),
    }
}
fn current(op: &str, args: Value) -> Result<Value, String> {
    let factory = *SESSION.lock().map_err(|_| "互传状态不可用")?;
    match factory {
        Some(factory) => call(factory, op, args),
        None if op == "status" => Ok(Value::Null),
        None if op == "transferring" => Ok(Value::Bool(false)),
        None => Err("请先开启附近互传".into()),
    }
}
#[tauri::command]
pub async fn nearby_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    alias: String,
) -> Result<Value, String> {
    #[cfg(feature = "android-shell")]
    let data = crate::app_data_dir(&app).join("nearby-v1");
    #[cfg(not(feature = "android-shell"))]
    let data = {
        let _ = app;
        crate::profile::data_dir()?.join("nearby-v1")
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = SESSION.lock().map_err(|_| "互传状态不可用")?;
        if let Some(factory) = *session {
            let status = call(factory, "status", json!({}))?;
            if status["running"] == true {
                return Ok(status);
            }
        }
        let selected = PLUGIN.factory()?;
        let result = call(selected, "start", json!({"data":data,"alias":alias}))?;
        *session = Some(selected);
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn nearby_stop() -> Result<(), String> {
    let session = SESSION.lock().map_err(|_| "互传状态不可用")?;
    if let Some(factory) = *session {
        call(factory, "stop", json!({}))?;
    }
    Ok(())
}
#[tauri::command(async)]
pub fn nearby_status() -> Result<Value, String> {
    current("status", json!({}))
}
#[tauri::command(async)]
pub fn nearby_probe(address: String) -> Result<Value, String> {
    current("probe", json!({"address":address}))
}
#[tauri::command(async)]
pub fn nearby_send(
    peer_id: String,
    confirmed_fingerprint: String,
    sources: Vec<String>,
) -> Result<Value, String> {
    current(
        "send",
        json!({"peerId":peer_id,"confirmedFingerprint":confirmed_fingerprint,"sources":sources}),
    )
}
#[tauri::command(async)]
pub fn nearby_accept(id: String, destination: String) -> Result<Value, String> {
    current("accept", json!({"id":id,"destination":destination}))
}
#[tauri::command]
pub fn nearby_cancel(id: String) -> Result<Value, String> {
    current("cancel", json!({"id":id}))
}
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_NearbyService_stopNative(
    _env: *mut std::ffi::c_void,
    _object: *mut std::ffi::c_void,
) {
    let _ = nearby_stop();
}
#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_NearbyService_hasActiveNative(
    _env: *mut std::ffi::c_void,
    _object: *mut std::ffi::c_void,
) -> u8 {
    let Ok(session) = SESSION.try_lock() else { return 1 };
    let Some(factory) = *session else { return 0 };
    drop(session);
    call(factory, "transferring", json!({}))
        .ok()
        .and_then(|v| v.as_bool())
        .unwrap_or(false) as u8
}
