//! Stable control boundary for the desktop file service. Every operation on a
//! listener, including release of an updater reservation, targets its creating
//! factory and its original instance ID.
use rhfiles_module_abi::{Bytes, DesktopServiceStart, Factory, RequestV1, ServiceV1, BAD_ABI};
use rhfiles_modules::native::{self, Reply};
use rhfiles_service::{groups::authority::Request, ShareConfig, Status, UpdateActivity};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};
use std::{
    ffi::c_void,
    path::{Path, PathBuf},
    time::Duration,
};

static PROVIDER: rhfiles_modules::seed::Seed =
    rhfiles_modules::seed::Seed::new("desktop-file-server", "rhfiles_desktop_server");
unsafe extern "C" fn authority(_: *const c_void, input: *const RequestV1) -> i32 {
    let Some(input) = (unsafe { input.as_ref() }) else {
        return BAD_ABI;
    };
    if input.version != 1
        || input.size < size_of::<RequestV1>() as u32
        || unsafe { input.operation.view() } != Some(b"group.authority")
        || input.input.len > 4 * 1024 * 1024
    {
        return BAD_ABI;
    }
    let Some(bytes) = (unsafe { input.input.view() }) else {
        return BAD_ABI;
    };
    let Some(write) = input.write else {
        return BAD_ABI;
    };
    let result = (|| {
        let args: Request = serde_json::from_slice(bytes)
            .map_err(|_| rhfiles_service::Error::new("invalid_group", "设备组请求无效"))?;
        let groups = crate::lan_service::groups()
            .map_err(|e| rhfiles_service::Error::new("invalid_group", e))?;
        args.execute(&groups)
    })();
    let (status, body) = match result {
        Ok(value) => (1, value.to_string()),
        Err(e) => (-2, json!([e.code, e.message]).to_string()),
    };
    if unsafe { write(input.context, body.as_bytes().into()) } == 1 {
        status
    } else {
        BAD_ABI
    }
}
unsafe extern "C" fn group_factory(out: *mut ServiceV1, capacity: usize) -> i32 {
    unsafe { rhfiles_module_abi::export(out, capacity, b"desktop-group-authority", authority) }
}
fn decode<T: DeserializeOwned>(reply: Option<Reply>) -> Result<T, String> {
    match reply {
        Some(Reply::Json(bytes)) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
        Some(Reply::Error(e)) => Err(e),
        _ => Err("文件服务插件响应无效".into()),
    }
}
#[derive(Clone, Copy)]
struct Endpoint {
    factory: Factory,
    id: u64,
}
impl Endpoint {
    fn call<T: DeserializeOwned>(self, op: &str, args: Value) -> Result<T, String> {
        let bytes =
            serde_json::to_vec(&json!({"id":self.id,"args":args})).map_err(|e| e.to_string())?;
        decode(unsafe { native::call(self.factory, op, &bytes) })
    }
}
pub struct Service(Endpoint);
pub struct Reservation(Endpoint);
impl Drop for Reservation {
    fn drop(&mut self) {
        let _ = self.0.call::<()>("release", Value::Null);
    }
}
impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.0.call::<()>("stop", Value::Null);
    }
}
impl Service {
    pub fn start(
        data: &Path,
        shares: &[ShareConfig],
        port: u16,
        protected: &[PathBuf],
        share_recycle_bin: bool,
    ) -> Result<(Self, Status), String> {
        let factory = PROVIDER.factory()?;
        let config=serde_json::to_vec(&json!({"data":data,"shares":shares,"bind":format!("0.0.0.0:{port}"),"protected":protected,"shareRecycleBin":share_recycle_bin})).map_err(|e|e.to_string())?;
        let record = DesktopServiceStart {
            config: Bytes::from(config.as_slice()),
            authority: Some(group_factory),
        };
        #[derive(serde::Deserialize)]
        struct Started {
            id: u64,
            status: Status,
        }
        let started: Started = decode(unsafe { native::call_record(factory, "start", &record) })?;
        Ok((
            Self(Endpoint {
                factory,
                id: started.id,
            }),
            started.status,
        ))
    }
    pub fn status(&self) -> Result<Status, String> {
        self.0.call("status", Value::Null)
    }
    pub fn update_activity(&self, d: Duration) -> Result<UpdateActivity, String> {
        self.0.call("activity", json!({"ms":d.as_millis() as u64}))
    }
    pub fn reserve_update(&self, d: Duration) -> Result<Reservation, String> {
        self.0
            .call::<()>("reserve", json!({"ms":d.as_millis() as u64}))?;
        Ok(Reservation(self.0))
    }
    pub fn advertise_group_host(&self) -> Result<(), String> {
        self.0.call("advertise", Value::Null)
    }
    pub fn group_invitation(&self, id: &str, invite: bool) -> Result<Value, String> {
        self.0
            .call("invitation", json!({"group":id,"invite":invite}))
    }
    pub fn enable_webdav_compatibility(
        &self,
        domain: &str,
        port: u16,
        cert: &Path,
        key: &Path,
    ) -> Result<Value, String> {
        self.0.call(
            "webdav-enable",
            json!({"domain":domain,"port":port,"certificate":cert,"key":key}),
        )
    }
    pub fn disable_webdav_compatibility(&self) -> Result<(), String> {
        self.0.call("webdav-disable", Value::Null)
    }
    pub fn webdav_credentials(&self, group: &str, peer: &str) -> Result<Value, String> {
        self.0
            .call("credentials", json!({"group":group,"peer":peer}))
    }
    pub fn revoke_webdav_credentials(&self, group: &str, peer: &str) -> Result<(), String> {
        self.0.call("revoke", json!({"group":group,"peer":peer}))
    }
    pub fn webdav_diagnostics(&self) -> Result<Vec<Value>, String> {
        self.0.call("diagnostics", Value::Null)
    }
    pub fn set_recycle_bin_access(&self, enabled: bool) -> Result<(), String> {
        self.0
            .call("recycle-bin-access", json!({"enabled": enabled}))
    }
}
