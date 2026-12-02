use rhfiles_modules::seed::Seed;
static PROVIDER: Seed = Seed::new("desktop-cloud", "rhfiles_desktop_cloud");
rhfiles_modules::json_ipc_commands!(PROVIDER;
    get_cloud_status,
    get_cloud_providers,
    cloud_pin_file,
    cloud_unpin_file,
    cloud_clear_pin,
    get_cloud_file_size
);
