use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io, path::Path};

pub fn hash(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

// These relative paths are served by the Tauri application origin. Isolated
// reader origins and platform binaries have separate ABIs.
pub fn owner(path: &str) -> Option<&str> {
    if path.len() > 320
        || !path.is_ascii()
        || path.split('/').any(|s| s.is_empty() || s.starts_with('.'))
        || !path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_-.".contains(&b))
    {
        return None;
    }
    if !path.contains('/') {
        return match path {
            "index.html" => Some("browser"),
            "file-viewer.html" => Some("media-viewer"),
            "pdf-viewer.html" => Some("pdf"),
            "save-dialog.html" | "integration-picker.html" => Some("file-dialogs"),
            "rhvideo.html"
            | "rhvideo-grid.html"
            | "rhvideo-shared.html"
            | "rhvideo-player.html"
            | "rhvideo-operations.json" => Some("rhvideo"),
            _ if path.ends_with(".html") || path.ends_with(".json") => {
                if path.starts_with("rhvideo") {
                    Some("rhvideo")
                } else if path.starts_with("pdf") {
                    Some("pdf")
                } else if path.starts_with("file-viewer") {
                    Some("media-viewer")
                } else if path.starts_with("save-dialog") || path.starts_with("integration-picker") {
                    Some("file-dialogs")
                } else {
                    Some("browser")
                }
            }
            _ => None,
        };
    }
    let (directory, file) = path.split_once('/')?;
    if directory == "managed" {
        return file
            .strip_suffix(".dex")
            .filter(|id| managed_id(id).is_some());
    }
    if directory == "surfaces" {
        let (scope, asset) = file.split_once('/')?;
        return match scope {
            "ebook" if !asset.starts_with("tests/") => Some("ebook-ui"),
            "rhvideo" => Some("rhvideo-ui"),
            _ => None,
        };
    }
    if directory == "tools" {
        let (id, relative) = file.split_once('/')?;
        let (_, _, shard) = tool_id(id)?;
        return (safe_tool_path(relative) && shard == tool_shard(relative)).then_some(id);
    }
    if directory == "native" {
        let (id, ext) = file.rsplit_once('.')?;
        if !matches!(ext, "dll" | "dylib" | "so") {
            return None;
        }
        native_id(id)?;
        return Some(id);
    }
    if !matches!(directory, "js" | "css" | "i18n" | "vendor") {
        return None;
    }
    if !matches!(
        path.rsplit_once('.')?.1,
        "js" | "css"
            | "json"
            | "mjs"
            | "wasm"
            | "ttf"
            | "woff"
            | "woff2"
            | "svg"
            | "png"
            | "bcmap"
            | "pfb"
            | "bin"
            | "html"
            | "gif"
            | "ico"
            | "webp"
            | "icc"
    ) {
        return None;
    }
    if file.starts_with("test-harness") {
        return None;
    }
    let feature = file.split('/').next()?;
    Some(if directory == "i18n" {
        "translations"
    } else if feature.starts_with("workspace-") {
        "workspace-bridge"
    } else if feature.starts_with("rhvideo") {
        "rhvideo"
    } else if feature.starts_with("pdf") {
        "pdf"
    } else if feature.starts_with("preview3d") || feature == "three" {
        "model-viewer"
    } else if feature.starts_with("gallery")
        || feature.starts_with("file-viewer")
        || feature.starts_with("image-strip")
        || feature.starts_with("media-model")
    {
        "media-viewer"
    } else if feature.starts_with("text-preview") || feature.starts_with("json-tree") {
        "text-preview"
    } else if feature.starts_with("save-dialog") || feature.starts_with("integration-picker") {
        "file-dialogs"
    } else if feature.starts_with("device-")
        || feature.starts_with("nearby")
        || feature.starts_with("lan-")
    {
        "devices"
    } else if feature.starts_with("config-")
        || feature.starts_with("settings")
        || feature.starts_with("plugin-settings")
    {
        "settings"
    } else if feature.starts_with("automation") {
        "automation"
    } else if feature.starts_with("update")
        || feature.starts_with("release-")
        || feature.starts_with("component-updates")
    {
        "updates"
    } else if feature.starts_with("history") {
        "history"
    } else if feature.starts_with("batch-rename") {
        "batch-rename"
    } else if feature.starts_with("task-") {
        "tasks"
    } else if feature.starts_with("network-") || feature.starts_with("remote.") {
        "network-locations"
    } else if feature.starts_with("git.") || feature.starts_with("svn.") {
        "version-control"
    } else if feature.starts_with("archive") {
        "archive"
    } else if feature.starts_with("recycle") || feature.starts_with("trash") {
        "trash"
    } else if feature.starts_with("search") || feature.starts_with("pinyin") {
        "search"
    } else {
        "browser"
    })
}

pub fn managed_id(id: &str) -> Option<&str> {
    let group = id.strip_prefix("jvm-")?;
    (group.len() <= 48
        && !group.is_empty()
        && group.bytes().all(|c| c.is_ascii_lowercase() || c == b'-'))
    .then_some(group)
}

pub fn tool_id(id: &str) -> Option<(&str, &str, u8)> {
    let mut parts = id.strip_prefix("tool-")?.split('-');
    let (arch, engine, shard) = (parts.next()?, parts.next()?, parts.next()?.as_bytes());
    (parts.next().is_none()
        && matches!(arch, "x64" | "arm64" | "x86" | "arm")
        && matches!(
            engine,
            "vlc" | "sevenzip" | "ffmpeg" | "everything" | "dust"
        )
        && shard.len() == 1
        && (b'a'..=b'p').contains(&shard[0]))
    .then(|| (arch, engine, shard[0]))
}

pub fn tool_shard(path: &str) -> u8 {
    b'a' + (Sha256::digest(path.as_bytes())[0] >> 4)
}

pub fn safe_tool_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 250
        && path.split('/').all(|part| {
            let stem = part.split('.').next().unwrap().to_ascii_uppercase();
            !part.is_empty()
                && !part.starts_with('.')
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
                && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !((stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.len() == 4
                    && stem.as_bytes()[3].is_ascii_digit())
        })
}

pub fn native_id(id: &str) -> Option<(&str, &str)> {
    let (arch, service) = id.strip_prefix("native-")?.split_once('-')?;
    if !matches!(arch, "x64" | "x86" | "arm64" | "arm")
        || service.is_empty()
        || service.len() > 48
        || !service.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
    {
        return None;
    }
    Some((arch, service))
}

pub fn canonical_bytes(path: &str, bytes: Vec<u8>) -> Vec<u8> {
    // Both upstream distributions include signed/hash-pinned byte inventories.
    if path.starts_with("tools/")
        || path.starts_with("surfaces/rhvideo/vendor/rhvideo/frontend/")
        || path == "surfaces/rhvideo/rhvideo-shared.html"
        || path.starts_with("vendor/rhvideo/frontend/")
        || path.starts_with("vendor/pdfjs/")
        || path == "rhvideo-shared.html"
    {
        return bytes;
    }
    if matches!(
        path.rsplit('.').next(),
        Some("html" | "js" | "css" | "json" | "mjs" | "svg")
    ) && bytes.windows(2).any(|w| w == b"\r\n")
    {
        let mut out = Vec::with_capacity(bytes.len());
        for (i, &b) in bytes.iter().enumerate() {
            if b != b'\r' || bytes.get(i + 1) != Some(&b'\n') {
                out.push(b);
            }
        }
        out
    } else {
        bytes
    }
}

pub fn inventory(root: &Path) -> io::Result<BTreeMap<String, String>> {
    fn walk(root: &Path, dir: &Path, output: &mut BTreeMap<String, String>) -> io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let path = entry.path();
            if entry.file_type()?.is_dir() {
                walk(root, &path, output)?;
            } else if entry.file_type()?.is_file() {
                let key = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if owner(&key).is_some() {
                    output.insert(key.clone(), hash(&canonical_bytes(&key, fs::read(path)?)));
                }
            }
        }
        Ok(())
    }
    let mut output = BTreeMap::new();
    if root.is_dir() {
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.file_type()?.is_file() && owner(&name).is_some() {
                output.insert(
                    name.clone(),
                    hash(&canonical_bytes(&name, fs::read(entry.path())?)),
                );
            }
        }
    }
    for dir in ["js", "css", "i18n", "vendor", "native", "tools", "surfaces", "managed"] {
        let path = root.join(dir);
        if path.is_dir() {
            walk(root, &path, &mut output)?;
        }
    }
    Ok(output)
}

