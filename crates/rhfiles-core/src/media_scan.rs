use image::{DynamicImage, GenericImageView, ImageEncoder, Rgb, RgbImage, codecs::jpeg::JpegEncoder};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, VecDeque};
use std::fs;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "tif", "tiff", "ico", "svg", "heic",
];

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "mov", "avi", "webm", "m4v", "wmv", "flv", "mpeg", "mpg", "ts", "mts", "m2ts",
    "3gp", "ogv",
];

const DIMENSION_BUDGET: Duration = Duration::from_millis(1500);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTreeItem {
    pub path: String,
    pub name: String,
    pub rel_dir: String,
    pub extension: String,
    pub kind: String,
    pub size: u64,
    pub modified_ts: i64,
    pub created_ts: i64,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTreeScanOptions {
    pub show_dotfiles: bool,
    pub show_hidden_attr: bool,
    pub show_system: bool,
    pub max_items: usize,
    pub probe_dimensions_limit: usize,
}

impl Default for MediaTreeScanOptions {
    fn default() -> Self {
        Self {
            show_dotfiles: true,
            show_hidden_attr: false,
            show_system: false,
            max_items: 20_000,
            probe_dimensions_limit: 5_000,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTreeScanResult {
    pub root: String,
    pub items: Vec<MediaTreeItem>,
    pub image_count: usize,
    pub video_count: usize,
    pub folder_count: usize,
    pub truncated: bool,
    pub elapsed_ms: u64,
}

pub fn classify_media_extension(ext: &str) -> Option<&'static str> {
    let lower = ext.to_ascii_lowercase();
    if IMAGE_EXTENSIONS.contains(&lower.as_str()) {
        Some("image")
    } else if VIDEO_EXTENSIONS.contains(&lower.as_str()) {
        Some("video")
    } else {
        None
    }
}

fn system_time_to_millis(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(i64::MAX as u128) as i64)
        .unwrap_or(0)
}

#[cfg(target_os = "windows")]
fn attribute_flags(metadata: &fs::Metadata) -> (bool, bool) {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    const FILE_ATTRIBUTE_SYSTEM: u32 = 0x4;
    let attr = metadata.file_attributes();
    (
        (attr & FILE_ATTRIBUTE_HIDDEN) != 0,
        (attr & FILE_ATTRIBUTE_SYSTEM) != 0,
    )
}

#[cfg(not(target_os = "windows"))]
fn attribute_flags(_metadata: &fs::Metadata) -> (bool, bool) {
    (false, false)
}

fn is_dot_name(name: &str) -> bool {
    name.starts_with('.') && name != "." && name != ".."
}

fn is_visible(name: &str, metadata: &fs::Metadata, options: &MediaTreeScanOptions) -> bool {
    if !options.show_dotfiles && is_dot_name(name) {
        return false;
    }
    let (is_hidden, is_system) = attribute_flags(metadata);
    if !options.show_hidden_attr && is_hidden {
        return false;
    }
    if !options.show_system && is_system {
        return false;
    }
    true
}

fn relative_dir_string(root: &Path, dir: &Path) -> String {
    let Ok(rel) = dir.strip_prefix(root) else {
        return String::new();
    };
    let mut parts = Vec::new();
    for component in rel.components() {
        let text = component.as_os_str().to_string_lossy();
        if !text.is_empty() && text != "." {
            parts.push(text.into_owned());
        }
    }
    parts.join("/")
}

pub fn probe_image_dimensions(path: &Path) -> Option<(u32, u32)> {
    image::image_dimensions(path).ok().filter(|&(w, h)| w > 0 && h > 0)
}

pub fn scan_media_tree(
    root: &Path,
    options: &MediaTreeScanOptions,
    is_cancelled: impl Fn() -> bool + Sync,
) -> Result<MediaTreeScanResult, String> {
    scan_media_tree_with_budget(root, options, is_cancelled, DIMENSION_BUDGET)
}

fn scan_media_tree_with_budget(
    root: &Path,
    options: &MediaTreeScanOptions,
    is_cancelled: impl Fn() -> bool + Sync,
    dimension_budget: Duration,
) -> Result<MediaTreeScanResult, String> {
    if !root.exists() {
        return Err(format!("Folder does not exist: {}", root.display()));
    }
    if !root.is_dir() {
        return Err(format!("Path is not a directory: {}", root.display()));
    }

    let started = Instant::now();
    let max_items = options.max_items.max(1);
    let mut queue = VecDeque::new();
    queue.push_back(root.to_path_buf());

    let mut items = Vec::new();
    let mut image_count = 0usize;
    let mut video_count = 0usize;
    let mut folders = HashSet::new();
    let mut truncated = false;
    let mut visited_entries = 0usize;

    while let Some(dir) = queue.pop_front() {
        if is_cancelled() {
            return Err("SCAN_CANCELLED".into());
        }
        let Ok(read_dir) = fs::read_dir(&dir) else {
            continue;
        };
        let rel_dir = relative_dir_string(root, &dir);
        let mut subdirs = Vec::new();

        for entry in read_dir {
            visited_entries += 1;
            if visited_entries % 64 == 0 && is_cancelled() {
                return Err("SCAN_CANCELLED".into());
            }
            let Ok(entry) = entry else { continue };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let is_symlink = file_type.is_symlink();
            #[cfg(target_os = "windows")]
            let is_symlink_dir = {
                use std::os::windows::fs::FileTypeExt;
                file_type.is_symlink_dir()
            };
            #[cfg(not(target_os = "windows"))]
            let is_symlink_dir = false;

            if is_symlink || is_symlink_dir {
                // Skip symlinked directories to avoid directory cycles.
                if file_type.is_dir() || is_symlink_dir {
                    continue;
                }
                if fs::metadata(entry.path()).is_ok_and(|m| m.is_dir()) {
                    continue;
                }
            }

            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_visible(&name, &metadata, options) {
                continue;
            }

            if metadata.is_dir() {
                subdirs.push(entry.path());
                continue;
            }

            let extension = Path::new(&name)
                .extension()
                .map(|e| e.to_string_lossy().into_owned())
                .unwrap_or_default();
            let Some(kind) = classify_media_extension(&extension) else {
                continue;
            };

            if items.len() >= max_items {
                truncated = true;
                break;
            }

            if kind == "image" {
                image_count += 1;
            } else {
                video_count += 1;
            }
            folders.insert(rel_dir.clone());

            items.push(MediaTreeItem {
                path: entry.path().to_string_lossy().into_owned(),
                name,
                rel_dir: rel_dir.clone(),
                extension: extension.to_ascii_lowercase(),
                kind: kind.to_string(),
                size: metadata.len(),
                modified_ts: system_time_to_millis(
                    metadata.modified().unwrap_or(UNIX_EPOCH),
                ),
                created_ts: system_time_to_millis(
                    metadata.created().unwrap_or(UNIX_EPOCH),
                ),
                width: 0,
                height: 0,
            });
        }

        if truncated {
            break;
        }
        subdirs.sort();
        for subdir in subdirs {
            queue.push_back(subdir);
        }
    }

    if is_cancelled() {
        return Err("SCAN_CANCELLED".into());
    }

    let probe_limit = options.probe_dimensions_limit;
    if probe_limit > 0 {
        let probe_started = Instant::now();
        let probe_targets: Vec<(usize, PathBuf)> = items
            .iter()
            .enumerate()
            .filter(|(_, item)| {
                item.kind == "image" && item.extension != "svg" && item.extension != "heic"
            })
            .take(probe_limit)
            .map(|(idx, item)| (idx, PathBuf::from(&item.path)))
            .collect();

        let dimensions: Vec<(usize, (u32, u32))> = probe_targets
            .into_par_iter()
            .filter_map(|(idx, path)| {
                if is_cancelled() || probe_started.elapsed() >= dimension_budget {
                    return None;
                }
                probe_image_dimensions(&path).map(|dims| (idx, dims))
            })
            .collect();

        if is_cancelled() {
            return Err("SCAN_CANCELLED".into());
        }
        for (idx, (w, h)) in dimensions {
            items[idx].width = w;
            items[idx].height = h;
        }
    }

    Ok(MediaTreeScanResult {
        root: root.to_string_lossy().into_owned(),
        items,
        image_count,
        video_count,
        folder_count: folders.len(),
        truncated,
        elapsed_ms: started.elapsed().as_millis().min(u64::MAX as u128) as u64,
    })
}

fn composite_on_dark(img: DynamicImage) -> RgbImage {
    let rgba = img.to_rgba8();
    let (width, height) = rgba.dimensions();
    let mut rgb = RgbImage::new(width, height);
    // Dark neutral slate (#1b2436) matching the waterfall tile surface.
    const BG_R: u16 = 27;
    const BG_G: u16 = 36;
    const BG_B: u16 = 54;
    for (x, y, pixel) in rgba.enumerate_pixels() {
        let a = pixel[3] as u16;
        if a == 255 {
            rgb.put_pixel(x, y, Rgb([pixel[0], pixel[1], pixel[2]]));
        } else if a == 0 {
            rgb.put_pixel(x, y, Rgb([BG_R as u8, BG_G as u8, BG_B as u8]));
        } else {
            let inv = 255 - a;
            let r = ((pixel[0] as u16 * a + BG_R * inv) / 255) as u8;
            let g = ((pixel[1] as u16 * a + BG_G * inv) / 255) as u8;
            let b = ((pixel[2] as u16 * a + BG_B * inv) / 255) as u8;
            rgb.put_pixel(x, y, Rgb([r, g, b]));
        }
    }
    rgb
}

pub fn write_atomic_bytes(dest: &Path, write_fn: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let parent = dest
        .parent()
        .ok_or_else(|| "Thumbnail cache path has no parent".to_string())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "thumb".to_string());
    let temp = parent.join(format!("{file_name}.tmp.{}.{seq}", std::process::id()));
    if let Err(err) = write_fn(&temp) {
        let _ = fs::remove_file(&temp);
        return Err(err);
    }
    if let Err(err) = fs::rename(&temp, dest) {
        if dest.exists() {
            let _ = fs::remove_file(&temp);
            return Ok(());
        }
        let _ = fs::remove_file(&temp);
        return Err(err.to_string());
    }
    Ok(())
}

pub fn generate_cached_image_thumbnail(
    source: &Path,
    cache_file: &Path,
    max_size: u32,
) -> Result<(u32, u32), String> {
    let target = max_size.clamp(64, 1024);
    let img = image::open(source).map_err(|e| e.to_string())?;
    let (orig_w, orig_h) = img.dimensions();
    let resized = if orig_w > target || orig_h > target {
        img.resize(target, target, image::imageops::FilterType::Triangle)
    } else {
        img
    };
    let rgb = if resized.color().has_alpha() {
        composite_on_dark(resized)
    } else {
        resized.to_rgb8()
    };
    let (out_w, out_h) = rgb.dimensions();

    write_atomic_bytes(cache_file, |temp| {
        let file = fs::File::create(temp).map_err(|e| e.to_string())?;
        let mut writer = BufWriter::new(file);
        let encoder = JpegEncoder::new_with_quality(&mut writer, 82);
        encoder
            .write_image(rgb.as_raw(), out_w, out_h, image::ExtendedColorType::Rgb8)
            .map_err(|e| e.to_string())?;
        Ok(())
    })?;

    Ok((orig_w, orig_h))
}

pub fn prune_thumb_cache(cache_dir: &Path, max_files: usize, keep_files: usize) {
    let Ok(read_dir) = fs::read_dir(cache_dir) else {
        return;
    };
    let mut entries: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.contains(".tmp."))
        {
            continue;
        }
        if let Ok(meta) = entry.metadata()
            && meta.is_file()
        {
            let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
            entries.push((mtime, path));
        }
    }
    if entries.len() <= max_files {
        return;
    }
    entries.sort_by_key(|(mtime, _)| *mtime);
    let remove_count = entries.len().saturating_sub(keep_files);
    for (_, path) in entries.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rhfiles-media-scan-test-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_nested_subfolders_probes_dimensions_and_filters_dotfiles() {
        let root = temp_dir("nested");
        let sub_a = root.join("prompt_001");
        let sub_bc = root.join("prompt_002").join("upscaled");
        let hidden = root.join(".hidden_cache");
        fs::create_dir_all(&sub_a).unwrap();
        fs::create_dir_all(&sub_bc).unwrap();
        fs::create_dir_all(&hidden).unwrap();

        let img = RgbImage::from_pixel(320, 480, Rgb([120, 180, 240]));
        img.save(sub_a.join("gen_01.png")).unwrap();
        let img2 = RgbImage::from_pixel(640, 360, Rgb([200, 100, 80]));
        img2.save(sub_bc.join("gen_02.jpg")).unwrap();
        fs::write(sub_bc.join("clip.mp4"), b"fake-mp4").unwrap();
        fs::write(root.join("notes.txt"), b"ignore me").unwrap();
        img.save(hidden.join("secret.png")).unwrap();

        let opts = MediaTreeScanOptions {
            show_dotfiles: false,
            show_hidden_attr: true,
            show_system: true,
            max_items: 100,
            probe_dimensions_limit: 100,
        };
        // Verify the decoded sizes independently of Rayon startup and runner load.
        let result = scan_media_tree_with_budget(&root, &opts, || false, Duration::MAX).unwrap();
        assert_eq!(result.image_count, 2);
        assert_eq!(result.video_count, 1);
        assert_eq!(result.folder_count, 2);
        assert!(!result.truncated);

        let png = result.items.iter().find(|i| i.name == "gen_01.png").unwrap();
        assert_eq!(png.rel_dir, "prompt_001");
        assert_eq!((png.width, png.height), (320, 480));
        assert_eq!(png.kind, "image");

        let jpg = result.items.iter().find(|i| i.name == "gen_02.jpg").unwrap();
        assert_eq!(jpg.rel_dir, "prompt_002/upscaled");
        assert_eq!((jpg.width, jpg.height), (640, 360));

        let mp4 = result.items.iter().find(|i| i.name == "clip.mp4").unwrap();
        assert_eq!(mp4.kind, "video");
        assert_eq!(mp4.rel_dir, "prompt_002/upscaled");

        assert!(result.items.iter().all(|i| i.name != "secret.png" && i.name != "notes.txt"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn expired_probe_budget_keeps_images_without_dimensions() {
        let root = temp_dir("expired-budget");
        RgbImage::new(32, 48).save(root.join("photo.png")).unwrap();
        let opts = MediaTreeScanOptions::default();
        let result = scan_media_tree_with_budget(&root, &opts, || false, Duration::ZERO).unwrap();
        assert_eq!(result.image_count, 1);
        assert_eq!(result.items.len(), 1);
        let image = &result.items[0];
        assert_eq!(image.name, "photo.png");
        assert_eq!((image.width, image.height), (0, 0));
        assert!(!result.truncated);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn truncates_at_max_items_and_supports_cancellation() {
        let root = temp_dir("limits");
        for i in 0..5 {
            fs::write(root.join(format!("img_{i}.png")), b"not-a-real-png").unwrap();
        }
        let opts = MediaTreeScanOptions {
            max_items: 3,
            probe_dimensions_limit: 0,
            ..Default::default()
        };
        let res = scan_media_tree(&root, &opts, || false).unwrap();
        assert_eq!(res.items.len(), 3);
        assert!(res.truncated);

        let cancelled = scan_media_tree(&root, &opts, || true);
        assert_eq!(cancelled.unwrap_err(), "SCAN_CANCELLED");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn generates_cached_jpeg_thumbnail_preserving_aspect_ratio() {
        let root = temp_dir("thumb");
        let src = root.join("large.png");
        let cache = root.join("cache").join("thumb.jpg");
        let img = RgbImage::from_pixel(800, 400, Rgb([50, 90, 140]));
        img.save(&src).unwrap();

        let (orig_w, orig_h) = generate_cached_image_thumbnail(&src, &cache, 360).unwrap();
        assert_eq!((orig_w, orig_h), (800, 400));
        assert!(cache.is_file());
        let thumb_dims = probe_image_dimensions(&cache).unwrap();
        assert_eq!(thumb_dims, (360, 180));

        let _ = fs::remove_dir_all(&root);
    }
}
