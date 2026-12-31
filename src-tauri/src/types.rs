use rhfiles_core::enumerator;
pub use rhfiles_desktop_contract::*;
use std::collections::HashSet;
use std::sync::Mutex;

#[derive(Default)]
pub struct CancelState {
    active: HashSet<String>,
    cancelled: HashSet<String>,
    update_lock: Option<std::fs::File>,
    updating: bool,
    last_activity: Option<std::time::Instant>,
}
pub(crate) const UPDATE_QUIET:std::time::Duration=std::time::Duration::from_secs(30);

pub struct CancelFlag(pub Mutex<CancelState>);

pub struct ActiveOperation<'a> { cancel: &'a CancelFlag, id: String }
impl Drop for ActiveOperation<'_> {
    fn drop(&mut self) { self.cancel.clear(Some(&self.id)); }
}

impl CancelFlag {
    pub fn track_plugin(&self,id:&str)->Result<ActiveOperation<'_>,String>{
        self.activate(Some(id),true)?;
        Ok(ActiveOperation{cancel:self,id:Self::key(Some(id))})
    }
    pub fn begin(&self, kind: &str) -> Result<ActiveOperation<'_>, String> {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let id = format!("{kind}-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        self.reset(Some(&id))?;
        Ok(ActiveOperation { cancel: self, id })
    }
    fn key(operation_id: Option<&str>) -> String {
        operation_id
            .filter(|value| !value.trim().is_empty())
            .unwrap_or("legacy")
            .to_string()
    }

    pub fn reset(&self, operation_id: Option<&str>) -> Result<(), String> {
        self.activate(operation_id,false)
    }
    pub fn begin_named(&self, id:&str)->Result<ActiveOperation<'_>,String>{
        if id.is_empty()||id.len()>128||!id.bytes().all(|b|b.is_ascii_alphanumeric()||b"-_.".contains(&b)){return Err("[invalid_request] Invalid operation ID".into());}
        self.activate(Some(id),true)?;
        Ok(ActiveOperation{cancel:self,id:id.into()})
    }
    fn activate(&self, operation_id:Option<&str>,exclusive:bool)->Result<(),String>{
        let key = Self::key(operation_id);
        let mut state = self.0.lock().map_err(|error| error.to_string())?;
        if exclusive&&state.active.contains(&key){return Err("[busy] Operation ID is already active".into());}
        if state.updating { return Err("[update_busy] An update is being installed".into()); }
        if state.update_lock.is_none() {
            let lease = crate::profile::coordination_file("operations.lock")?;
            lease.try_lock_shared().map_err(|_| "[update_busy] An update is being installed")?;
            state.update_lock = Some(lease);
        }
        state.cancelled.remove(&key);
        state.active.insert(key);
        Ok(())
    }

    pub fn cancel(&self, operation_id: Option<&str>) -> Result<(), String> {
        let key = Self::key(operation_id);
        let mut state = self.0.lock().map_err(|error| error.to_string())?;
        if state.active.contains(&key) {
            state.cancelled.insert(key);
        }
        Ok(())
    }

    pub fn is_cancelled(&self, operation_id: Option<&str>) -> Result<bool, String> {
        Ok(self
            .0
            .lock()
            .map_err(|error| error.to_string())?
            .cancelled
            .contains(&Self::key(operation_id)))
    }

    pub fn clear(&self, operation_id: Option<&str>) {
        if let Ok(mut state) = self.0.lock() {
            let key = Self::key(operation_id);
            state.cancelled.remove(&key);
            if state.active.remove(&key) {state.last_activity=Some(std::time::Instant::now());}
            if state.active.is_empty() && !state.updating { state.update_lock = None; }
        }
    }

    pub fn begin_update(&self) -> Result<(), String> {
        self.begin_update_with_quiet(std::time::Duration::ZERO)
    }
    pub fn begin_update_with_quiet(&self,quiet:std::time::Duration) -> Result<(), String> {
        let mut state = self.0.lock().map_err(|e| e.to_string())?;
        if !state.active.is_empty() || state.updating {
            return Err("[update_busy] Wait for all file tasks to finish before updating".into());
        }
        if state.last_activity.is_some_and(|at|at.elapsed()<quiet){return Err("[update_deferred] 等待文件任务结束后的空闲时间 / Waiting for a quiet period after file tasks".into());}
        let lease = crate::profile::coordination_file("operations.lock")?;
        lease.try_lock().map_err(|_| "[update_busy] Another RHFiles instance is processing files")?;
        crate::profile::reserve_update()?;
        state.update_lock = Some(lease);
        state.updating = true;
        Ok(())
    }

    pub fn abort_update(&self) {
        if let Ok(mut state) = self.0.lock() {
            if state.updating {
                state.updating = false;
                state.update_lock = None;
                crate::profile::release_update();
            }
        }
    }
}

