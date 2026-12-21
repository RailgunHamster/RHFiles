use crate::cordis::PluginInfo;
use crate::{native::Reply, Registry, Transport};
use std::borrow::Cow;
use std::sync::Arc;
use tauri::{
    ipc::{Invoke, InvokeBody, Response},
    Runtime,
};

/// Read the mounted services of this app instance at request time. JNI surfaces
/// and linked byte implementations can appear after the main window opens.
pub struct PluginInspector(Box<dyn Fn() -> Vec<PluginInfo> + Send + Sync>);

pub fn inspector<T: 'static>(
    registry: Arc<Registry<T>>,
    platform: fn() -> Vec<PluginInfo>,
) -> PluginInspector {
    PluginInspector(Box::new(move || {
        let mut plugins = registry.plugins("app");
        plugins.extend(crate::native::plugins());
        plugins.extend(platform());
        plugins
    }))
}

#[tauri::command]
pub fn plugin_catalog(inspector: tauri::State<'_, PluginInspector>) -> Vec<PluginInfo> {
    (inspector.0)()
}

pub struct PluginController(pub Box<dyn Fn(&str, bool) -> Result<PluginInfo, String> + Send + Sync>);

#[tauri::command]
pub fn set_plugin_enabled(
    id: String,
    enabled: bool,
    controller: tauri::State<'_, PluginController>,
) -> Result<PluginInfo, String> {
    (controller.0)(&id, enabled)
}

pub fn registry<R: Runtime>() -> Registry<Invoke<R>> {
    let mut registry = Registry::with_transport(Transport {
        input: |message: &Invoke<R>| match message.message.payload() {
            InvokeBody::Raw(bytes) => Ok(Cow::Borrowed(bytes)),
            InvokeBody::Json(value) => serde_json::to_vec(value)
                .map(Cow::Owned)
                .map_err(|e| e.to_string()),
        },
        complete: |message, reply| match reply {
            Reply::Json(bytes) => match serde_json::from_slice::<serde_json::Value>(&bytes) {
                Ok(value) => message.resolver.resolve(value),
                Err(error) => message.resolver.reject(error.to_string()),
            },
            Reply::Binary(bytes) => message.resolver.resolve(Response::new(bytes)),
            Reply::Error(error) => message.resolver.reject(error),
        },
    });
    registry.protect_domain("application");
    registry
}

/// The OS thread only captures the input. Disk access, tool invocation and
/// dynamic library loading run on the blocking pool, including after an update.
pub async fn json_command(
    seed: &'static crate::seed::Seed,
    operation: &'static str,
    request: tauri::ipc::Request<'_>,
) -> Result<serde_json::Value, String> {
    let bytes = match request.body() {
        InvokeBody::Json(value) => serde_json::to_vec(value).map_err(|e| e.to_string())?,
        InvokeBody::Raw(_) => return Err("Expected JSON arguments".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let factory = seed.factory()?;
        match unsafe { crate::native::call(factory, operation, &bytes) } {
            Some(Reply::Json(output)) => serde_json::from_slice(&output).map_err(|e| e.to_string()),
            Some(Reply::Error(error)) => Err(error),
            _ => Err(format!("Cordis plugin did not handle {operation}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[macro_export]
macro_rules! json_ipc_commands {
    ($seed:ident; $($name:ident),+ $(,)?) => {$(
        #[tauri::command]
        pub async fn $name(request:tauri::ipc::Request<'_>)->Result<serde_json::Value,String> {
            $crate::tauri_host::json_command(&$seed,stringify!($name),request).await
        }
    )+};
}