/// Private Android origins have one canonical mapping, shared by the Gradle
/// asset sync, the bundled fingerprint and the release builder.
pub fn android_surfaces(repo: &Path) -> io::Result<BTreeMap<String, std::path::PathBuf>> {
    let mut paths = BTreeMap::new();
    fn reader(
        dir: &Path,
        key: &str,
        paths: &mut BTreeMap<String, std::path::PathBuf>,
    ) -> io::Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let relative = format!("{key}/{name}");
            if relative == "surfaces/ebook/tests" {
                continue;
            }
            if entry.file_type()?.is_dir() {
                reader(&entry.path(), &relative, paths)?;
            } else if entry.file_type()?.is_file() {
                paths.insert(relative, entry.path());
            }
        }
        Ok(())
    }
    reader(&repo.join("android/reader"), "surfaces/ebook", &mut paths)?;
    let list: BTreeMap<String, Vec<String>> =
        serde_json::from_slice(&fs::read(repo.join("android/surface-assets.json"))?)?;
    for (kind, names) in list {
        let root = match kind.as_str() {
            "desktop" => "src",
            "mobile" => "android/web",
            _ => return Err(io::Error::other("Unknown Android source tree")),
        };
        for path in names {
            paths.insert(
                format!("surfaces/rhvideo/{path}"),
                repo.join(root).join(path),
            );
        }
    }
    let base = repo.join("src/vendor/rhvideo/frontend");
    let manifest: serde_json::Value =
        serde_json::from_slice(&fs::read(base.join("manifest.json"))?)?;
    for name in manifest["files"]
        .as_object()
        .ok_or_else(|| io::Error::other("Missing frontend inventory"))?
        .keys()
        .map(String::as_str)
        .chain(["manifest.json"])
    {
        paths.insert(
            format!("surfaces/rhvideo/vendor/rhvideo/frontend/{name}"),
            base.join(name),
        );
    }
    if paths.keys().any(|key| owner(key).is_none()) {
        return Err(io::Error::other("Invalid Android surface resource"));
    }
    Ok(paths)
}
