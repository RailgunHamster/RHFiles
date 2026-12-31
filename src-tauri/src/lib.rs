mod business;
mod feature_modules;
mod archive;
mod automation_receipts;
mod clipboard;
mod cloud;
mod db;
mod config_sync;
#[cfg_attr(target_os = "macos", path = "macos/integration.rs")]
mod file_dialog_integration;
mod file_ops;
mod folder_merge;
mod media;
mod media_waterfall;
mod documents;
mod network;
mod network_locations;
mod native_drag;
mod nearby;
mod lan_service;
mod server_component;
mod device_groups;
mod device_fs;
mod device_transfer;
mod webdav_compat;
mod browser_loopback;
mod lan_startup;
#[cfg(windows)]
pub mod network_io;
#[cfg(windows)]
pub mod windows_device_access;
mod profile;
mod recycle;
mod rhvideo;
mod file_viewer;
mod pdf_viewer;
mod save_dialog;
mod rhvideo_rotation;
#[cfg(windows)]
mod rhvideo_clock;
#[cfg(windows)]
mod rhvideo_player;
#[cfg(windows)]
mod rhvideo_window_lifecycle;
#[cfg(windows)]
mod rhvideo_frame;
#[cfg(all(windows,any(debug_assertions,feature="rhvideo-host-trace")))]
mod rhvideo_diagnostics;
#[cfg(all(windows,any(debug_assertions,feature="rhvideo-host-trace")))]
mod rhvideo_trace;
mod search;
mod shell;
pub mod shell_defaults;
mod system;
mod themes;
mod tray;
mod types;
#[cfg_attr(target_os = "macos", path = "macos/updates.rs")]
mod updates;
#[cfg(any(windows, target_os = "macos"))]
#[cfg_attr(target_os = "macos", path = "macos/update_splash.rs")]
mod update_splash;
#[cfg(windows)]
mod update_package;
#[cfg(target_os = "macos")]
mod macos;
mod vcs;
mod window;
#[cfg(test)]
mod test_support;

use std::sync::Mutex;
use tauri::{Emitter, Manager};
use types::{CancelFlag, CancelState};

