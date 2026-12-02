//! Tauri adapters for the version-control plugin. Each call retains the
//! selected provider on a blocking worker while Git, SVN or Tortoise runs.
static VCS: rhfiles_modules::seed::Seed =
    rhfiles_modules::seed::Seed::new("desktop-vcs", "rhfiles_desktop_vcs");

rhfiles_modules::json_ipc_commands!(VCS;
    git_status,
    git_branches,
    git_checkout,
    git_create_branch,
    git_init,
    git_clone,
    git_pull,
    git_push,
    git_commit,
    git_revert,
    git_log,
    vcs_workspace_info,
    open_in_verso,
    svn_status,
    svn_info,
    svn_update,
    svn_commit,
    svn_revert,
    svn_add,
    svn_log,
    svn_checkout,
    svn_cleanup,
    svn_resolve
);

#[cfg(windows)]
rhfiles_modules::json_ipc_commands!(VCS;tortoise_actions, tortoise_open);
