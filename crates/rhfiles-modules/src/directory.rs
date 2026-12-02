//! Immutable rows plus one UTF-8 pool. No OS path or browser handle is exposed
//! in the wire response. The webview consumes a single little-endian buffer.
use super::{rhfiles_module_call_v1, Bytes, RequestV1, ServiceV1, V1};
use std::{ffi::c_void, mem::size_of};

pub use rhfiles_module_abi::directory::{Row, View};

#[derive(Default)]
pub struct Batch(rhfiles_module_abi::directory::Batch);
impl Batch {
    pub fn push(&mut self, row: Row, columns: [&str; 6]) -> Result<(), String> {
        self.0.push(row, columns)
    }
    pub fn finish(self, metadata: &[u8]) -> Result<Vec<u8>, String> {
        self.0.with_view(metadata, |view| {
            let mut output = Vec::<u8>::new();
            let capacity = view
                .count
                .checked_mul(size_of::<Row>())
                .and_then(|n| n.checked_add(view.text.len))
                .and_then(|n| n.checked_add(metadata.len()))
                .and_then(|n| n.checked_add(24))
                .ok_or("Directory batch exceeds addressable memory")?;
            output
                .try_reserve_exact(capacity)
                .map_err(|e| e.to_string())?;
            let sink = RequestV1 {
                size: size_of::<RequestV1>() as u32,
                version: V1,
                operation: b"list_dir_batch".as_slice().into(),
                input: (&[][..]).into(),
                context: std::ptr::from_mut(&mut output).cast(),
                write: Some(append),
            };
            match unsafe { encode_into(view, &sink) } {
                2 => Ok(output),
                _ => Err("Unable to encode directory batch".into()),
            }
        })
    }
}
/// # Safety
/// The view, output context and callback are valid until the call returns.
pub unsafe extern "C" fn encode_into(view: *const View, sink: *const RequestV1) -> i32 {
    let (Some(view), Some(sink)) = (view.as_ref(), sink.as_ref()) else {
        return crate::BAD_ABI;
    };
    let request = RequestV1 {
        operation: b"directory.encode".as_slice().into(),
        input: Bytes {
            data: std::ptr::from_ref(view).cast(),
            len: size_of::<View>(),
        },
        ..*sink
    };
    if let Some(factory) = crate::native::mounted("directory") {
        let Some(service) = crate::native::table(factory) else {
            return crate::BAD_ABI;
        };
        let mut output = Forward { sink, wrote: false };
        let alternative = RequestV1 {
            context: std::ptr::from_mut(&mut output).cast(),
            write: Some(forward),
            ..request
        };
        match rhfiles_module_call_v1(&service, &alternative) {
            0 if !output.wrote => {}
            0 => return crate::BAD_ABI,
            status => return status,
        }
    }
    let Some(service) = crate::native::mounted("directory.encode").and_then(crate::native::table)
    else {
        return crate::BAD_ABI;
    };
    rhfiles_module_call_v1(&service, &request)
}

struct Forward<'a> {
    sink: &'a RequestV1,
    wrote: bool,
}
unsafe extern "C" fn forward(context: *mut c_void, bytes: Bytes) -> i32 {
    let output = &mut *context.cast::<Forward>();
    output.wrote |= bytes.len > 0;
    output
        .sink
        .write
        .map_or(0, |write| write(output.sink.context, bytes))
}

unsafe extern "C" fn append(ctx: *mut c_void, bytes: Bytes) -> i32 {
    let output = &mut *ctx.cast::<Vec<u8>>();
    if bytes.len > 0 {
        if bytes.data.is_null()
            || bytes.len > isize::MAX as usize
            || output.try_reserve(bytes.len).is_err()
        {
            return 0;
        }
        output.extend_from_slice(std::slice::from_raw_parts(bytes.data, bytes.len));
    }
    1
}

/// # Safety
/// The caller supplies an aligned and writable output table.
#[no_mangle]
pub unsafe extern "C" fn rhfiles_directory_service_v1(out: *mut ServiceV1, capacity: usize) -> i32 {
    rhfiles_directory_encoder::factory(out, capacity)
}
