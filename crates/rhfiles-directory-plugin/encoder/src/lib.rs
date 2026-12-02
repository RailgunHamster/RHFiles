//! Stateless offline and hot-updatable implementation of directory.encode.
use rhfiles_module_abi::{
    directory::{Row, View},
    Bytes, RequestV1, ServiceV1, BAD_ABI, V1,
};
use std::{ffi::c_void, mem::size_of};
fn service() -> ServiceV1 {
    ServiceV1 {
        size: size_of::<ServiceV1>() as u32,
        version: V1,
        name: b"directory".as_slice().into(),
        context: std::ptr::null(),
        invoke: Some(encode),
    }
}

/// # Safety
/// `out` must provide at least `capacity` writable bytes, aligned for ServiceV1.
pub unsafe extern "C" fn factory(out: *mut ServiceV1, capacity: usize) -> i32 {
    if out.is_null() || capacity < size_of::<ServiceV1>() {
        return BAD_ABI;
    }
    out.write(service());
    1
}

unsafe extern "C" fn encode(_: *const c_void, request: *const RequestV1) -> i32 {
    let request = &*request;
    if std::slice::from_raw_parts(request.operation.data, request.operation.len)
        != b"directory.encode"
    {
        return 0;
    }
    if request.input.len != size_of::<View>() {
        return BAD_ABI;
    }
    let Some(write) = request.write else {
        return BAD_ABI;
    };
    let view = request.input.data.cast::<View>().read_unaligned();
    let valid = |v: Bytes| v.len <= u32::MAX as usize && (v.len == 0 || !v.data.is_null());
    if !valid(view.text)
        || !valid(view.metadata)
        || view.count > u32::MAX as usize
        || view.count > isize::MAX as usize / size_of::<Row>()
        || view.count > 0 && view.rows.is_null()
    {
        return BAD_ABI;
    }
    let mut header = [0u8; 24];
    header[..4].copy_from_slice(b"RHDB");
    for (field, value) in header[4..].chunks_exact_mut(4).zip([
        V1,
        view.count as u32,
        size_of::<Row>() as u32,
        view.metadata.len as u32,
        view.text.len as u32,
    ]) {
        field.copy_from_slice(&value.to_le_bytes());
    }
    // Windows, macOS and all supported Android ABIs are little endian.
    #[cfg(not(target_endian = "little"))]
    compile_error!("Define the directory row byte swap before adding a big-endian platform");
    for bytes in [
        header.as_slice().into(),
        view.metadata,
        Bytes {
            data: view.rows.cast(),
            len: view.count * size_of::<Row>(),
        },
        view.text,
    ] {
        if bytes.len != 0 && write(request.context, bytes) != 1 {
            return BAD_ABI;
        }
    }
    2
}
