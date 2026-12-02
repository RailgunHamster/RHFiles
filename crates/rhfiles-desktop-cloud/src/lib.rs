#[derive(serde::Serialize)]
pub struct CloudProvider {
    pub id: String,
    pub name: String,
    pub path: String,
    pub icon_dll: String,
    pub icon_index: i32,
}

#[cfg_attr(windows, path = "windows.rs")]
#[cfg_attr(not(windows), path = "macos.rs")]
mod platform;
use platform::*;
rhfiles_module_abi::json_plugin!("desktop-cloud";
    get_cloud_status(path:String),get_cloud_providers(),cloud_pin_file(path:String),cloud_unpin_file(path:String),cloud_clear_pin(path:String),get_cloud_file_size(path:String)
);
