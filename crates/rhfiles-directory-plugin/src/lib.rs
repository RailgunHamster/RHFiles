//! Independently deployable directory encoder. Its C ABI is also implemented
//! by the offline seed in the shell, so both use the same wire format.
use rhfiles_module_abi::ServiceV1;

/// # Safety
/// The host supplies a writable, aligned output table of the reported capacity.
#[no_mangle]
pub unsafe extern "C" fn rhfiles_plugin_factory_v1(out: *mut ServiceV1, capacity: usize) -> i32 {
    rhfiles_directory_encoder::factory(out, capacity)
}
