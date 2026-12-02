//! Signed runtime trees for programs that need their DLLs, codecs and data
//! beside the executable. Shard by relative filename so a codec change does
//! not invalidate the other shards.
use crate::{layout, Package, Result, Store};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
const BLOCK: usize = 4 * 1024 * 1024;
const MAX_TREE: usize = 512 * 1024 * 1024;

fn regular_tree(
    dir: &Path,
    relative: &str,
    visit: &mut impl FnMut(&str, &Path) -> Result<()>,
) -> Result<()> {
    let root = fs::symlink_metadata(dir).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Runtime tree must be a regular directory".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if root.file_attributes() & 0x400 != 0 {
            return Err("Runtime tree cannot be a reparse point".into());
        }
    }
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| "Non-UTF8 runtime path")?;
        let path = entry.path();
        let key = if relative.is_empty() {
            name
        } else {
            format!("{relative}/{name}")
        };
        if !layout::safe_tool_path(&key) {
            return Err(format!("Invalid runtime path: {key}"));
        }
        let metadata = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err(format!("Unexpected runtime reparse point: {key}"));
            }
        }
        if metadata.is_dir() {
            regular_tree(&path, &key, visit)?;
        } else if metadata.is_file() {
            visit(&key, &path)?;
        } else {
            return Err(format!("Unexpected runtime entry: {key}"));
        }
    }
    Ok(())
}

fn validate(platform: &str, engine: &str, names: &BTreeSet<String>) -> Result<()> {
    let required: &[&str] = match (platform, engine) {
        ("windows", "vlc") => &[
            "libvlc.dll",
            "libvlccore.dll",
            "plugins/plugins.dat",
            "RHFiles-libVLC.json",
        ],
        ("windows", "sevenzip") => &["7z.exe", "7z.dll"],
        ("windows", "ffmpeg") => &["ffmpeg.exe"],
        ("windows", "everything") => &["Everything64.dll"],
        ("windows", "dust") => &["dust.exe"],
        ("macos", "sevenzip") => &["7zz"],
        _ => return Err(format!("Unsupported runtime {engine} for {platform}")),
    };
    if !required.iter().all(|name| names.contains(*name)) {
        return Err(format!("Incomplete {engine} runtime"));
    }
    Ok(())
}

/// Project an entire release runtime into the portable package input.
pub fn stage_input(
    platform: &str,
    arch: &str,
    engine: &str,
    source: &Path,
    updated: &Path,
) -> Result<()> {
    let mut names = BTreeSet::new();
    regular_tree(source, "", &mut |key, path| {
        if key.starts_with("__parts__/") || !names.insert(key.to_string()) {
            return Err(format!("Invalid runtime file: {key}"));
        }
        let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
        let length = file.metadata().map_err(|e| e.to_string())?.len();
        if length > MAX_TREE as u64 {
            return Err("Runtime file exceeds limit".into());
        }
        let parts = (length as usize).div_ceil(BLOCK).max(1);
        for part in 0..parts {
            let relative = if parts == 1 {
                key.to_owned()
            } else {
                format!("__parts__/{part:03}-{parts:03}/{key}")
            };
            let id = format!(
                "tool-{arch}-{engine}-{}",
                layout::tool_shard(&relative) as char
            );
            let name = format!("tools/{id}/{relative}");
            if layout::owner(&name) != Some(id.as_str()) {
                return Err(format!("Invalid runtime file: {name}"));
            }
            let mut data = vec![0; (length as usize - part * BLOCK).min(BLOCK)];
            file.read_exact(&mut data).map_err(|e| e.to_string())?;
            crate::write_file(&updated.join(name), &data)?;
        }
        if file.read(&mut [0]).map_err(|e| e.to_string())? != 0 {
            return Err("Runtime source grew during packaging".into());
        }
        Ok(())
    })?;
    validate(platform, engine, &names)
}

