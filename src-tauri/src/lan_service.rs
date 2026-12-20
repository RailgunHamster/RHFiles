//! Local-only administration. Network clients cannot change roots or grants.
use crate::server_component::Service;
use rhfiles_service::ShareConfig;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, Mutex, OnceLock},
};

static SERVICE: OnceLock<Mutex<Option<Service>>> = OnceLock::new();
static STARTUP_ERROR: Mutex<Option<String>> = Mutex::new(None);
static UPDATING:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
pub(crate) struct UpdateReservation { _service:Option<crate::server_component::Reservation> }
impl Drop for UpdateReservation {fn drop(&mut self){UPDATING.store(false,std::sync::atomic::Ordering::Release);}}
pub(crate) fn reserve_update(quiet:std::time::Duration)->Result<UpdateReservation,String>{
    let service=slot().lock().map_err(|_|"服务状态不可用")?;
    if UPDATING.load(std::sync::atomic::Ordering::Acquire){return Err("[update_busy] 服务正在更新".into());}
    let reservation=service.as_ref().map(|s|s.reserve_update(quiet)).transpose()?;
    UPDATING.store(true,std::sync::atomic::Ordering::Release);
    Ok(UpdateReservation{_service:reservation})
}
pub(crate) fn update_activity(quiet:std::time::Duration)->Result<rhfiles_service::UpdateActivity,String>{
    Ok(slot().lock().map_err(|_|"服务状态不可用")?.as_ref().map(|s|s.update_activity(quiet)).transpose()?.unwrap_or(rhfiles_service::UpdateActivity{active_requests:0,quiet_remaining_ms:0}))
}

