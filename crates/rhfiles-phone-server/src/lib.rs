#![cfg(target_os = "android")]
//! JNI host for the same HTTPS/JSON/WebDAV service as Windows. Android keeps
//! its Keystore identity and membership; this module never opens another key.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use jni::{
    objects::{GlobalRef, JObject, JString, JValue},
    JNIEnv, JavaVM,
};
use rhfiles_service::{
    groups::{Groups, Packet, Server, ServerGroupBackend, Signed},
    Error, Permissions, Service, ShareConfig,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
};

static SERVICE: OnceLock<Mutex<Option<Service>>> = OnceLock::new();
fn slot() -> &'static Mutex<Option<Service>> {
    SERVICE.get_or_init(Default::default)
}
fn bad(message: &str) -> Error {
    Error::new("invalid_group", message)
}
struct Authority {
    vm: JavaVM,
    object: GlobalRef,
    key: String,
}
impl Authority {
    fn invoke(&self, command: &str, args: Value) -> rhfiles_service::Result<Value> {
        let mut env = self
            .vm
            .attach_current_thread_as_daemon()
            .map_err(|_| bad("无法连接 Android 设备组存储"))?;
        let result = env.with_local_frame(16, |env| -> jni::errors::Result<String> {
            let op = env.new_string(command)?;
            let args = env.new_string(args.to_string())?;
            let reply = JString::from(
                env.call_method(
                    self.object.as_obj(),
                    "invoke",
                    "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(op.as_ref()), JValue::Object(args.as_ref())],
                )?
                .l()?,
            );
            let text: String = env.get_string(&reply)?.into();
            Ok(text)
        });
        let text = match result {
            Ok(v) => v,
            Err(_) => {
                let _ = env.exception_clear();
                return Err(bad("Android 设备组回调失败"));
            }
        };
        if text.len() > 4 * 1024 * 1024 {
            return Err(bad("Android 设备组响应过大"));
        }
        let value: Value =
            serde_json::from_str(&text).map_err(|_| bad("Android 设备组响应无效"))?;
        if let Some(error) = value.get("error") {
            let code = match error["code"].as_str() {
                Some("unauthorized") => "unauthorized",
                Some("forbidden") => "forbidden",
                _ => "invalid_group",
            };
            return Err(Error::new(
                code,
                error["message"]
                    .as_str()
                    .unwrap_or("设备组授权不可用")
                    .chars()
                    .take(240)
                    .collect::<String>(),
            ));
        }
        value
            .get("result")
            .cloned()
            .ok_or_else(|| bad("Android 设备组响应缺少结果"))
    }
}
impl ServerGroupBackend for Authority {
    fn public_key(&self) -> String {
        self.key.clone()
    }
    fn packet(&self, id: &str) -> rhfiles_service::Result<Packet> {
        serde_json::from_value(self.invoke("packet", json!({"id":id}))?)
            .map_err(|_| bad("Android 组证明无效"))
    }
    fn advertise(&self, server: Server) -> rhfiles_service::Result<()> {
        self.invoke("advertise", json!({"server":server}))?;
        Ok(())
    }
    fn accept(&self, id: &str, packet: &Packet, peer: &str) -> rhfiles_service::Result<String> {
        self.invoke("accept", json!({"id":id,"packet":packet,"peer":peer}))?
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| bad("组成员名称无效"))
    }
    fn access(
        &self,
        id: &str,
        peer: &str,
        files: bool,
    ) -> rhfiles_service::Result<(Permissions, String)> {
        let value = self.invoke("access", json!({"id":id,"peer":peer,"files":files}))?;
        Ok((
            serde_json::from_value(value["permissions"].clone())
                .map_err(|_| bad("设备组权限无效"))?,
            value["epoch"]
                .as_str()
                .ok_or_else(|| bad("设备组实例无效"))?
                .into(),
        ))
    }
    fn sign(&self, message: &[u8]) -> rhfiles_service::Result<Vec<u8>> {
        let result = self.invoke("sign", json!({"message":B64.encode(message)}))?;
        B64.decode(result.as_str().ok_or_else(|| bad("设备身份签名无效"))?)
            .map_err(|_| bad("设备身份签名编码无效"))
    }
    fn approve(&self, id: &str, request: &Signed, invite: bool) -> rhfiles_service::Result<Packet> {
        serde_json::from_value(self.invoke(
            "approve",
            json!({"id":id,"request":request,"invite":invite}),
        )?)
        .map_err(|_| bad("入组证明无效"))
    }
    fn require_inviter(&self, id: &str) -> rhfiles_service::Result<()> {
        self.invoke("requireInviter", json!({"id":id}))?;
        Ok(())
    }
    fn state(&self) -> rhfiles_service::Result<Value> {
        self.invoke("state", json!({}))
    }
}
fn default_true() -> bool {
    true
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    directory: PathBuf,
    shares: Vec<ShareConfig>,
    port: u16,
    #[serde(default = "default_true")]
    share_recycle_bin: bool,
}
fn start(
    env: &mut JNIEnv<'_>,
    config: JString<'_>,
    authority: JObject<'_>,
) -> Result<Value, String> {
    let mut all = slot().lock().map_err(|_| "文件服务状态不可用")?;
    if all.is_some() {
        return Err("文件服务已经运行，请先停止再修改共享目录".into());
    }
    let raw: String = env
        .get_string(&config)
        .map_err(|_| "文件服务参数无效")?
        .into();
    if raw.len() > 65536 {
        return Err("文件服务参数过大".into());
    }
    let config: Config = serde_json::from_str(&raw).map_err(|_| "文件服务参数无效")?;
    if !config.directory.is_absolute() {
        return Err("服务私有目录无效".into());
    }
    let mut bridge = Authority {
        vm: env.get_java_vm().map_err(|_| "Java VM 不可用")?,
        object: env
            .new_global_ref(authority)
            .map_err(|_| "无法登记设备组回调")?,
        key: String::new(),
    };
    bridge.key = bridge
        .invoke("publicKey", json!({}))
        .map_err(|e| e.to_string())?
        .as_str()
        .ok_or("Android 设备公钥无效")?
        .into();
    let groups = Arc::new(
        Groups::with_server_backend(&config.directory, Arc::new(bridge))
            .map_err(|e| e.to_string())?,
    );
    let service = Service::start_grouped(
        &config.directory,
        config.shares,
        ([0, 0, 0, 0], config.port).into(),
        &[],
        groups,
    )
    .map_err(|e| e.to_string())?;
    service.set_recycle_bin_access(config.share_recycle_bin);
    let result = json!(service.status());
    *all = Some(service);
    Ok(result)
}

