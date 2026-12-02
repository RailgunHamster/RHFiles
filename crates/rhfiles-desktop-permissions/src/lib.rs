#[cfg_attr(windows, path = "windows.rs")]
#[cfg_attr(not(windows), path = "macos.rs")]
mod platform;
use platform::*;
rhfiles_module_abi::json_plugin!("desktop-permissions";
    get_permissions(path:String),set_permission(path:String,account:String,permission:String),
    #[cfg(windows)] remove_permission(path:String,account:String),#[cfg(not(windows))] remove_permission(),
    #[cfg(windows)] inherit_permissions(path:String,enable:bool),#[cfg(not(windows))] inherit_permissions()
);
