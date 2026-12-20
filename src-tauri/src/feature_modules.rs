use rhfiles_modules::Registry;
use std::collections::BTreeMap;

pub type Catalog = BTreeMap<String, Vec<String>>;

pub struct CatalogProvider(pub Box<dyn Fn() -> Catalog + Send + Sync>);

#[tauri::command]
pub fn module_catalog(catalog: tauri::State<'_, CatalogProvider>) -> Catalog {
    (catalog.0)()
}

#[tauri::command]
pub fn component_restart(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        crate::updates::release_restart_lock(&app.state::<crate::types::CancelFlag>());
    }
    app.request_restart();
    Ok(())
}

pub fn registry() -> Registry<tauri::ipc::Invoke<tauri::Wry>> {
    let mut modules = rhfiles_modules::tauri_host::registry::<tauri::Wry>();
    rhfiles_modules::tauri_modules! { modules;
        "application" => [
            crate::profile::get_instance_profile,
            crate::feature_modules::module_catalog,
            crate::feature_modules::component_restart,
            rhfiles_modules::tauri_host::plugin_catalog,
            rhfiles_plugin_updates::host::component_status,
            rhfiles_plugin_updates::host::component_update,
            rhfiles_plugin_updates::host::component_boot_ok,
        ],
        "archive" => [
            crate::archive::list_archive,
            crate::archive::extract_archive,
            crate::archive::create_archive,
            crate::archive::extract_7z,
            crate::archive::create_7z,
            crate::archive::is_7z_available,
            crate::archive::archive_encryption_probe,
            crate::archive::verify_archive_password,
            crate::archive::inspect_archive_extraction,
        ],
        "automation" => [
            crate::automation_receipts::automation_receipt,
            crate::automation_receipts::automation_receipt_transport,
        ],
        "clipboard" => [
            crate::clipboard::get_windows_file_clipboard_info,
            crate::clipboard::read_native_file_clipboard,
            crate::clipboard::set_windows_file_clipboard,
            crate::clipboard::clear_windows_file_clipboard,
            crate::clipboard::paste_windows_file_clipboard,
        ],
        "cloud" => [
            crate::cloud::get_cloud_status,
            crate::cloud::get_cloud_providers,
            crate::cloud::cloud_pin_file,
            crate::cloud::cloud_unpin_file,
            crate::cloud::cloud_clear_pin,
            crate::cloud::get_cloud_file_size,
        ],
        "config-sync" => [
            crate::config_sync::config_sync_status,
            crate::config_sync::config_sync_save,
            crate::config_sync::config_sync_disable,
            crate::config_sync::config_sync_preview,
            crate::config_sync::config_sync_commit,
        ],
        "desktop-drag" => [
            crate::native_drag::native_drag_start,
            crate::native_drag::native_drag_cache,
            crate::native_drag::native_drag_cache_list,
            #[cfg(all(windows,debug_assertions))]
            crate::native_drag::qa::native_drag_test_target,
            #[cfg(all(windows,debug_assertions))]
            crate::native_drag::qa::native_drag_test_drops,
        ],
        "desktop-shell" => [
            crate::shell_defaults::shell_defaults_state,
            crate::shell_defaults::shell_defaults_save,
            crate::shell_defaults::shell_defaults_request,
            #[cfg(target_os = "macos")]
            crate::macos::connect_macos_share,
            #[cfg(target_os = "macos")]
            crate::macos::read_macos_file_clipboard,
        ],
        "device-files" requires ["device-groups"] => [
            crate::device_fs::device_fs,
            crate::device_transfer::device_transfer,
        ],
        "device-groups" => [
            crate::device_groups::device_groups,
        ],
        "documents" => [
            crate::documents::document_converters,
            crate::documents::convert_markdown_pdf,
        ],
        "file-dialogs" => [
            crate::save_dialog::save_dialog_request,
            crate::file_dialog_integration::configure_file_dialog_integration,
            crate::file_dialog_integration::get_file_dialog_integration_status,
            crate::file_dialog_integration::get_file_dialog_picker_state,
            crate::file_dialog_integration::navigate_file_dialog_location,
            crate::file_dialog_integration::open_explorer_location_in_rhfiles,
            crate::file_dialog_integration::hide_file_dialog_picker,
            crate::file_dialog_integration::set_file_dialog_picker_compact,
            crate::file_dialog_integration::disable_file_dialog_integration,
            crate::file_dialog_integration::begin_file_choice_in_rhfiles,
            crate::file_dialog_integration::get_file_choice_session,
            crate::file_dialog_integration::choose_files_in_file_dialog,
            crate::file_dialog_integration::cancel_file_choice,
        ],
        "file-server" => [
            crate::lan_service::lan_service_state,
            crate::lan_service::lan_service_webdav_compatibility,
            crate::lan_service::lan_service_webdav,
            crate::lan_service::lan_service_start,
            crate::lan_service::lan_service_stop,
            crate::lan_service::lan_service_startup,
            crate::lan_service::lan_service_recycle_bin_access,
            crate::lan_service::lan_service_drives,
        ],
        "file-viewer" => [
            crate::file_viewer::file_viewer_request,
        ],
        "files" => [
            crate::file_ops::list_dir,
            crate::file_ops::list_dir_batch,
            crate::file_ops::get_drives,
            crate::file_ops::parent_path,
            crate::file_ops::delete_file,
            crate::file_ops::delete_files,
            crate::file_ops::delete_files_permanently,
            crate::file_ops::restore_recycled_files,
            crate::file_ops::rename_file,
            crate::file_ops::inspect_rename_target,
            crate::file_ops::new_folder,
            crate::file_ops::copy_path,
            crate::file_ops::move_path_cmd,
            crate::file_ops::copy_path_exact,
            crate::file_ops::move_path_exact,
            crate::file_ops::move_paths_exact,
            crate::file_ops::path_exists,
            crate::folder_merge::plan_folder_merge,
            crate::folder_merge::remove_empty_merge_folders,
            crate::folder_merge::ensure_merge_folder,
            crate::file_ops::copy_with_progress,
            crate::file_ops::move_with_progress,
            crate::file_ops::cancel_operation,
            crate::file_ops::recover_interrupted_operations,
            crate::file_ops::get_env,
            crate::file_ops::get_known_folders,
            crate::file_ops::get_dir_tree,
            crate::file_ops::batch_rename,
            crate::file_ops::get_file_info,
            crate::file_ops::folder_size,
            crate::file_ops::create_shortcut,
        ],
        "media" => [
            crate::media::detect_ffmpeg,
            crate::media::convert_media,
            crate::media_waterfall::scan_media_tree,
            crate::media_waterfall::cancel_media_tree_scan,
            crate::media_waterfall::get_media_waterfall_thumb,
        ],
        "nearby" => [
            crate::nearby::nearby_start,
            crate::nearby::nearby_stop,
            crate::nearby::nearby_status,
            crate::nearby::nearby_probe,
            crate::nearby::nearby_send,
            crate::nearby::nearby_accept,
            crate::nearby::nearby_cancel,
        ],
        "network" => [
            crate::network_locations::network_location,
            crate::network::ftp_list,
            crate::network::ftp_download,
            crate::network::ftp_upload,
            crate::network::ftp_delete,
            crate::network::ftp_mkdir,
            crate::network::ftp_rename,
            crate::network::sftp_list,
            crate::network::sftp_download,
            crate::network::sftp_upload,
            crate::network::sftp_delete,
            crate::network::sftp_mkdir,
            crate::network::sftp_rename,
            crate::network::browse_network,
            crate::network::list_shares,
        ],
        "pdf" => [
            crate::pdf_viewer::pdf_viewer_request,
        ],
        "permissions" => [
            crate::shell::get_permissions,
            crate::shell::set_permission,
            crate::shell::remove_permission,
            crate::shell::inherit_permissions,
        ],
        "preferences" => [
            crate::db::db_save_tags,
            crate::db::db_load_tags,
            crate::db::db_load_all_tags,
            crate::db::db_save_layout,
            crate::db::db_load_layout,
            crate::db::db_save_pinned,
            crate::db::db_load_pinned,
            crate::db::db_rename_pinned,
            crate::db::db_save_network_favorite,
            crate::db::db_load_network_favorites,
            crate::db::db_delete_network_favorite,
            crate::db::db_add_recent,
            crate::db::db_load_recent,
            crate::db::db_remove_recent,
            crate::db::db_clear_recent,
            crate::db::db_export_all,
            crate::db::db_import_all,
            crate::db::db_clear_all,
            crate::db::cleanup_stale_windows,
        ],
        "rhvideo" => [
            crate::rhvideo::rhvideo_open,
            crate::rhvideo::rhvideo_request,
        ],
        "search" => [
            crate::search::quick_search,
            crate::search::search_recursive,
            crate::search::is_everything_available,
            crate::search::start_everything,
            crate::search::open_everything,
            crate::search::pinyin_aliases,
        ],
        "system" => [
            crate::system::get_thumbnail,
            crate::system::open_file,
            crate::system::open_in_windows_explorer,
            crate::system::show_properties,
            crate::system::read_file_preview,
            crate::system::get_file_icon,
            crate::system::get_new_file_templates,
            crate::system::create_new_file,
            crate::system::get_file_association,
            crate::system::run_as_admin,
            crate::system::empty_recycle_bin,
            crate::system::rotate_image,
            crate::system::read_shortcut,
            crate::system::detect_ides,
            crate::system::open_in_ide,
            crate::system::install_font,
            crate::system::set_wallpaper,
            crate::system::set_file_readonly,
            crate::system::list_ads,
            crate::system::delete_ads,
            crate::system::read_ads,
            crate::system::unblock_file,
            crate::system::quicklook,
            crate::system::rtf_to_html,
            crate::system::docx_to_text,
            crate::system::format_drive,
            crate::system::install_certificate,
            crate::system::set_compat_mode,
            crate::system::get_compat_mode,
            crate::system::log_error,
            crate::system::get_error_logs,
            crate::system::list_i18n_files,
            crate::system::list_mtp_devices,
            crate::system::run_gui_tests,
            crate::system::write_test_results,
            crate::system::open_with_program,
            crate::system::open_terminal,
            crate::system::copy_file_path,
            crate::system::show_open_with_dialog,
            crate::system::compress_with,
            crate::system::share_files,
            crate::system::analyze_disk_usage,
        ],
        "themes" => [
            crate::themes::list_user_themes,
            crate::themes::open_theme_folder,
        ],
        "trash" => [
            crate::recycle::recycle_bin_list,
            crate::recycle::recycle_bin_prepare_delete,
            crate::recycle::recycle_bin_discard_plan,
            crate::recycle::recycle_bin_restore,
            crate::recycle::recycle_bin_delete,
            crate::recycle::recycle_bin_open_system,
        ],
        "tray" => [
            crate::tray::set_tray_language,
        ],
        "updates" => [
            crate::updates::check_updates,
            crate::updates::get_last_update_failure,
            crate::updates::get_release_history,
            crate::updates::download_update,
            crate::updates::apply_update,
            crate::updates::defer_update,
            #[cfg(target_os = "macos")]
            crate::updates::update_main_window_ready,
            crate::types::get_update_readiness,
        ],
        "vcs" => [
            crate::vcs::git_status,
            crate::vcs::git_branches,
            crate::vcs::git_checkout,
            crate::vcs::git_create_branch,
            crate::vcs::git_init,
            crate::vcs::git_clone,
            crate::vcs::git_pull,
            crate::vcs::git_push,
            crate::vcs::git_commit,
            crate::vcs::git_revert,
            crate::vcs::git_log,
            crate::vcs::vcs_workspace_info,
            crate::vcs::open_in_verso,
            crate::vcs::svn_status,
            crate::vcs::svn_info,
            crate::vcs::svn_update,
            crate::vcs::svn_commit,
            crate::vcs::svn_revert,
            crate::vcs::svn_add,
            crate::vcs::svn_log,
            crate::vcs::svn_checkout,
            crate::vcs::svn_cleanup,
            crate::vcs::svn_resolve,
        ],
        "tortoise" in "vcs" requires ["vcs"] => [
            #[cfg(windows)]
            crate::vcs::tortoise_actions,
            #[cfg(windows)]
            crate::vcs::tortoise_open,
        ],
        "window" => [
            crate::window::toggle_pip,
            crate::window::open_new_window,
            crate::window::get_window_label,
            crate::window::save_window_state,
            crate::window::load_window_state,
            crate::window::get_all_window_states,
            crate::window::delete_window_state,
            crate::window::save_current_window_geometry,
            crate::window::restore_window_geometry,
            crate::window::set_window_effect,
        ],
    }
    modules
}

#[cfg(test)]
mod tests {
    #[test]
    fn cordis_platform_state_agrees_with_shipping_vcs_commands() {
        use rhfiles_modules::cordis::State;
        let registry = super::registry();
        let plugins = registry.plugins("app");
        let tortoise = plugins.iter().find(|p| p.id == "tortoise").unwrap();
        assert_eq!(
            tortoise.state,
            if cfg!(windows) {
                State::Active
            } else {
                State::Unsupported
            }
        );
        assert_eq!(
            registry.describe()["vcs"]
                .iter()
                .any(|name| name == "tortoise_open"),
            cfg!(windows)
        );
        assert!(plugins
            .iter()
            .any(|p| p.id == "device-files" && p.state == State::Active));
    }
}