unsafe extern "C" fn desktop_runtime_invoke(
    _: *const std::ffi::c_void,
    request: *const rhfiles_module_abi::RequestV1,
) -> i32 {
    unsafe {
        rhfiles_module_abi::serve_json(request, |op, _| {
            if op == rhfiles_module_abi::MANIFEST_OP {
                Ok(Some(
                    br#"{"commands":[],"requiresRestart":true}"#.to_vec(),
                ))
            } else {
                Ok(None)
            }
        })
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(
    out: *mut rhfiles_module_abi::ServiceV1,
    capacity: usize,
) -> i32 {
    unsafe { rhfiles_module_abi::export(out, capacity, b"desktop-runtime", desktop_runtime_invoke) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn rhfiles_desktop_runtime_entry_v1(
    boot: *const rhfiles_module_abi::DesktopBootV1,
) -> i32 {
    let Some(boot) = (unsafe { boot.as_ref() }) else {
        return rhfiles_module_abi::BAD_ABI;
    };
    if boot.version != rhfiles_module_abi::DESKTOP_BOOT_V1
        || (boot.size as usize) < std::mem::size_of::<rhfiles_module_abi::DesktopBootV1>()
    {
        return rhfiles_module_abi::BAD_ABI;
    }
    if boot.mode == rhfiles_module_abi::DESKTOP_MODE_UNINSTALL {
        shell_defaults::uninstall();
        return 0;
    }
    let selected_revision = unsafe { boot.selected_revision.view() }
        .and_then(|b| std::str::from_utf8(b).ok())
        .filter(|s| !s.is_empty())
        .unwrap_or("bundled")
        .to_owned();
    let diagnostic = unsafe { boot.diagnostic.view() }
        .and_then(|b| std::str::from_utf8(b).ok())
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    rhfiles_plugin_updates::host::set_launcher_boot(
        rhfiles_plugin_updates::host::LauncherBoot {
            runtime_library: None,
            sequence: boot.selected_sequence,
            revision: selected_revision,
            rolled_back: boot.rolled_back != 0,
            diagnostic,
            guarded: boot.launcher_guarded != 0,
        },
    );
    if shell_defaults::run_if_requested() {
        return 0;
    }
    #[cfg(windows)]
    if network_io::run_if_requested() {
        return 0;
    }
    run();
    0
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    let profile = match profile::initialize() {
        Ok(profile) => profile,
        Err(error) => {
            #[cfg(windows)]
            unsafe { windows::Win32::UI::WindowsAndMessaging::MessageBoxW(None,
                &windows::core::HSTRING::from(error), windows::core::w!("RHFiles"),
                windows::Win32::UI::WindowsAndMessaging::MB_ICONERROR); }
            return;
        }
    };
    context.config_mut().identifier = profile.instance_id.clone();
    let background_start = lan_startup::requested_profile().is_some();
    for window in &mut context.config_mut().app.windows {
        window.data_directory = Some(profile.webview_directory.clone());
        if background_start { window.visible = false; window.focus = false; }
    }
    if let Some(args) = window::requested_browser_args() {
        // WebView2 shares one user-data folder across the process and refuses
        // environments whose options differ, so every window gets the same value.
        // Without RHFILES_CDP_PORT nothing here changes.
        for config in context.config_mut().app.windows.iter_mut() {
            config.additional_browser_args = Some(args.clone());
        }
        eprintln!("RHFiles: WebView2 DevTools port enabled (RHFILES_CDP_PORT)");
    }
    let modules = std::sync::Arc::new(feature_modules::registry());
    feature_modules::apply_saved_plugin_states(&modules, &profile.data_directory);
    let modules_for_catalog = modules.clone();
    let modules_for_toggle = modules.clone();
    let plugin_state_dir = profile.data_directory.clone();
    let components = rhfiles_plugin_updates::host::new(false);
    rhfiles_plugin_updates::host::install_assets(&mut context, components.clone());
    tauri::Builder::default()
        .manage(rhfiles_ui_host::Workspace::default())
        .plugin(rhfiles_plugin_updates::host::plugin(components, Some(profile.data_directory.clone()), std::env::consts::OS))
        .manage(rhfiles_modules::tauri_host::inspector(modules.clone(), Vec::new))
        .manage(feature_modules::CatalogProvider(Box::new(move || modules_for_catalog.describe())))
        .manage(CancelFlag(Mutex::new(CancelState::default())))
        .manage(tray::TrayMenuState::default())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if lan_startup::parse_profile(&args).is_some() {
                std::thread::spawn(lan_service::restore_if_enabled);
                return;
            }
            let _ = tray::show_main_window(app);
            if let Some(request) = shell_defaults::request(&args) {
                if shell_defaults::new_window() {
                    let handle=app.clone();let path=request["path"].as_str().map(str::to_owned);
                    tauri::async_runtime::spawn(async move {let _=window::open_new_window(handle,path,None).await;});
                } else {let _=app.emit_to("main","shell-open-request",request);}
                return;
            }
            if args.len() > 1 {
                let mut path = args[1].clone();
                if let Some(stripped) = path.strip_prefix("rhfiles://") {
                    path = if cfg!(windows) { stripped.replace('/', "\\") } else { format!("/{}", stripped.trim_start_matches('/')) };
                }
                let _ = app.emit("navigate-to-path", path);
            }
        }))
        .setup(move |app| {
            let toggle_handle = app.handle().clone();
            app.manage(rhfiles_modules::tauri_host::PluginController(Box::new(
                move |id, enabled| {
                    let info = feature_modules::set_plugin_enabled_persisted(
                        &modules_for_toggle,
                        &plugin_state_dir,
                        id,
                        enabled,
                    )?;
                    let _ = toggle_handle.emit("plugin-state-changed", &info);
                    Ok(info)
                },
            )));
            #[cfg(target_os = "macos")]
            app.handle().plugin(tauri_plugin_updater::Builder::new().build())?;
            #[cfg(all(windows,any(debug_assertions,feature="rhvideo-host-trace")))]
            rhvideo_diagnostics::install(app.handle().clone());
            std::thread::spawn(lan_service::restore_if_enabled);
            std::thread::spawn(documents::cleanup_stale_workspaces);
            file_dialog_integration::initialize(app.handle().clone())?;
            tray::install(app)?;

            // Restore physical-pixel geometry before the frontend becomes busy.
            // This also repairs coordinates left on a disconnected display.
            if let Some(main_window) = app.get_webview_window("main") {
                let _ = window::restore_saved_window_geometry(&main_window);
            }

            {
                let app_handle = app.handle().clone();
                let restore_result: Result<Vec<_>, String> = (|| {
                    let conn = db::get_db()?;
                    let mut stmt = conn.prepare("SELECT window_id, pos_x, pos_y, width, height, maximized, sort_order FROM window_states WHERE window_id != 'main' ORDER BY sort_order").map_err(|e| e.to_string())?;
                    let rows = stmt.query_map([], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i32>(1)?,
                            row.get::<_, i32>(2)?,
                            row.get::<_, i32>(3)?,
                            row.get::<_, i32>(4)?,
                            row.get::<_, i32>(5)? != 0,
                            row.get::<_, Option<i32>>(6)?.unwrap_or(0),
                        ))
                    }).map_err(|e| e.to_string())?;
                    Ok(rows.filter_map(|r| r.ok()).collect::<Vec<_>>())
                })();
                if let Ok(rows) = restore_result {
                    let rows = if lan_startup::requested_profile().is_some() { vec![] } else { rows };
                    if !rows.is_empty() {
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(500));
                            for (window_id, pos_x, pos_y, width, height, maximized, _sort_order) in rows {
                                use tauri::WebviewWindowBuilder;
                                let builder = window::workspace_builder(WebviewWindowBuilder::new(
                                    &app_handle,
                                    &window_id,
                                    tauri::WebviewUrl::App("index.html".into()),
                                )
                                .title("RHFiles")
                                .inner_size(1200.0, 800.0)
                                .min_inner_size(700.0, 450.0));
                                if let Ok(restored_window) = builder.build() {
                                    let _ = window::apply_saved_window_geometry(
                                        &restored_window,
                                        pos_x,
                                        pos_y,
                                        width,
                                        height,
                                        maximized,
                                    );
                                }
                            }
                        });
                    }
                }
            }

            {
                let trigger = std::path::PathBuf::from("D:\\git\\RHFiles\\rhfiles-run-tests.trigger");
                if trigger.exists() {
                    let _ = std::fs::remove_file(&trigger);
                    let app_handle = app.handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(12));
                        let _ = app_handle.emit("run-tests", ());
                    });
                }
            }

            Ok(())
        })
        .invoke_handler(move |message| modules.dispatch_by(message, |m| m.message.command()))
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(event, tauri::WindowEvent::Focused(true))
                && let Some(main_window) = window.app_handle().get_webview_window("main")
            {
                let _ = crate::window::ensure_window_visible(&main_window);
            }
            if window.label() == "integration-picker" || window.label().starts_with("pdf-") {
                return;
            }
            let tauri::WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            let app = window.app_handle();
            save_dialog::owner_closing(window.label());
            let user_window_count = app
                .webview_windows()
                .keys()
                .filter(|label| label.as_str() != "integration-picker" && label.as_str() != "window-save-dialog" && !label.starts_with("pdf-"))
                .count();
            if user_window_count <= 1
                && let Some(picker) = app.get_webview_window("integration-picker")
            {
                let _ = picker.destroy();
            }
            if user_window_count <= 1 && window.label() == "main" {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Reopen { .. } => { let _ = tray::show_main_window(app); }
                tauri::RunEvent::Exit => updates::release_restart_lock(&app.state::<CancelFlag>()),
                _ => {}
            }
            let _ = (app, event);
        });
}