#[tauri::command]
pub fn lan_service_webdav_compatibility()->Result<serde_json::Value,String>{
    #[cfg(windows)]
    let client=unsafe{
        use windows::Win32::System::Services::*;
        let manager=OpenSCManagerW(None,None,SC_MANAGER_CONNECT);
        match manager {
            Err(error)=>serde_json::json!({"state":"unknown","error":error.to_string()}),
            Ok(manager)=>{
                let service=OpenServiceW(manager,windows::core::w!("WebClient"),SERVICE_QUERY_STATUS);
                let result=match service{
                    Err(error)=>serde_json::json!({"state":if error.code().0 as u32&0xffff==1060{"not_installed"}else{"unknown"},"error":error.to_string()}),
                    Ok(service)=>{let mut status=SERVICE_STATUS::default();let result=QueryServiceStatus(service,&mut status);let _=CloseServiceHandle(service);
                        match result{Ok(())=>serde_json::json!({"state":if status.dwCurrentState==SERVICE_RUNNING{"running"}else if status.dwCurrentState==SERVICE_STOPPED{"stopped"}else{"pending"}}),Err(error)=>serde_json::json!({"state":"unknown","error":error.to_string()})}
                    }
                };let _=CloseServiceHandle(manager);result
            }
        }
    };
    #[cfg(not(windows))]
    let client=serde_json::json!({"state":"not_windows"});
    let service=slot().lock().map_err(|_| "服务状态不可用")?;
    let gateway=service.as_ref().map(Service::status).transpose()?.and_then(|s|s.webdav_compatibility);
    let failures=service.as_ref().map(Service::webdav_diagnostics).transpose()?.unwrap_or_default();
    Ok(serde_json::json!({"windowsExplorerDirect":gateway.is_some(),"gateway":gateway,"authentication":"device-group-bound-compatibility",
        "webClient":client,"recentFailures":failures,"reasonCodes":if gateway.is_some(){vec![]}else{vec!["enable_trusted_webdav_gateway"]},
        "supportsDeviceGroupRevocation":true,"standalonePairing":false,"changedSystemSettings":false,
        "reference":"https://learn.microsoft.com/en-us/iis/publish/using-webdav/using-the-webdav-redirector"}))
}
#[tauri::command]
pub async fn lan_service_webdav(action:String,args:serde_json::Value)->Result<serde_json::Value,String>{
    tauri::async_runtime::spawn_blocking(move||{let guard=slot().lock().map_err(|_|"服务状态不可用")?;let service=guard.as_ref().ok_or("请先启动文件服务")?;crate::webdav_compat::action(service,&action,&args)}).await.map_err(|e|e.to_string())?
}
fn slot() -> &'static Mutex<Option<Service>> {
    SERVICE.get_or_init(|| Mutex::new(None))
}
fn directory() -> Result<std::path::PathBuf, String> {
    Ok(crate::profile::data_dir()?.join("lan-service-v1"))
}
static GROUPS: OnceLock<Mutex<Option<Arc<rhfiles_service::groups::Groups>>>> = OnceLock::new();
pub(crate) fn groups() -> Result<Arc<rhfiles_service::groups::Groups>, String> {
    let mut slot = GROUPS
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| "设备组状态不可用")?;
    if let Some(groups) = &*slot {
        return Ok(groups.clone());
    }
    let groups =
        Arc::new(rhfiles_service::groups::Groups::open(&directory()?).map_err(|e| e.to_string())?);
    *slot = Some(groups.clone());
    Ok(groups)
}
pub(crate) fn advertise_groups() -> Result<(), String> {
    if let Some(service) = slot().lock().map_err(|_| "服务状态不可用")?.as_ref() {
        service.advertise_group_host().map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub(crate) fn is_running() -> bool {
    slot().lock().ok().is_some_and(|service| service.is_some())
}
pub(crate) fn group_invitation(id: &str, can_invite: bool) -> Result<serde_json::Value, String> {
    slot()
        .lock()
        .map_err(|_| "服务状态不可用")?
        .as_ref()
        .ok_or("请先启动文件服务，再生成设备组邀请")?
        .group_invitation(id, can_invite)
        .map_err(|e| e.to_string())
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    #[serde(default)]
    shares: Vec<ShareConfig>,
    #[serde(default = "port")]
    port: u16,
    #[serde(default)]
    auto_start: bool,
    #[serde(default = "default_true")]
    share_recycle_bin: bool,
    #[serde(default, rename="newDevicePermissions", skip_serializing)]
    _retired_device_permissions: Option<serde_json::Value>,
}
fn port() -> u16 {
    39128
}
impl Default for Config {
    fn default() -> Self {
        Self {
            shares: vec![],
            port: port(),
            auto_start: false,
            share_recycle_bin: true,
            _retired_device_permissions: None,
        }
    }
}
fn read_config(path: &Path) -> Result<Config, String> {
    match std::fs::read(path.join("config.json")) {
        Ok(bytes) if bytes.len() <= 262144 => serde_json::from_slice(&bytes)
            .map_err(|e| format!("文件服务配置损坏 / Invalid service configuration: {e}")),
        Ok(_) => Err("文件服务配置过大 / Service configuration is too large".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Config::default()),
        Err(e) => Err(e.to_string()),
    }
}
fn save_config(path: &Path, config: &Config) -> Result<(), String> {
    use std::io::Write;
    std::fs::create_dir_all(path).map_err(|e| e.to_string())?;
    let mut temporary = tempfile::NamedTempFile::new_in(path).map_err(|e| e.to_string())?;
    temporary
        .write_all(&serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    temporary.as_file().sync_all().map_err(|e| e.to_string())?;
    temporary
        .persist(path.join("config.json"))
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn start(mut config: Config) -> Result<rhfiles_service::Status, String> {
    let mut service = slot().lock().map_err(|_| "服务状态不可用")?;
    if UPDATING.load(std::sync::atomic::Ordering::Acquire){return Err("[update_busy] 请等待更新完成后启动文件服务".into());}
    if service.is_some() {
        return Err("请先停止文件服务，再更改共享或端口".into());
    }
    service.take();
    let directory = directory()?;
    // Read preferences under the same lock as all settings writers. Starting
    // a listener must not overwrite a concurrent autosave or old clients' defaults.
    let saved = read_config(&directory)?;
    config.auto_start = saved.auto_start;
    config.share_recycle_bin = saved.share_recycle_bin;
    let (running,_) = Service::start(&directory, &config.shares, config.port, &[crate::profile::user_root()?], config.share_recycle_bin)?;
    save_config(&directory, &config)?;
    *STARTUP_ERROR.lock().map_err(|_|"服务状态不可用")?=None;
    if let Err(error)=crate::webdav_compat::restore(&running){*STARTUP_ERROR.lock().map_err(|_|"服务状态不可用")?=Some(format!("WebDAV 兼容入口恢复失败；设备组服务不受影响：{error}"));}
    let status = running.status()?;
    *service = Some(running);
    drop(service);
    crate::device_groups::publish_service_records();
    Ok(status)
}

/// Restore independently of the WebView; startup errors stay visible in settings.
pub(crate) fn restore_if_enabled() {
    let result = (|| {
        let config = read_config(&directory()?)?;
        if config.auto_start
            && !slot()
                .lock()
                .map_err(|_| "服务状态不可用")?
                .as_ref()
                .is_some()
        {
            start(config)?;
        }
        Ok::<_, String>(())
    })();
    if let Err(error) = result {
        eprintln!("RHFiles LAN service auto-start failed: {error}");
        if let Ok(mut state) = STARTUP_ERROR.lock() {
            *state = Some(error);
        }
    }
}

#[tauri::command]
pub async fn lan_service_state() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let config=read_config(&directory()?)?;
        let startup_error=STARTUP_ERROR.lock().map_err(|_|"服务状态不可用")?.clone();
        let status=slot().lock().map_err(|_|"服务状态不可用")?.as_ref().map(Service::status).transpose()?;
        Ok(serde_json::json!({"config":config,"webdavConfig":crate::webdav_compat::settings()?,
            "startup":{"supported":crate::lan_startup::supported(),"loginEnabled":crate::lan_startup::entry()?.is_some()},
            "startupError":startup_error,"status":status}))
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn lan_service_start(config: Config) -> Result<rhfiles_service::Status, String> {
    tauri::async_runtime::spawn_blocking(move || start(config))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn lan_service_startup(auto_start: bool, login: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = slot().lock().map_err(|_| "服务状态不可用")?;
        if login && !auto_start {
            return Err(
                "登录启动必须同时启用恢复服务 / Enable service restore before login startup".into(),
            );
        }
        let directory = directory()?;
        let mut config = read_config(&directory)?;
        if auto_start && config.shares.is_empty() {
            return Err(
                "请先添加共享并成功启动一次 / Configure and start shared folders first".into(),
            );
        }
        let previous = crate::lan_startup::entry()?;
        let desired = if login {
            Some(crate::lan_startup::desired_entry()?)
        } else {
            None
        };
        crate::lan_startup::write_entry(desired.as_deref())?;
        config.auto_start = auto_start;
        if let Err(error) = save_config(&directory, &config) {
            if let Err(rollback) = crate::lan_startup::write_entry(previous.as_deref()) {
                return Err(format!(
                    "{error}; 恢复登录启动设置也失败 / Startup rollback also failed: {rollback}"
                ));
            }
            return Err(error);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn lan_service_recycle_bin_access(enabled: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let guard = slot().lock().map_err(|_| "服务状态不可用")?;
        let directory = directory()?;
        let mut config = read_config(&directory)?;
        config.share_recycle_bin = enabled;
        save_config(&directory, &config)?;
        if let Some(service) = guard.as_ref() {
            service.set_recycle_bin_access(enabled)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn lan_service_stop() -> Result<(), String> {
    slot().lock().map_err(|_| "服务状态不可用")?.take();
    Ok(())
}
#[tauri::command]
pub async fn lan_service_drives() -> Result<Vec<ShareConfig>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        #[cfg(windows)]
        {
            use windows::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives};
            use windows::core::PCWSTR;
            let mask = unsafe { GetLogicalDrives() };
            let mut roots = Vec::new();
            for i in 0..26 {
                if mask & (1 << i) == 0 {
                    continue;
                }
                let letter = (b'A' + i) as char;
                let path = format!("{letter}:\\");
                let wide = path.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
                // Filter locally before opening any root or asking for volume
                // information: mapped/network drives can block the redirector.
                if matches!(unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) }, 2 | 3) {
                    roots.push(ShareConfig {
                        name: letter.to_string(),
                        path: path.into(),
                    });
                }
            }
            Ok(roots)
        }
        #[cfg(not(windows))]
        Err("请手动添加本机目录 / Add local folders manually on this platform".into())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_config_is_opt_in_and_uses_the_correct_default_port() {
        let config: Config = serde_json::from_str(r#"{"shares":[]}"#).unwrap();
        assert_eq!(config.port, 39128);
        assert!(!config.auto_start);
        assert!(config.share_recycle_bin);
        assert!(!serde_json::to_value(&config).unwrap().as_object().unwrap().contains_key("newDevicePermissions"));
        assert_eq!(Config::default().port, 39128);
        assert!(Config::default().share_recycle_bin);
        let disabled: Config = serde_json::from_str(r#"{"shares":[],"shareRecycleBin":false}"#).unwrap();
        assert!(!disabled.share_recycle_bin);
        assert!(serde_json::from_str::<Config>(r#"{"autoStart":true,"oops":1}"#).is_err());
    }
    #[test]
    fn atomic_config_roundtrip_and_corruption_is_not_silently_ignored() {
        let directory = tempfile::tempdir().unwrap();
        let mut config = read_config(directory.path()).unwrap();
        assert!(!config.auto_start);
        config.auto_start = true;
        save_config(directory.path(), &config).unwrap();
        assert!(read_config(directory.path()).unwrap().auto_start);
        config.auto_start = false;
        save_config(directory.path(), &config).unwrap();
        assert!(!read_config(directory.path()).unwrap().auto_start);
        std::fs::write(directory.path().join("config.json"), b"broken").unwrap();
        assert!(read_config(directory.path()).is_err());
    }
}
