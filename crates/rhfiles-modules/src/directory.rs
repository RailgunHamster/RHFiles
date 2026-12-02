//! Immutable rows plus one UTF-8 pool. No OS path or browser handle is exposed
//! in the wire response. The webview consumes a single little-endian buffer.
use super::{rhfiles_module_call_v1, Bytes, RequestV1, ServiceV1, BAD_ABI, V1};
use std::{ffi::c_void, mem::size_of};

#[repr(C)]
#[derive(Default, Clone, Copy)]
pub struct Row {
    pub flags: u32,
    pub mode: u32,
    pub size: u64,
    pub modified_ms: i64,
    pub created_ms: i64,
    pub folder_size: u64,
    pub lengths: [u32; 6],
}
const _: () = assert!(size_of::<Row>() == 64);

#[repr(C)]
#[derive(Clone, Copy)]
pub struct View {
    pub rows: *const Row,
    pub count: usize,
    pub text: Bytes,
    pub metadata: Bytes,
}

#[derive(Default)]
pub struct Batch {
    rows: Vec<Row>,
    text: Vec<u8>,
}

impl Batch {
    pub fn push(&mut self, mut row: Row, columns: [&str; 6]) -> Result<(), String> {
        for (length, value) in row.lengths.iter_mut().zip(columns) {
            *length = value
                .len()
                .try_into()
                .map_err(|_| "Directory string exceeds 4 GiB")?;
            self.text.extend_from_slice(value.as_bytes());
        }
        self.rows.push(row);
        Ok(())
    }

    pub fn finish(self, metadata: &[u8]) -> Result<Vec<u8>, String> {
        let view = View {
            rows: self.rows.as_ptr(),
            count: self.rows.len(),
            text: self.text.as_slice().into(),
            metadata: metadata.into(),
        };
        let mut output = Vec::new();
        let capacity = std::mem::size_of_val(self.rows.as_slice())
            .checked_add(self.text.len())
            .and_then(|n| n.checked_add(metadata.len()))
            .and_then(|n| n.checked_add(24))
            .ok_or("Directory batch exceeds addressable memory")?;
        output
            .try_reserve_exact(capacity)
            .map_err(|e| e.to_string())?;
        let request = RequestV1 {
            size: size_of::<RequestV1>() as u32,
            version: V1,
            operation: b"directory.encode".as_slice().into(),
            input: Bytes {
                data: std::ptr::from_ref(&view).cast(),
                len: size_of::<View>(),
            },
            context: std::ptr::from_mut(&mut output).cast(),
            write: Some(append),
        };
        if let Some(factory) = crate::native::mounted("directory") {
            let replacement =
                crate::native::table(factory).ok_or("Incompatible directory provider")?;
            match unsafe { rhfiles_module_call_v1(&replacement, &request) } {
                2 => return Ok(output),
                0 if output.is_empty() => {}
                _ => return Err("Directory provider could not encode the batch".into()),
            }
        }
        let service = service();
        if unsafe { rhfiles_module_call_v1(&service, &request) } != 2 {
            return Err("Unable to encode directory batch".into());
        }
        Ok(output)
    }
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
#[no_mangle]
pub unsafe extern "C" fn rhfiles_directory_service_v1(out: *mut ServiceV1, capacity: usize) -> i32 {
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
