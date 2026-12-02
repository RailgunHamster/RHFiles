//! Shared state, command registration and application bootstrap.

mod feature_modules;
#[cfg(target_os = "android")]
mod kotlin_modules;
#[cfg(target_os = "android")]
mod surface_assets;
pub mod device;
pub mod commands;
pub mod fs_ops;
pub mod index;
pub mod log;
pub mod server;

#[cfg(target_os = "android")]
mod group_service;
#[path="../../../src-tauri/src/nearby.rs"]
pub mod nearby;

use serde::Serialize;
use std::path::PathBuf;

pub use index::{SearchHit, SharedIndex};

/// Process-wide state handed to every command through Tauri's managed state.
pub struct AppState {
    pub index: SharedIndex,
    pub server: server::SharedServer,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub version: &'static str,
    pub platform: &'static str,
    pub android_api: Option<u32>,
}

/// Command module for the build identity.
///
/// Kept out of the crate root on purpose: `#[tauri::command]` exports a helper
/// macro named after the function, and a `macro_export` macro defined directly
/// in the crate root collides with its own re-export there.
pub mod app {
    #[tauri::command]
    pub fn app_info() -> super::AppInfo {
        super::AppInfo {
            version: env!("CARGO_PKG_VERSION"),
            platform: std::env::consts::OS,
            android_api: super::device::android_api_level(),
        }
    }
}

/// Absolute path of the application-private data directory, as reported by
/// Tauri. Used for the search index database and logs.
pub fn app_data_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> PathBuf {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("/data/local/tmp/rhfiles"))
}

/// A build failed: the error text is the message sent to the frontend.
pub type CommandResult<T> = Result<T, String>;

/// Assembles the application: managed state, setup hook and the command table.
///
/// Generic over the runtime so the IPC integration tests can drive the *same*
/// registration list through `tauri::test::MockRuntime` instead of keeping a
/// second copy of it in sync.
pub fn build_app_generic<R: tauri::Runtime>() -> tauri::Builder<R> {
    build_with_components(rhfiles_plugin_updates::host::new(true))
}

fn build_with_components<R: tauri::Runtime>(components: rhfiles_plugin_updates::host::Handle) -> tauri::Builder<R> {
    let modules = std::sync::Arc::new(feature_modules::registry::<R>());
    #[cfg(target_os = "android")]
    let platform_plugins = kotlin_modules::plugins;
    #[cfg(not(target_os = "android"))]
    let platform_plugins = Vec::new;
    tauri::Builder::<R>::new()
        .plugin(rhfiles_plugin_updates::host::plugin(components, None, "android"))
        .manage(rhfiles_modules::tauri_host::inspector(modules.clone(), platform_plugins))
        .manage(modules.describe())
        .manage(AppState {
            index: std::sync::Arc::new(index::IndexState::default()),
            server: std::sync::Arc::new(server::ServerState::default()),
        })
        .setup(move |app| {
            use tauri::Manager;
            let handle = app.handle().clone();
            let data_dir = app_data_dir(&handle);
            let _ = std::fs::create_dir_all(&data_dir);
            // Mirror diagnostics to a file before anything else logs, so an
            // acceptance run can read the session back over adb.
            let mirrored = log::init_file_log(&data_dir);

            let index = std::sync::Arc::clone(&app.state::<AppState>().index);
            match index::IndexStore::open(data_dir.join("index.bin")) {
                Some(store) => {
                    let entries = store.entries.len();
                    index::load_into(&index, store);
                    log::info("index", format!("restored {entries} names from disk"));
                }
                None => log::info("index", "no usable index on disk yet"),
            }
            log::info(
                "app",
                format!(
                    "RHFiles {} starting on {} (log file: {})",
                    env!("CARGO_PKG_VERSION"),
                    std::env::consts::OS,
                    mirrored
                        .as_deref()
                        .map(|path| path.display().to_string())
                        .unwrap_or_else(|| "unavailable".into())
                ),
            );
            Ok(())
        })
        .invoke_handler(move |message| modules.dispatch_by(message, |m| m.message.command()))
}

/// Context built from `tauri.conf.json`, with the frontend assets embedded.
pub fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let components = rhfiles_plugin_updates::host::new(true);
    let mut context = app_context();
    rhfiles_plugin_updates::host::install_assets(&mut context, components.clone());
    build_with_components::<tauri::Wry>(components)
        .run(context)
        .expect("error while running RHFiles for Android");
}
