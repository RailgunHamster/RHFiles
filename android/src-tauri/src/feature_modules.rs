use rhfiles_modules::Registry;
use std::collections::BTreeMap;

pub type Catalog = BTreeMap<String, Vec<String>>;

pub struct CatalogProvider(pub Box<dyn Fn() -> Catalog + Send + Sync>);

#[tauri::command]
pub fn module_catalog(catalog: tauri::State<'_, CatalogProvider>) -> Catalog {
    (catalog.0)()
}

pub fn registry<R: tauri::Runtime>() -> Registry<tauri::ipc::Invoke<R>> {
    let mut modules = rhfiles_modules::tauri_host::registry::<R>();
    rhfiles_modules::tauri_modules! { modules;
        "workspace" requires ["application"] => [
            rhfiles_ui_host::workspace_frame,
            rhfiles_ui_host::workspace_hide,
        ],
        "application" => [
            crate::app::app_info,
            crate::feature_modules::module_catalog,
            rhfiles_modules::tauri_host::plugin_catalog,
            rhfiles_plugin_updates::host::component_status,
            rhfiles_plugin_updates::host::component_update,
            rhfiles_plugin_updates::host::component_boot_ok,
        ],
        "device-groups" => [
            crate::commands::device_group_qr,
        ],
        "diagnostics" => [
            crate::log::get_logs,
            crate::log::clear_logs,
            crate::log::debug_note,
        ],
        "documents" => [
            crate::commands::read_text_preview,
        ],
        "files" => [
            crate::commands::list_dir,
            crate::commands::list_dir_batch,
            crate::commands::create_directory,
            crate::commands::create_file,
            crate::commands::rename_entry,
            crate::commands::delete_entries,
            crate::commands::copy_entries,
            crate::commands::move_entries,
            crate::commands::entry_exists,
            crate::commands::file_hash,
        ],
        "index" => [
            crate::index::browse_library_folders,
            crate::index::index_status,
            crate::index::index_start,
            crate::index::index_stop,
            crate::index::index_clear,
            crate::index::search_files,
            crate::index::browse_library,
        ],
        "media" => [
            crate::commands::read_thumbnail,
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
        "storage" => [
            crate::device::get_storage_roots,
            crate::device::get_permission_status,
            crate::commands::scan_storage_sizes,
        ],
    }
    modules
}
