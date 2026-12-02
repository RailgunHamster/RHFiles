use rhfiles_module_abi::{self as abi, RequestV1, ServiceV1};
use rhfiles_transfer::{Peer, Service, Status};
use std::{ffi::c_void, path::PathBuf, sync::Mutex};

static SERVICE: Mutex<Option<Service>> = Mutex::new(None);

fn service() -> Result<Service, String> {
    SERVICE
        .lock()
        .map_err(|_| "互传状态不可用")?
        .clone()
        .ok_or_else(|| "请先开启附近互传".into())
}
fn local(value: String) -> Result<PathBuf, String> {
    let path = PathBuf::from(&value);
    let unc = value.starts_with("//")
        || (value.starts_with(r"\\") && !value.starts_with(r"\\?\"))
        || value.to_ascii_lowercase().starts_with(r"\\?\unc\");
    if !path.is_absolute() || unc {
        return Err("首版互传请选择本机文件或文件夹，不支持 SMB / SAF / 网盘位置".into());
    }
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    #[cfg(target_os = "android")]
    if !path.starts_with("/storage") {
        return Err("仅允许共享存储中的本机文件；网络或授权位置请先下载".into());
    }
    Ok(path)
}
fn start(data: PathBuf, alias: String) -> Result<Status, String> {
    let mut slot = SERVICE.lock().map_err(|_| "互传状态不可用")?;
    if let Some(status) = slot.as_ref().map(Service::status).filter(|s| s.running) {
        return Ok(status);
    }
    let instance = Service::start(data, alias, rhfiles_transfer::PORT, true)?;
    let status = instance.status();
    *slot = Some(instance);
    Ok(status)
}
fn status() -> Result<Option<Status>, String> {
    Ok(SERVICE
        .lock()
        .map_err(|_| "互传状态不可用")?
        .as_ref()
        .map(Service::status))
}
fn stop() -> Result<(), String> {
    if let Some(s) = SERVICE.lock().map_err(|_| "互传状态不可用")?.as_ref() {
        s.stop();
    }
    Ok(())
}
fn transferring() -> Result<bool, String> {
    Ok(SERVICE
        .try_lock()
        .ok()
        .and_then(|s| s.as_ref().map(Service::transferring))
        .unwrap_or(false))
}
fn probe(address: String) -> Result<Peer, String> {
    service()?.probe(&address)
}
fn send(
    peer_id: String,
    confirmed_fingerprint: String,
    sources: Vec<String>,
) -> Result<String, String> {
    service()?.send(
        &peer_id,
        &confirmed_fingerprint,
        sources.into_iter().map(local).collect::<Result<_, _>>()?,
    )
}
fn accept(id: String, destination: String) -> Result<(), String> {
    service()?.accept(&id, local(destination)?)
}
fn cancel(id: String) -> Result<(), String> {
    service()?.cancel(&id)
}
fn dispatch(operation: &str, input: &[u8]) -> Result<Option<Vec<u8>>, String> {
    abi::json_commands!(operation,input;start(data:PathBuf,alias:String),status(),stop(),transferring(),probe(address:String),
        send(peer_id:String,confirmed_fingerprint:String,sources:Vec<String>),accept(id:String,destination:String),cancel(id:String))
}
unsafe extern "C" fn invoke(_: *const c_void, r: *const RequestV1) -> i32 {
    abi::serve_json(r, dispatch)
}
#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, size: usize) -> i32 {
    abi::export(out, size, b"nearby-transfer", invoke)
}
