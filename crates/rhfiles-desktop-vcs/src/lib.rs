mod vcs;
use vcs::*;
#[cfg(windows)]
mod tortoise;
use rhfiles_module_abi::{self as abi, RequestV1, ServiceV1};
use std::ffi::c_void;
#[cfg(windows)]
use tortoise::{tortoise_actions, tortoise_open, Client};

fn dispatch(op: &str, input: &[u8]) -> Result<Option<Vec<u8>>, String> {
    abi::json_commands!(op, input;
        git_status(path:String),
        git_branches(path:String),
        git_checkout(path:String, branch:String),
        git_create_branch(path:String, name:String),
        git_init(path:String),
        git_clone(url:String, dest:String),
        git_pull(path:String),
        git_push(path:String),
        git_commit(path:String, message:String, targets:Option<Vec<String>>),
        git_revert(path:String, targets:Vec<String>),
        git_log(path:String, limit:u32),
        vcs_workspace_info(path:String),
        open_in_verso(path:String, page:Option<String>),
        svn_status(path:String),
        svn_info(path:String),
        svn_update(path:String),
        svn_commit(path:String, message:String),
        svn_revert(path:String, targets:Vec<String>),
        svn_add(path:String, targets:Vec<String>),
        svn_log(path:String, limit:u32),
        svn_checkout(url:String, dest:String),
        svn_cleanup(path:String),
        svn_resolve(path:String, targets:Vec<String>),
        #[cfg(windows)] tortoise_actions(paths:Vec<String>),
        #[cfg(windows)] tortoise_open(client:Client, action:String, paths:Vec<String>),
    )
}

unsafe extern "C" fn invoke(_: *const c_void, request: *const RequestV1) -> i32 {
    abi::serve_json(request, dispatch)
}

#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, size: usize) -> i32 {
    abi::export(out, size, b"desktop-vcs", invoke)
}