#[tauri::command]
pub fn get_update_readiness(automatic:Option<bool>,cancel:tauri::State<'_,CancelFlag>)->Result<serde_json::Value,String>{
    let quiet=if automatic.unwrap_or(true){UPDATE_QUIET}else{std::time::Duration::ZERO};
    let (tasks,remaining,updating)={let state=cancel.0.lock().map_err(|e|e.to_string())?;(state.active.len(),state.last_activity.map(|at|quiet.saturating_sub(at.elapsed()).as_millis() as u64).unwrap_or(0),state.updating)};
    let server=crate::lan_service::update_activity(quiet)?;
    let mut reasons=Vec::new();
    if tasks>0{reasons.push("file_tasks");}if updating{reasons.push("updating");}
    if tasks==0&&!updating{let lease=crate::profile::coordination_file("operations.lock")?;if lease.try_lock().is_err(){reasons.push("other_instance_tasks");}}
    if server.active_requests>0{reasons.push("server_requests");}
    let remaining=remaining.max(server.quiet_remaining_ms);
    if remaining>0{reasons.push("quiet_period");}
    Ok(serde_json::json!({"ready":reasons.is_empty(),"reasons":reasons,"activeFileTasks":tasks,"activeServerRequests":server.active_requests,"retryAfterMs":remaining.max(5000)}))
}

#[cfg(test)]
mod cancel_flag_tests {
    use super::*;
    #[test]
    fn duplicate_named_operation_cannot_clear_or_cancel_the_original_guard() {
        let flag=CancelFlag(Mutex::new(CancelState::default()));
        let guard=flag.begin_named("owned-remote-1").unwrap();
        assert!(flag.begin_named("owned-remote-1").is_err());
        flag.cancel(Some("owned-remote-1")).unwrap();assert!(flag.is_cancelled(Some("owned-remote-1")).unwrap());
        drop(guard);assert!(!flag.is_cancelled(Some("owned-remote-1")).unwrap());
        assert!(flag.begin_named("owned-remote-1").is_ok());assert!(flag.begin_named("../not-safe").is_err());
    }

    #[test]
    fn cancellation_is_scoped_to_active_operations() {
        let flag = CancelFlag(Mutex::new(CancelState::default()));
        flag.cancel(Some("inactive")).unwrap();
        assert!(!flag.is_cancelled(Some("inactive")).unwrap());

        flag.reset(Some("first")).unwrap();
        flag.reset(Some("second")).unwrap();
        flag.cancel(Some("first")).unwrap();
        assert!(flag.is_cancelled(Some("first")).unwrap());
        assert!(!flag.is_cancelled(Some("second")).unwrap());

        flag.clear(Some("first"));
        assert!(!flag.is_cancelled(Some("first")).unwrap());
    }

    #[test]
    fn operation_guard_blocks_update_and_releases_on_early_return() {
        let flag = CancelFlag(Mutex::new(CancelState::default()));
        {
            let _operation = flag.begin("compress").unwrap();
            assert!(flag.begin_update().unwrap_err().contains("[update_busy]"));
            assert_eq!(flag.0.lock().unwrap().active.len(), 1);
        }
        let state = flag.0.lock().unwrap();
        assert!(state.active.is_empty());
        assert!(state.update_lock.is_none());
    }

    #[test]
    fn update_reservation_prevents_new_operations() {
        let flag = CancelFlag(Mutex::new(CancelState { updating: true, ..Default::default() }));
        assert!(flag.reset(Some("copy")).unwrap_err().contains("[update_busy]"));
    }
    #[test]
    fn automatic_update_waits_for_quiet_after_the_last_file_guard_finishes(){
        let flag=CancelFlag(Mutex::new(CancelState::default()));
        let operation=flag.begin("copy").unwrap();drop(operation);
        assert!(flag.begin_update_with_quiet(UPDATE_QUIET).unwrap_err().contains("[update_deferred]"));
        assert!(!flag.0.lock().unwrap().updating,"deferral must not reserve the updater or block more file work");
        assert!(flag.begin("next-copy").is_ok());
    }
}

pub fn format_time(t: std::time::SystemTime) -> String {
    enumerator::format_time_proper(t)
}

pub fn file_info_from_entry(e: &rhfiles_core::FileEntry) -> FileInfo {
    FileInfo {
        name: e.name.clone(),
        path: e.path.to_string_lossy().into_owned(),
        extension: e.extension.clone(),
        is_dir: e.is_dir,
        is_hidden: e.is_hidden,
        is_system: e.is_system,
        is_dot: e.is_dot,
        size: e.size,
        size_display: e.display_size(),
        modified: format_time(e.modified),
        created: format_time(e.created),
        modified_ts: e
            .modified
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        created_ts: e
            .created
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0),
        folder_size: None,
    }
}
