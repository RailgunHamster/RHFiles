use rhfiles_modules::seed::Seed;
static PROVIDER: Seed = Seed::new("desktop-permissions", "rhfiles_desktop_permissions");
rhfiles_modules::json_ipc_commands!(PROVIDER;
    get_permissions,
    set_permission,
    remove_permission,
    inherit_permissions
);
