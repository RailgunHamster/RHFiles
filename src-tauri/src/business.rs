//! Synchronous service calls. Acquire the selected factory once. No registry
//! lock is held during IO; the old library stays mapped for in-flight jobs.
use crate::types::CancelFlag;
use rhfiles_module_abi::{Bytes, TaskV1};
use rhfiles_modules::{
    native::{Factory, Reply},
    seed::Seed,
};
use serde::{Serialize, de::DeserializeOwned};
use std::{ffi::c_void, path::PathBuf};
use tauri::Emitter;

pub struct Provider(Seed);
impl Provider {
    pub const fn new(id: &'static str, library: &'static str) -> Self {
        Self(Seed::new(id, library))
    }
    pub fn pin(&'static self) -> Result<Call<'static>, String> {
        Ok(Call {
            factory: self.0.factory()?,
            app: None,
            cancel: None,
            path: None,
        })
    }
    pub fn call<T: DeserializeOwned>(
        &'static self,
        name: &str,
        args: impl Serialize,
    ) -> Result<T, String> {
        self.pin()?.call(name, args)
    }
}
pub struct Call<'a> {
    factory: Factory,
    app: Option<&'a tauri::AppHandle>,
    cancel: Option<(&'a CancelFlag, &'a str)>,
    path: Option<PathBuf>,
}
unsafe extern "C" fn cancelled(ctx: *const c_void) -> i32 {
    std::panic::catch_unwind(|| {
        let call = unsafe { &*ctx.cast::<Call>() };
        let Some((flag, id)) = call.cancel else {
            return -1;
        };
        flag.is_cancelled(Some(id)).map(i32::from).unwrap_or(-1)
    })
    .unwrap_or(-1)
}
unsafe extern "C" fn progress(ctx: *const c_void, data: Bytes) -> i32 {
    std::panic::catch_unwind(|| {
        let call = unsafe { &*ctx.cast::<Call>() };
        let Some(app) = call.app else { return 0 };
        let Some(bytes) = (unsafe { data.view() }) else {
            return 0;
        };
        let Ok((event, value)) = serde_json::from_slice::<(&str, serde_json::Value)>(bytes) else {
            return 0;
        };
        if !matches!(event, "op-progress" | "media-conversion-progress") {
            return 0;
        }
        i32::from(app.emit(event, value).is_ok())
    })
    .unwrap_or(0)
}
impl<'a> Call<'a> {
    pub fn path(mut self, path: Option<PathBuf>) -> Self {
        self.path = path;
        self
    }
    pub fn task<'b>(
        self,
        app: &'b tauri::AppHandle,
        cancel: &'b CancelFlag,
        id: &'b str,
    ) -> Call<'b> {
        Call {
            factory: self.factory,
            app: Some(app),
            cancel: Some((cancel, id)),
            path: self.path,
        }
    }
    pub fn call<T: DeserializeOwned>(&self, name: &str, args: impl Serialize) -> Result<T, String> {
        let args = serde_json::to_vec(&args).map_err(|e| e.to_string())?;
        let path = serde_json::to_vec(&self.path).map_err(|e| e.to_string())?;
        let record = TaskV1 {
            arguments: args.as_slice().into(),
            tool: path.as_slice().into(),
            context: std::ptr::from_ref(self).cast(),
            cancelled: Some(cancelled),
            progress: Some(progress),
        };
        // Only the private desktop provider ABI accepts this record. It cannot
        // retain the references after the reply has crossed the boundary.
        match unsafe {
            rhfiles_modules::native::call_record(
                self.factory,
                &format!("desktop.task/{name}"),
                &record,
            )
        } {
            Some(Reply::Json(data)) => {
                serde_json::from_slice(&data).map_err(|e| format!("{name}: {e}"))
            }
            Some(Reply::Error(error)) => Err(error),
            _ => Err(format!("Provider did not handle {name}")),
        }
    }
}
