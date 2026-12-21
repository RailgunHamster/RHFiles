use rhfiles_core::media_scan::{
    self, MediaTreeScanOptions, MediaTreeScanResult, generate_cached_image_thumbnail,
    probe_image_dimensions, prune_thumb_cache, write_atomic_bytes,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

static SCAN_GENERATION: AtomicU64 = AtomicU64::new(0);
static CACHE_WRITES: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaterfallThumbResult {
    pub thumb_path: String,
    pub width: u32,
    pub height: u32,
}

fn is_non_local_uri(path: &str) -> bool {
    let lower = path.trim().to_ascii_lowercase();
    ["home://", "recycle://", "ftp://", "remote://", "rhfiles-device://"]
        .iter()
        .any(|prefix| lower.starts_with(prefix))
}

fn thumb_cache_dir() -> PathBuf {
    std::env::temp_dir().join("rhfiles-waterfall-thumbs")
}

fn thumb_cache_key(path: &str, size: u64, modified_ts: i64, target_size: u32) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{path}|{size}|{modified_ts}|{target_size}").as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[tauri::command(async)]
pub fn cancel_media_tree_scan() {
    SCAN_GENERATION.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command(async)]
pub fn scan_media_tree(
    root_path: String,
    show_dotfiles: Option<bool>,
    show_hidden_attr: Option<bool>,
    show_system: Option<bool>,
    max_items: Option<usize>,
) -> Result<MediaTreeScanResult, String> {
    if is_non_local_uri(&root_path) {
        return Err("媒体瀑布流预览仅支持本地或挂载文件夹".to_string());
    }
    let root = PathBuf::from(&root_path);
    let my_gen = SCAN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let options = MediaTreeScanOptions {
        show_dotfiles: show_dotfiles.unwrap_or(true),
        show_hidden_attr: show_hidden_attr.unwrap_or(false),
        show_system: show_system.unwrap_or(false),
        max_items: max_items.unwrap_or(20_000).clamp(1, 50_000),
        probe_dimensions_limit: 5_000,
    };
    media_scan::scan_media_tree(&root, &options, || {
        SCAN_GENERATION.load(Ordering::SeqCst) != my_gen
    })
}

#[tauri::command(async)]
pub fn get_media_waterfall_thumb(
    app: tauri::AppHandle,
    path: String,
    kind: String,
    size: u64,
    modified_ts: i64,
    max_size: Option<u32>,
    configured_ffmpeg_path: Option<String>,
    need_dimensions: Option<bool>,
) -> Result<WaterfallThumbResult, String> {
    if is_non_local_uri(&path) {
        return Err("媒体瀑布流缩略图仅支持本地路径".to_string());
    }
    let target_size = max_size.unwrap_or(360).clamp(64, 1024);
    let source = PathBuf::from(&path);
    let cache_dir = thumb_cache_dir();
    let key = thumb_cache_key(&path, size, modified_ts, target_size);
    let is_video = kind == "video";
    let ext = if is_video { "png" } else { "jpg" };
    let cache_path = cache_dir.join(format!("{key}.{ext}"));

    if let Ok(meta) = std::fs::metadata(&cache_path)
        && meta.is_file()
        && meta.len() > 0
    {
        let (width, height) = if need_dimensions.unwrap_or(true) {
            probe_image_dimensions(&cache_path).unwrap_or((0, 0))
        } else {
            (0, 0)
        };
        return Ok(WaterfallThumbResult {
            thumb_path: cache_path.to_string_lossy().into_owned(),
            width,
            height,
        });
    }

    let (width, height) = if is_video {
        let bytes = crate::media::generate_video_thumbnail_bytes(
            &app,
            configured_ffmpeg_path.as_deref(),
            &source,
            target_size,
        )?;
        write_atomic_bytes(&cache_path, |temp| {
            std::fs::write(temp, &bytes).map_err(|e| e.to_string())
        })?;
        probe_image_dimensions(&cache_path).unwrap_or((0, 0))
    } else {
        generate_cached_image_thumbnail(&source, &cache_path, target_size)?
    };

    let writes = CACHE_WRITES.fetch_add(1, Ordering::Relaxed) + 1;
    if writes % 256 == 0 {
        prune_thumb_cache(&cache_dir, 2500, 1800);
    }

    Ok(WaterfallThumbResult {
        thumb_path: cache_path.to_string_lossy().into_owned(),
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_virtual_uris_and_produces_stable_cache_keys() {
        assert!(is_non_local_uri("home://"));
        assert!(is_non_local_uri("rhfiles-device://group/peer/pic.png"));
        assert!(!is_non_local_uri(r"D:\AI\outputs\001\img.png"));

        let k1 = thumb_cache_key(r"D:\a.png", 1024, 1700000000, 360);
        let k2 = thumb_cache_key(r"D:\a.png", 1024, 1700000000, 360);
        let k3 = thumb_cache_key(r"D:\a.png", 1025, 1700000000, 360);
        assert_eq!(k1, k2);
        assert_ne!(k1, k3);
        assert_eq!(k1.len(), 64);
    }
}