pub fn prepare(store: &Store, engine: &str, shards: &BTreeMap<String, Package>) -> Result<PathBuf> {
    let revision = layout::hash(&serde_json::to_vec(shards).map_err(|e| e.to_string())?);
    let base = store.root.join("tools");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let dest = base.join(format!("{engine}-{revision}"));
    let mut temp = if dest.exists() {
        None
    } else {
        Some(tempfile::tempdir_in(&base).map_err(|e| e.to_string())?)
    };
    // Verify the exact signed blocks when reusing an installed directory.
    let mut expected: BTreeMap<String, Vec<Option<(usize, String)>>> = BTreeMap::new();
    let mut case_names = BTreeSet::new();
    let mut size: usize = 0;
    for (id, package) in shards {
        let prefix = format!("tools/{id}/");
        for (path, data) in store.read_pack(id, package)? {
            let wire = path.strip_prefix(&prefix).ok_or("Invalid runtime prefix")?;
            let (relative, part, count) = if let Some(parts) = wire.strip_prefix("__parts__/") {
                let (numbers, key) = parts.split_once('/').ok_or("Invalid runtime block")?;
                let (index, total) = numbers
                    .split_once('-')
                    .ok_or("Invalid runtime block index")?;
                let index = index
                    .parse::<usize>()
                    .map_err(|_| "Invalid runtime block index")?;
                let total = total
                    .parse::<usize>()
                    .map_err(|_| "Invalid runtime block count")?;
                if !(2..=MAX_TREE / BLOCK).contains(&total)
                    || index >= total
                    || key.starts_with("__parts__/")
                {
                    return Err("Invalid runtime block count".into());
                }
                (key, index, total)
            } else {
                (wire, 0, 1)
            };
            let bytes = data.ok_or("Runtime shards must be complete")?;
            size = size.saturating_add(bytes.len());
            if size > MAX_TREE
                || expected.len() >= 8192
                || (!expected.contains_key(relative)
                    && !case_names.insert(relative.to_ascii_lowercase()))
            {
                return Err("Invalid runtime size or duplicate filename".into());
            }
            let blocks = expected
                .entry(relative.to_owned())
                .or_insert_with(|| vec![None; count]);
            if blocks.len() != count
                || blocks[part].is_some()
                || bytes.len() > BLOCK
                || (count > 1 && (bytes.is_empty() || (part + 1 < count && bytes.len() != BLOCK)))
            {
                return Err("Invalid runtime file blocks".into());
            }
            blocks[part] = Some((bytes.len(), layout::hash(&bytes)));
            if let Some(temp) = &temp {
                let file = temp.path().join(relative);
                fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
                let mut output = fs::OpenOptions::new()
                    .write(true)
                    .create(true)
                    .truncate(false)
                    .open(&file)
                    .map_err(|e| e.to_string())?;
                output
                    .seek(SeekFrom::Start((part * BLOCK) as u64))
                    .and_then(|_| output.write_all(&bytes))
                    .and_then(|_| output.sync_all())
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    validate(
        &store.channel.platform,
        engine,
        &expected.keys().cloned().collect(),
    )?;
    if expected
        .values()
        .any(|parts| parts.iter().any(Option::is_none))
    {
        return Err("Missing runtime file block".into());
    }
    if let Some(temp) = temp.take() {
        #[cfg(unix)]
        if store.channel.platform == "macos" && engine == "sevenzip" {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(temp.path().join("7zz"), fs::Permissions::from_mode(0o500))
                .map_err(|e| e.to_string())?;
        }
        // Concurrent app instances may have materialized the same generation.
        match fs::rename(temp.path(), &dest) {
            Ok(()) => return Ok(dest),
            Err(e) if !dest.is_dir() => return Err(e.to_string()),
            Err(_) => {}
        }
    }
    let mut seen = BTreeSet::new();
    regular_tree(&dest, "", &mut |key, path| {
        let blocks = expected
            .get(key)
            .ok_or("Unexpected file in installed runtime")?;
        let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
        for (size, digest) in blocks.iter().flatten() {
            let mut bytes = vec![0; *size];
            file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
            if layout::hash(&bytes) != *digest {
                return Err(format!("Installed runtime file changed: {key}"));
            }
        }
        if file.read(&mut [0]).map_err(|e| e.to_string())? != 0 {
            return Err("Runtime file grew".into());
        }
        seen.insert(key.to_string());
        Ok(())
    })?;
    if seen.len() != expected.len() {
        return Err("Installed runtime is incomplete".into());
    }
    Ok(dest)
}
