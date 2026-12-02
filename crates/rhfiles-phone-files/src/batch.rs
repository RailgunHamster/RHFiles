use crate::files;
use rhfiles_module_abi::{
    directory::{Batch, Row},
    EncodeDirectory, RequestV1,
};
pub(super) fn listing(
    path: String,
    encode: EncodeDirectory,
    request: &RequestV1,
) -> Result<i32, String> {
    let mut listing = files::list_dir(path)?;
    let mut batch = Batch::default();
    for file in std::mem::take(&mut listing.entries) {
        let flags =
            u32::from(file.is_dir) | u32::from(file.hidden) << 1 | u32::from(file.is_symlink) << 4;
        let row = Row {
            flags,
            mode: file.mode.unwrap_or(u32::MAX),
            size: file.size,
            modified_ms: file
                .modified_ms
                .and_then(|ms| ms.try_into().ok())
                .unwrap_or(i64::MIN),
            created_ms: i64::MIN,
            folder_size: u64::MAX,
            ..Row::default()
        };
        batch.push(row, [&file.name, &file.path, file.kind, "", "", ""])?;
    }
    let metadata = serde_json::to_vec(&listing).map_err(|err| err.to_string())?;
    Ok(batch.with_view(&metadata, |view| unsafe { encode(view, request) }))
}
