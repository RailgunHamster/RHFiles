//! Portable directory entry contract consumed by the Android index.
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_symlink: bool,
    pub size: u64,
    pub modified_ms: Option<u64>,
    pub mode: Option<u32>,
    /// Extension-preserving category used to pick icons: image, video, audio,
    /// archive, apk, document, code, other.
    pub kind: &'static str,
    pub hidden: bool,
}

pub(crate) fn kind_of(name: &str, is_dir: bool) -> &'static str {
    if is_dir {
        return "folder";
    }
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "heic" | "heif" | "avif" | "svg"
        | "tiff" | "ico" => "image",
        "mp4" | "mkv" | "avi" | "mov" | "webm" | "m4v" | "3gp" | "wmv" | "flv" | "m2ts" | "mts" => {
            "video"
        }
        "mp3" | "flac" | "wav" | "aac" | "ogg" | "opus" | "m4a" | "amr" | "wma" => "audio",
        "apk" | "apks" | "xapk" | "apkm" => "apk",
        "zip" | "rar" | "7z" | "tar" | "gz" | "xz" | "bz2" | "zst" | "iso" => "archive",
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "rtf"
        | "epub" => "document",
        "rs" | "js" | "ts" | "tsx" | "jsx" | "py" | "java" | "kt" | "c" | "h" | "cpp" | "hpp"
        | "go" | "rb" | "php" | "cs" | "swift" | "sh" | "ps1" | "json" | "toml" | "yaml"
        | "yml" | "xml" | "html" | "css" | "sql" | "ini" | "cfg" => "code",
        _ => "other",
    }
}