use rhfiles_module_abi::{AndroidServiceStart, RequestV1, ServiceV1, BAD_ABI, V1};
use std::{ffi::c_void, mem::size_of};

unsafe fn handle(operation: &[u8], request: &RequestV1) -> Result<Value, String> {
    match operation {
        b"start" => {
            if request.input.len != size_of::<AndroidServiceStart>() || request.input.data.is_null()
            {
                return Err("Invalid file service start record".into());
            }
            let record = request
                .input
                .data
                .cast::<AndroidServiceStart>()
                .read_unaligned();
            if record.config.is_null() || record.authority.is_null() || record.env.is_null() {
                return Err("Missing Android file service arguments".into());
            }
            let mut env = JNIEnv::from_raw(record.env.cast()).map_err(|e| e.to_string())?;
            start(
                &mut env,
                JString::from_raw(record.config.cast()),
                JObject::from_raw(record.authority.cast()),
            )
        }
        b"state" | b"advertise" | b"stop" | b"recycle-on" | b"recycle-off" => {
            let mut service = slot().lock().map_err(|_| "文件服务状态不可用")?;
            match operation {
                b"state" => Ok(service
                    .as_ref()
                    .map(|s| json!(s.status()))
                    .unwrap_or_else(|| json!({"running": false}))),
                b"advertise" => {
                    if let Some(server) = service.as_ref() {
                        server.advertise_group_host().map_err(|e| e.to_string())?;
                    }
                    Ok(json!({}))
                }
                b"recycle-on" | b"recycle-off" => {
                    let enabled = operation == b"recycle-on";
                    if let Some(server) = service.as_ref() {
                        server.set_recycle_bin_access(enabled);
                        Ok(json!(server.status()))
                    } else {
                        Ok(json!({"running": false, "shareRecycleBin": enabled}))
                    }
                }
                _ => {
                    service.take();
                    Ok(json!({"running": false}))
                }
            }
        }
        _ => Err("Unsupported file service operation".into()),
    }
}

unsafe extern "C" fn invoke(_: *const c_void, request: *const RequestV1) -> i32 {
    let Some(request) = request.as_ref() else {
        return BAD_ABI;
    };
    if request.size < size_of::<RequestV1>() as u32
        || request.version != V1
        || request.operation.data.is_null()
        || request.operation.len > 16
    {
        return BAD_ABI;
    }
    let Some(write) = request.write else {
        return BAD_ABI;
    };
    let operation = std::slice::from_raw_parts(request.operation.data, request.operation.len);
    let (status, output) = match handle(operation, request) {
        Ok(value) => (1, value.to_string()),
        Err(error) => (-2, error),
    };
    if write(request.context, output.as_bytes().into()) == 1 {
        status
    } else {
        BAD_ABI
    }
}

/// # Safety
/// The loader supplies a writable ABI table of the indicated capacity.
#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, capacity: usize) -> i32 {
    if out.is_null() || capacity < size_of::<ServiceV1>() {
        return BAD_ABI;
    }
    out.write(ServiceV1 {
        size: size_of::<ServiceV1>() as u32,
        version: V1,
        name: b"phone-file-server".as_slice().into(),
        context: std::ptr::null(),
        invoke: Some(invoke),
    });
    1
}
