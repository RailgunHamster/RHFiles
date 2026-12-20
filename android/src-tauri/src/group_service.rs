//! The OS entry points borrow a JNI frame. Only the service plugin owns a
//! listener, membership callback and in-flight requests.
use jni::{
    objects::{JObject, JString},
    sys::jstring,
    JNIEnv,
};
use rhfiles_module_abi::AndroidServiceStart;
use rhfiles_modules::native::{self, Factory, Reply};
use serde_json::{json, Value};
use std::sync::Mutex;

static RUNNING: Mutex<Option<Factory>> = Mutex::new(None);
static PROVIDER: rhfiles_modules::seed::Seed =
    rhfiles_modules::seed::Seed::new("phone-file-server", "rhfiles_phone_server");

fn result(reply: Option<Reply>) -> Result<Value, String> {
    match reply {
        Some(Reply::Json(bytes)) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Some(Reply::Error(error)) => Err(error),
        _ => Err("文件服务插件未返回有效响应".into()),
    }
}
fn start(env: &JNIEnv<'_>, config: JString<'_>, authority: JObject<'_>) -> Result<Value, String> {
    let mut session = RUNNING.lock().map_err(|_| "文件服务状态不可用")?;
    if session.is_some() {
        return Err("请先停止正在运行的文件服务".into());
    }
    let provider = PROVIDER.factory()?;
    let record = AndroidServiceStart {
        env: env.get_raw().cast(),
        config: config.as_raw().cast(),
        authority: authority.as_raw().cast(),
    };
    let value = result(unsafe { native::call_record(provider, "start", &record) })?;
    *session = Some(provider);
    Ok(value)
}
fn request(operation: &str) -> Result<Value, String> {
    let mut session = RUNNING.lock().map_err(|_| "文件服务状态不可用")?;
    let Some(provider) = *session else {
        return Ok(if operation == "advertise" {
            json!({})
        } else if operation == "recycle-on" || operation == "recycle-off" {
            json!({"running": false, "shareRecycleBin": operation == "recycle-on"})
        } else {
            json!({"running": false})
        });
    };
    let value = result(unsafe { native::call_record(provider, operation, &()) })?;
    if operation == "stop" {
        *session = None;
    }
    Ok(value)
}
fn reply(env: &JNIEnv<'_>, result: Result<Value, String>) -> jstring {
    let object = match result {
        Ok(value) => json!({"result":value}),
        Err(error) => json!({"error":error}),
    };
    env.new_string(object.to_string())
        .map(|text| text.into_raw())
        .unwrap_or(std::ptr::null_mut())
}
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_GroupServiceNative_start(
    env: JNIEnv<'_>,
    _: JObject<'_>,
    config: JString<'_>,
    authority: JObject<'_>,
) -> jstring {
    reply(&env, start(&env, config, authority))
}
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_GroupServiceNative_state(
    env: JNIEnv<'_>,
    _: JObject<'_>,
) -> jstring {
    reply(&env, request("state"))
}
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_GroupServiceNative_advertise(
    env: JNIEnv<'_>,
    _: JObject<'_>,
) -> jstring {
    reply(&env, request("advertise"))
}
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_GroupServiceNative_stop(
    env: JNIEnv<'_>,
    _: JObject<'_>,
) -> jstring {
    reply(&env, request("stop"))
}
#[no_mangle]
pub extern "system" fn Java_com_railgunhamster_rhfiles_GroupServiceNative_setRecycleBinAccess(
    env: JNIEnv<'_>,
    _: JObject<'_>,
    enabled: jni::sys::jboolean,
) -> jstring {
    reply(&env, request(if enabled != 0 { "recycle-on" } else { "recycle-off" }))
}
