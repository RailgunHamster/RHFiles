use crate::{layout, Overlay, Result};
use libloading::Library;
use rhfiles_modules::native::{identifies, Factory};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

// The v1 ABI promises process-lifetime code pointers (including background
// work). Keep each distinct verified library mapped exactly once per process.
static LIBRARIES: OnceLock<Mutex<BTreeMap<String, (Library, Factory)>>> = OnceLock::new();

pub fn architecture() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "x86" => "x86",
        "aarch64" => "arm64",
        "arm" => "arm",
        other => other,
    }
}

pub fn prepare(id: &str, overlay: &Overlay, cache: &Path) -> Result<(String, Factory)> {
    let (arch, service) = layout::native_id(id).ok_or("Invalid native plugin ID")?;
    if arch != architecture() {
        return Err(format!("Wrong plugin architecture: {arch}"));
    }
    let extension = std::env::consts::DLL_EXTENSION;
    let name = format!("native/{id}.{extension}");
    let bytes = overlay
        .get(&name)
        .and_then(Option::as_ref)
        .filter(|bytes| !bytes.is_empty() && overlay.len() == 1)
        .ok_or("Missing native plugin library for this platform")?;
    let hash = layout::hash(bytes);
    let key = format!("{service}/{hash}");
    let mut libraries = LIBRARIES
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "Native plugin registry unavailable")?;
    if let Some((_, factory)) = libraries.get(&key) {
        return Ok((service.into(), *factory));
    }
    let path = stage(&cache.join("libraries"), &hash, extension, bytes)?;
    // Only reachable after signature, architecture, package digest and service
    // ownership checks. Never search the working directory for the library.
    let library = unsafe {
        #[cfg(windows)]
        {
            // LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32.
            libloading::os::windows::Library::load_with_flags(&path, 0x100 | 0x800)
                .map(Library::from)
        }
        #[cfg(not(windows))]
        {
            Library::new(&path)
        }
    }
    .map_err(|e| format!("Loading native plugin {id}: {e}"))?;
    let factory = unsafe {
        *library
            .get::<Factory>(b"rhfiles_plugin_factory_v1\0")
            .map_err(|e| e.to_string())?
    };
    if !unsafe { identifies(factory, service) } {
        return Err(format!("Wrong native service or ABI: {id}"));
    }
    libraries.insert(key, (library, factory));
    Ok((service.into(), factory))
}

pub(crate) fn stage(directory: &Path, hash: &str, extension: &str, bytes: &[u8]) -> Result<PathBuf> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let directory = directory.canonicalize().map_err(|e| e.to_string())?;
    let path = directory.join(format!("{hash}.{extension}"));
    let matches = || -> Result<bool> {
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() && meta.len() == bytes.len() as u64 => {
                Ok(fs::read(&path).map_err(|e| e.to_string())? == bytes)
            }
            Ok(_) => Ok(false),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.to_string()),
        }
    };
    if !matches()? {
        let mut temp = tempfile::NamedTempFile::new_in(&directory).map_err(|e| e.to_string())?;
        temp.write_all(bytes)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            temp.as_file()
                .set_permissions(fs::Permissions::from_mode(0o500))
                .map_err(|e| e.to_string())?;
        }
        // Replace an incomplete extraction from an older run. Another process
        // may already have published and mapped the same verified content.
        if let Err(error) = temp.persist(&path) {
            if !matches()? {
                return Err(error.to_string());
            }
        }
    }
    Ok(path)
}
