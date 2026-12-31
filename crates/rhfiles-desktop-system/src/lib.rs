#[cfg(test)]
#[path = "../../../src-tauri/src/test_support.rs"]
mod test_support;
#[cfg(target_os = "macos")]
mod macos {
    use std::path::PathBuf;
    pub fn executable(name: &str) -> Option<PathBuf> {
        let mut dirs = std::env::var_os("PATH")
            .map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
            .unwrap_or_default();
        // Finder-launched applications do not inherit the user's shell PATH.
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
        dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
    }
}
use rhfiles_core::enumerator;
use rhfiles_desktop_contract::text::is_probably_text_content;
use rhfiles_desktop_contract::*;

use std::io::Read;
use std::path::{Path, PathBuf};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const PREVIEW_SNIFF_BYTES: u64 = 16 * 1024;

fn is_probably_text_file(path: &std::path::Path) -> Result<bool, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut sample = Vec::with_capacity(PREVIEW_SNIFF_BYTES as usize);
    file.take(PREVIEW_SNIFF_BYTES)
        .read_to_end(&mut sample)
        .map_err(|e| e.to_string())?;
    Ok(is_probably_text_content(&sample))
}

fn open_file(path: String) -> Result<(), String> {
    enumerator::open_file(&PathBuf::from(&path))
}

fn explorer_target(
    path: &std::path::Path,
    is_directory: Option<bool>,
) -> Result<(PathBuf, bool), String> {
    if let Some(is_directory) = is_directory {
        return Ok((path.to_path_buf(), is_directory));
    }
    let metadata = std::fs::metadata(path)
        .map_err(|error| format!("Cannot access {}: {error}", path.display()))?;
    Ok((path.to_path_buf(), metadata.is_dir()))
}

#[cfg(target_os = "windows")]
fn open_explorer_folder(path: &std::path::Path) -> Result<(), String> {
    let mut command = std::process::Command::new("explorer.exe");
    command.arg(path).creation_flags(0x0800_0000);
    command.spawn().map_err(|error| {
        format!(
            "Failed to open {} in Windows File Explorer: {error}",
            path.display()
        )
    })?;
    Ok(())
}

#[cfg(target_os = "windows")]
fn reveal_file_in_explorer(path: PathBuf) -> Result<(), String> {
    std::thread::spawn(move || {
        use windows::Win32::System::Com::{
            COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize,
        };
        use windows::Win32::UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems};
        use windows::core::HSTRING;

        struct ComGuard;
        impl Drop for ComGuard {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }

        struct PidlGuard(*const windows::Win32::UI::Shell::Common::ITEMIDLIST);
        impl Drop for PidlGuard {
            fn drop(&mut self) {
                unsafe { ILFree(Some(self.0)) };
            }
        }

        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                .ok()
                .map_err(|error| format!("Cannot initialize Windows Explorer access: {error}"))?;
            let _com_guard = ComGuard;
            let encoded_path = HSTRING::from(path.as_path());
            let item = ILCreateFromPathW(&encoded_path);
            if item.is_null() {
                return Err(format!(
                    "Windows Explorer cannot resolve {}",
                    path.display()
                ));
            }
            let _pidl_guard = PidlGuard(item);
            SHOpenFolderAndSelectItems(item, None, 0).map_err(|error| {
                format!("Windows Explorer cannot reveal {}: {error}", path.display())
            })
        }
    })
    .join()
    .map_err(|_| "Windows Explorer worker stopped unexpectedly".to_string())?
}

fn open_in_windows_explorer(path: String, is_directory: Option<bool>) -> Result<(), String> {
    let (target, is_directory) = explorer_target(std::path::Path::new(&path), is_directory)?;

    #[cfg(target_os = "windows")]
    {
        if is_directory {
            open_explorer_folder(&target)
        } else {
            // Use the Shell API so paths containing spaces, commas, Unicode, or
            // UNC components do not depend on explorer.exe command-line parsing.
            let reveal_result = reveal_file_in_explorer(target.clone());
            if reveal_result.is_ok() {
                return Ok(());
            }

            // Selection can fail for some shell namespaces or offline cloud
            // placeholders. Opening the parent still fulfils the core action.
            let parent = target
                .parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .ok_or_else(|| format!("No containing folder for {}", target.display()))?;
            open_explorer_folder(parent).map_err(|fallback_error| {
                format!(
                    "{}; fallback also failed: {fallback_error}",
                    reveal_result.unwrap_err()
                )
            })
        }
    }

    #[cfg(target_os = "macos")]
    {
        return if is_directory {
            rhfiles_core::macos::open(&target)
        } else {
            rhfiles_core::macos::request(serde_json::json!({"action":"reveal","path":target}))
                .map(|_| ())
        };
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (target, is_directory);
        Err("Windows File Explorer is only available on Windows".to_string())
    }
}

fn show_properties(path: String) -> Result<(), String> {
    enumerator::show_properties(&PathBuf::from(&path))
}

fn read_file_preview(path: String) -> Result<FilePreview, String> {
    let p = PathBuf::from(&path);
    let metadata = std::fs::metadata(&p).map_err(|e| e.to_string())?;
    let ext = p
        .extension()
        .map(|e| e.to_string_lossy().into_owned())
        .unwrap_or_default()
        .to_lowercase();
    let is_image = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "ico" | "tiff" | "tif"
    );
    let is_text = matches!(
        ext.as_str(),
        "txt"
            | "md"
            | "rs"
            | "js"
            | "ts"
            | "json"
            | "toml"
            | "yaml"
            | "yml"
            | "xml"
            | "html"
            | "htm"
            | "xhtml"
            | "css"
            | "scss"
            | "py"
            | "c"
            | "cpp"
            | "h"
            | "hpp"
            | "java"
            | "go"
            | "sh"
            | "bat"
            | "ps1"
            | "ini"
            | "cfg"
            | "log"
            | "csv"
            | "sql"
            | "rb"
            | "php"
            | "swift"
            | "kt"
            | "lua"
            | "vim"
            | "dockerfile"
            | "makefile"
            | "gitignore"
            | "env"
            | "lock"
            | "svg"
    );
    if is_image {
        let thumb_b64 = enumerator::generate_thumbnail(&p, 400).ok();
        Ok(FilePreview {
            preview_type: "image".to_string(),
            text_content: None,
            truncated: false,
            image_data: thumb_b64,
            size: metadata.len(),
        })
    } else if (is_text || metadata.len() < 500_000) && is_probably_text_file(&p)? {
        // The preview is intentionally bounded. The UI applies a second,
        // smaller rendering limit before syntax highlighting, so unusually
        // large/minified files cannot monopolize the WebView thread.
        const TEXT_LIMIT: u64 = 65_536;
        const HTML_LIMIT: u64 = 512 * 1024;
        let read_limit = if matches!(ext.as_str(), "html" | "htm" | "xhtml") {
            HTML_LIMIT
        } else {
            TEXT_LIMIT
        };
        let text = enumerator::read_file_text(&p, read_limit)?;
        Ok(FilePreview {
            preview_type: "text".to_string(),
            text_content: Some(text),
            truncated: metadata.len() > read_limit,
            image_data: None,
            size: metadata.len(),
        })
    } else {
        Ok(FilePreview {
            preview_type: "binary".to_string(),
            text_content: None,
            truncated: false,
            image_data: None,
            size: metadata.len(),
        })
    }
}

#[cfg(test)]
mod preview_detection_tests {
    use super::is_probably_text_content;

    #[test]
    fn accepts_plain_and_utf8_text() {
        assert!(is_probably_text_content(b"hello\r\nworld\t42"));
        assert!(is_probably_text_content("中文预览内容".as_bytes()));
        assert!(is_probably_text_content(b"\xef\xbb\xbfUTF-8 with BOM"));
    }

    #[test]
    fn accepts_empty_content() {
        assert!(is_probably_text_content(b""));
    }

    #[test]
    fn rejects_jar_and_dll_signatures() {
        assert!(!is_probably_text_content(b"PK\x03\x04jar payload"));
        assert!(!is_probably_text_content(b"MZfake dll payload"));
    }

    #[test]
    fn rejects_binary_content_even_without_a_known_signature() {
        assert!(!is_probably_text_content(b"header\0payload"));
        assert!(!is_probably_text_content(&[
            0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x0b, 0x0e, 0x0f, 0x10,
        ]));
    }

    #[test]
    fn allows_a_few_controls_in_a_log_sample() {
        assert!(is_probably_text_content(
            b"line one\n\x1b[31mred text\x1b[0m\n"
        ));
    }

    #[test]
    fn html_preview_uses_extended_text_limit() {
        let root =
            std::env::temp_dir().join(format!("rhfiles-html-preview-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).expect("create HTML preview test folder");
        let body = format!(
            "<!doctype html><html><body>{}</body></html>",
            "a".repeat(120_000)
        );
        for ext in ["html", "htm", "xhtml"] {
            let file = root.join(format!("sample.{ext}"));
            std::fs::write(&file, body.as_bytes()).expect("write HTML fixture");
            let preview = super::read_file_preview(file.to_string_lossy().to_string())
                .expect("read HTML preview");
            assert_eq!(preview.preview_type, "text");
            assert!(!preview.truncated);
            assert_eq!(preview.text_content.as_deref(), Some(body.as_str()));
        }
        let oversized_html = root.join("huge.html");
        std::fs::write(&oversized_html, format!("<p>{}</p>", "x".repeat(600_000)))
            .expect("write oversized HTML fixture");
        let oversized = super::read_file_preview(oversized_html.to_string_lossy().to_string())
            .expect("read oversized HTML preview");
        assert_eq!(oversized.preview_type, "text");
        assert!(oversized.truncated);
        assert!(oversized.text_content.as_deref().unwrap_or_default().len() <= 512 * 1024);

        let txt = root.join("sample.txt");
        std::fs::write(&txt, "b".repeat(120_000)).expect("write text fixture");
        let txt_preview =
            super::read_file_preview(txt.to_string_lossy().to_string()).expect("read text preview");
        assert_eq!(txt_preview.preview_type, "text");
        assert!(txt_preview.truncated);
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod windows_explorer_tests {
    use super::explorer_target;

    #[test]
    fn explorer_target_preserves_the_path_and_directory_kind() {
        let root = std::env::temp_dir().join(format!(
            "rhfiles-explorer-target-test-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).expect("create Explorer test folder");
        let file = root.join("a file.txt");
        std::fs::write(&file, b"test").expect("create Explorer test file");

        assert_eq!(explorer_target(&root, None).unwrap(), (root.clone(), true));
        assert_eq!(explorer_target(&file, None).unwrap(), (file.clone(), false));
        assert_eq!(
            explorer_target(&root, Some(true)).unwrap(),
            (root.clone(), true)
        );
        assert_eq!(
            explorer_target(&file, Some(false)).unwrap(),
            (file.clone(), false)
        );

        std::fs::remove_file(file).ok();
        std::fs::remove_dir(root).ok();
    }

    #[test]
    fn explicit_hint_preserves_an_unc_path_without_probing_it() {
        let path = std::path::PathBuf::from(r"\\SERVER-HOME\Public\Software\example file.zip");
        assert_eq!(explorer_target(&path, Some(false)).unwrap(), (path, false));
    }
}

fn get_file_icon(path: String, size: u32) -> Result<String, String> {
    enumerator::extract_file_icon(&PathBuf::from(&path), size)
}

fn get_new_file_templates() -> Result<Vec<enumerator::NewFileTemplate>, String> {
    enumerator::get_new_file_templates()
}

fn create_new_file(parent: String, template: String, name: String) -> Result<(), String> {
    enumerator::create_new_file(&PathBuf::from(&parent), &template, &name)
}

fn get_file_association(extension: String) -> Result<String, String> {
    enumerator::get_file_association(&extension)
}

fn run_as_admin(path: String) -> Result<(), String> {
    enumerator::run_as_admin(&PathBuf::from(&path))
}

fn empty_recycle_bin() -> Result<(), String> {
    enumerator::empty_recycle_bin()
}

fn rotate_image(path: String, degrees: i32) -> Result<(), String> {
    enumerator::rotate_image(&PathBuf::from(&path), degrees)
}

fn read_shortcut(path: String) -> Result<enumerator::ShortcutInfo, String> {
    enumerator::read_shortcut_target(&PathBuf::from(&path))
}

fn detect_ides() -> Vec<enumerator::IDEInfo> {
    enumerator::detect_ides()
}

fn open_in_ide(ide_cmd: String, path: String) -> Result<(), String> {
    enumerator::open_in_ide(&ide_cmd, &PathBuf::from(&path))
}

fn install_font(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return rhfiles_core::macos::open(std::path::Path::new(&path));
    }
    enumerator::install_font(&PathBuf::from(&path))
}

fn set_wallpaper(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return rhfiles_core::macos::request(
            serde_json::json!({"action":"wallpaper", "path":path}),
        )
        .map(|_| ());
    }
    enumerator::set_wallpaper(&PathBuf::from(&path))
}

fn set_file_readonly(path: String, readonly: bool) -> Result<(), String> {
    enumerator::set_file_readonly(&PathBuf::from(&path), readonly)
}

fn list_ads(path: String) -> Result<Vec<String>, String> {
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &format!(
            "Get-Item -LiteralPath '{}' -Stream * | Where-Object {{ $_.Stream -ne ':$DATA' }} | Select-Object -ExpandProperty Stream",
            path.replace("'", "''")
        )])
        .output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Ok(Vec::new());
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(stdout
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect())
}

fn delete_ads(path: String, stream: String) -> Result<(), String> {
    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!(
                "Remove-Item -LiteralPath \"{}:{}\" -Force -ErrorAction Stop",
                path.replace('"', "\"\""),
                stream.replace('"', "\"\"")
            ),
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(err.to_string());
    }
    Ok(())
}

fn read_ads(path: String, stream: String) -> Result<String, String> {
    let full_path = format!("{}:{}", path, stream);
    std::fs::read_to_string(&full_path).map_err(|e| e.to_string())
}

fn unblock_file(path: String) -> Result<(), String> {
    let output = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!("Unblock-File -LiteralPath '{}'", path.replace("'", "''")),
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(err.to_string());
    }
    Ok(())
}

fn quicklook(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        return std::process::Command::new("/usr/bin/qlmanage")
            .arg("-p")
            .arg(path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string());
    }
    let output = std::process::Command::new("cmd")
        .args(["/C", "where", "QuickLook.exe"])
        .output();
    match output {
        Ok(o) if o.status.success() => {
            let exe = String::from_utf8_lossy(&o.stdout).trim().to_string();
            if !exe.is_empty() {
                let _ = std::process::Command::new(&exe).arg(&path).spawn();
            }
            Ok(())
        }
        _ => {
            let seer = std::process::Command::new("cmd")
                .args(["/C", "where", "Seer.exe"])
                .output();
            match seer {
                Ok(s) if s.status.success() => {
                    let exe = String::from_utf8_lossy(&s.stdout).trim().to_string();
                    if !exe.is_empty() {
                        let _ = std::process::Command::new(&exe).arg(&path).spawn();
                    }
                    Ok(())
                }
                _ => Err(
                    "QuickLook or Seer Pro not found. Install QuickLook for file previews."
                        .to_string(),
                ),
            }
        }
    }
}

fn rtf_to_html(path: String) -> Result<String, String> {
    let ps = format!(
        r#"$ErrorActionPreference = 'Stop';
        [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);
        Add-Type -AssemblyName System.Windows.Forms;
        $rtb = New-Object System.Windows.Forms.RichTextBox;
        $rtb.Rtf = [System.IO.File]::ReadAllText('{}');
        $rtb.Text"#,
        path.replace("'", "''")
    );
    let mut command = std::process::Command::new("powershell");
    command.args(["-NoProfile", "-STA", "-Command", &ps]);
    #[cfg(target_os = "windows")]
    command.creation_flags(0x0800_0000);
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let escaped = text
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;");
    Ok(format!(
        "<pre style='white-space:pre-wrap'>{}</pre>",
        escaped
    ))
}

fn docx_to_text(path: String) -> Result<String, String> {
    let ps = format!(
        r#"Add-Type -AssemblyName 'System.IO.Compression.FileSystem';
        $zip = [System.IO.Compression.ZipFile]::OpenRead('{}');
        $entry = $zip.GetEntry('word/document.xml');
        if ($entry) {{
            $stream = $entry.Open();
            $reader = New-Object System.IO.StreamReader($stream);
            $xml = [xml]$reader.ReadToEnd();
            $reader.Close();
            $zip.Dispose();
            $ns = New-Object System.Xml.XmlNamespaceManager($xml.NameTable);
            $ns.AddNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main');
            $paragraphs = $xml.SelectNodes('//w:p', $ns);
            ($paragraphs | ForEach-Object {{
                $_.SelectNodes('.//w:t', $ns) | ForEach-Object {{ $_.'#text' }}
            }}) -join ' '
        }} else {{
            $zip.Dispose();
            'No document content found'
        }}"#,
        path.replace("'", "''")
    );
    let mut command = std::process::Command::new("powershell");
    command.args(["-NoProfile", "-Command", &ps]);
    #[cfg(target_os = "windows")]
    command.creation_flags(0x0800_0000);
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let escaped = text
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;");
    Ok(format!(
        "<pre style='white-space:pre-wrap'>{}</pre>",
        escaped
    ))
}

fn format_drive(drive: String, label: String, fs: String, quick: bool) -> Result<(), String> {
    let drive_letter = drive.chars().next().unwrap_or('C');
    let mut args: Vec<String> = vec![
        format!("{}:", drive_letter),
        format!("/fs:{}", fs),
        format!("/v:{}", label),
    ];
    if quick {
        args.push("/q".to_string());
    }
    args.push("/y".to_string());
    #[cfg(target_os = "windows")]
    let output = std::process::Command::new("format.com")
        .args(&args)
        .creation_flags(0x08000000)
        .output()
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "windows"))]
    let output = std::process::Command::new("format.com")
        .args(&args)
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    Ok(())
}

fn install_certificate(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return rhfiles_core::macos::open(Path::new(&path));
    let mut command = std::process::Command::new("certutil");
    command.args(["-addstore", "TrustedPublisher", &path]);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    Ok(())
}

fn set_compat_mode(path: String, mode: String) -> Result<(), String> {
    let ps = if mode.is_empty() {
        format!(
            "Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Name '{}' -ErrorAction SilentlyContinue",
            path.replace("'", "''")
        )
    } else {
        format!(
            "if (-not (Test-Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers')) {{ New-Item -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Force | Out-Null }}; Set-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Name '{}' -Value '~ {}' -Force",
            path.replace("'", "''"),
            mode
        )
    };
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).to_string());
    }
    Ok(())
}

fn get_compat_mode(path: String) -> Result<String, String> {
    let escaped = path.replace("'", "''");
    let ps = format!(
        "try {{ (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Layers' -Name '{}' -ErrorAction Stop).'{}' }} catch {{ '' }}",
        escaped, escaped
    );
    let output = std::process::Command::new("powershell")
        .args(["-NoProfile", "-Command", &ps])
        .output()
        .map_err(|e| e.to_string())?;
    let val = String::from_utf8_lossy(&output.stdout).trim().to_string();
    Ok(val.strip_prefix("~ ").unwrap_or(&val).to_string())
}

fn list_i18n_files(_app: Task<'_>) -> Result<Vec<I18nFileInfo>, String> {
    let mut result = Vec::new();
    if let Ok(dir) = std::path::PathBuf::from("../src/i18n").canonicalize() {
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.extension().map(|e| e == "json").unwrap_or(false) {
                    let code = path
                        .file_stem()
                        .map(|s| s.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    if code.is_empty() {
                        continue;
                    }
                    let url = format!("/i18n/{}.json", code);
                    result.push(I18nFileInfo {
                        code: code.clone(),
                        name: code.clone(),
                        url,
                    });
                }
            }
        }
    }
    Ok(result)
}

fn list_mtp_devices() -> Result<Vec<FileInfo>, String> {
    let ps = r#"
        try {
            $shell = New-Object -ComObject Shell.Application
            $devices = $shell.NameSpace(17)
            $results = @()
            foreach ($item in $devices.Items()) {
                $path = $item.Path
                if ($path -match '^::\{') {
                    $name = $item.Name
                    if ($name -and $name -notmatch '^[A-Z]:$') {
                        $results += @{
                            name = $name
                            path = $path
                            is_dir = $true
                        }
                    }
                }
            }
            $results | ConvertTo-Json -Compress
        } catch {
            '[]'
        }
    "#;

    let mut command = std::process::Command::new("powershell");
    #[cfg(target_os = "windows")]
    command.creation_flags(0x0800_0000);
    let output = command
        .args(["-NoProfile", "-STA", "-Command", ps])
        .output()
        .map_err(|e| e.to_string())?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let raw: Vec<serde_json::Value> = serde_json::from_str(&stdout).unwrap_or_default();

    let mut devices = Vec::new();
    for item in raw {
        devices.push(FileInfo {
            name: item
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            path: item
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            extension: String::new(),
            is_dir: true,
            is_hidden: false,
            is_system: false,
            is_dot: false,
            size: 0,
            size_display: String::new(),
            modified: String::new(),
            created: String::new(),
            modified_ts: 0,
            created_ts: 0,
            folder_size: None,
        });
    }

    Ok(devices)
}

fn which(name: &str) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    return crate::macos::executable(name);
    let mut command = std::process::Command::new("where");
    command.arg(name);
    #[cfg(target_os = "windows")]
    command.creation_flags(0x08000000);
    command.output().ok().and_then(|o| {
        let s = String::from_utf8_lossy(&o.stdout);
        let line = s.lines().next()?.trim();
        if line.is_empty() {
            None
        } else {
            Some(std::path::PathBuf::from(line))
        }
    })
}

fn compress_with(
    sources: Vec<String>,
    dest: String,
    tool: String,
    executable: Option<String>,
    arguments: Option<Vec<String>>,
) -> Result<(), String> {
    if sources.is_empty() {
        return Err("No files were selected for compression".to_string());
    }
    let exe = resolve_compression_executable(&tool, executable.as_deref())?;
    let args = expand_compression_arguments(&tool, &sources, &dest, arguments.as_deref())?;
    run_compression_command(&tool, &exe, &args)
}

fn default_compression_arguments(tool: &str) -> Option<Vec<String>> {
    let values: &[&str] = match tool {
        "7zip" => &["a", "-y", "{dest}", "{sources}"],
        "bandizip" => &["c", "-y", "-r", "{dest}", "{sources}"],
        "winrar" => &["a", "-r", "-y", "{dest}", "{sources}"],
        _ => return None,
    };
    Some(values.iter().map(|value| (*value).to_string()).collect())
}

fn expand_compression_arguments(
    tool: &str,
    sources: &[String],
    destination: &str,
    configured: Option<&[String]>,
) -> Result<Vec<String>, String> {
    let templates = configured
        .filter(|values| !values.is_empty())
        .map(|values| values.to_vec())
        .or_else(|| default_compression_arguments(tool))
        .ok_or_else(|| format!("Unknown compression tool: {tool}"))?;
    let mut saw_destination = false;
    let mut saw_sources = false;
    let mut args = Vec::new();
    for template in templates {
        if template == "{sources}" {
            saw_sources = true;
            args.extend(sources.iter().cloned());
            continue;
        }
        if template.contains("{sources}") {
            return Err(
                "{sources} must be on its own line because it expands to multiple arguments"
                    .to_string(),
            );
        }
        if template.contains("{dest}") {
            saw_destination = true;
        }
        args.push(template.replace("{dest}", destination));
    }
    if !saw_destination {
        return Err("Compression arguments must contain {dest}".to_string());
    }
    if !saw_sources {
        return Err("Compression arguments must contain {sources} on its own line".to_string());
    }
    Ok(args)
}

fn resolve_compression_executable(tool: &str, configured: Option<&str>) -> Result<PathBuf, String> {
    if let Some(value) = configured.map(str::trim).filter(|value| !value.is_empty()) {
        let candidate = PathBuf::from(value.trim_matches('"'));
        if candidate.is_file() {
            return Ok(candidate);
        }
        return Err(format!(
            "Configured {} executable does not exist: {}",
            compression_tool_name(tool),
            candidate.display()
        ));
    }

    #[cfg(target_os = "macos")]
    {
        return if tool == "7zip" {
            crate::macos::executable("7zz")
                .or_else(|| crate::macos::executable("7z"))
                .ok_or_else(|| {
                    "Install 7-Zip (brew install sevenzip) or configure its executable in Settings"
                        .into()
                })
        } else {
            Err(format!("{tool} is not supported on macOS"))
        };
    }
    let mut candidates = Vec::new();
    let (names, relative_paths): (&[&str], &[&str]) = match tool {
        "7zip" => (&["7z.exe"], &[r"7-Zip\7z.exe"]),
        "bandizip" => (
            &["bz.exe", "Bandizip.exe"],
            &[r"Bandizip\bz.exe", r"Bandizip\Bandizip.exe"],
        ),
        "winrar" => (
            &["Rar.exe", "WinRAR.exe"],
            &[r"WinRAR\Rar.exe", r"WinRAR\WinRAR.exe"],
        ),
        _ => return Err(format!("Unknown compression tool: {tool}")),
    };
    for variable in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(variable) {
            for relative in relative_paths {
                candidates.push(PathBuf::from(&root).join(relative));
            }
        }
    }
    candidates.extend(windows_app_path_candidates(names));
    for name in names {
        if let Some(path) = which(name) {
            candidates.push(path);
        }
    }
    candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            format!(
                "{} was not found. Configure the executable path in Settings > Files & layout.",
                compression_tool_name(tool)
            )
        })
}

fn compression_tool_name(tool: &str) -> &str {
    match tool {
        "7zip" => "7-Zip",
        "bandizip" => "Bandizip",
        "winrar" => "WinRAR",
        _ => tool,
    }
}

#[cfg(target_os = "windows")]
fn windows_app_path_candidates(names: &[&str]) -> Vec<PathBuf> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let mut candidates = Vec::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let root = RegKey::predef(root);
        for name in names {
            for key_path in [
                format!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{name}"),
                format!(r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\{name}"),
            ] {
                let Ok(key) = root.open_subkey(key_path) else {
                    continue;
                };
                let Ok(value) = key.get_value::<String, _>("") else {
                    continue;
                };
                if let Some(path) = executable_from_command_value(&value) {
                    candidates.push(path);
                } else {
                    candidates.push(PathBuf::from(value.trim_matches('"')));
                }
            }
        }
    }
    candidates
}

#[cfg(not(target_os = "windows"))]
fn windows_app_path_candidates(_names: &[&str]) -> Vec<PathBuf> {
    Vec::new()
}

fn run_compression_command(tool: &str, executable: &Path, args: &[String]) -> Result<(), String> {
    let mut command = std::process::Command::new(executable);
    command.args(args);
    #[cfg(target_os = "windows")]
    command.creation_flags(0x08000000);
    let output = command.output().map_err(|error| {
        format!(
            "Failed to start {} ({}): {error}",
            compression_tool_name(tool),
            executable.display()
        )
    })?;
    if output.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let detail = if !stderr.is_empty() { stderr } else { stdout };
    Err(if detail.is_empty() {
        format!(
            "{} exited with status {} (executable: {})",
            compression_tool_name(tool),
            output.status,
            executable.display()
        )
    } else {
        format!(
            "{} exited with status {}: {}",
            compression_tool_name(tool),
            output.status,
            detail
        )
    })
}

#[cfg(test)]
mod compression_tests {
    use super::*;

    #[test]
    fn bandizip_defaults_expand_to_one_argument_per_source() {
        let sources = vec![
            r"C:\Input folder\one.txt".to_string(),
            r"C:\Input folder\two.txt".to_string(),
        ];
        let args = expand_compression_arguments(
            "bandizip",
            &sources,
            r"C:\Output folder\archive.zip",
            None,
        )
        .expect("expand Bandizip defaults");
        assert_eq!(
            args,
            vec![
                "c",
                "-y",
                "-r",
                r"C:\Output folder\archive.zip",
                r"C:\Input folder\one.txt",
                r"C:\Input folder\two.txt",
            ]
        );
    }

    #[test]
    fn custom_compression_arguments_expand_placeholders_without_shell_quoting() {
        let templates = vec![
            "a".to_string(),
            "-mx=9".to_string(),
            "-o:{dest}".to_string(),
            "{sources}".to_string(),
        ];
        let args = expand_compression_arguments(
            "7zip",
            &[r"C:\source with spaces".to_string()],
            r"D:\archive.7z",
            Some(&templates),
        )
        .expect("expand custom arguments");
        assert_eq!(
            args,
            vec!["a", "-mx=9", r"-o:D:\archive.7z", r"C:\source with spaces",]
        );
    }

    #[test]
    fn sources_placeholder_must_be_an_independent_argument() {
        let templates = vec![
            "c".to_string(),
            "{dest}".to_string(),
            "--inputs={sources}".to_string(),
        ];
        let error = expand_compression_arguments(
            "bandizip",
            &[r"C:\one.txt".to_string()],
            r"C:\out.zip",
            Some(&templates),
        )
        .expect_err("embedded sources placeholder should be rejected");
        assert!(error.contains("own line"));
    }

    #[test]
    #[ignore = "requires installed Bandizip; run explicitly with --ignored"]
    fn installed_bandizip_can_create_an_archive_with_the_default_template() {
        let executable = resolve_compression_executable("bandizip", None)
            .expect("Install Bandizip before running this integration test");
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "rhfiles-bandizip-smoke-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).expect("create Bandizip test directory");
        let source = directory.join("source file.txt");
        let destination = directory.join("result.zip");
        std::fs::write(&source, "RHFiles Bandizip probe").expect("write Bandizip source");
        let args = expand_compression_arguments(
            "bandizip",
            &[source.to_string_lossy().into_owned()],
            &destination.to_string_lossy(),
            None,
        )
        .expect("expand Bandizip command");
        let result = run_compression_command("bandizip", &executable, &args);
        assert!(result.is_ok(), "Bandizip command failed: {result:?}");
        assert!(destination.is_file(), "Bandizip did not create the archive");
        let _ = std::fs::remove_dir_all(directory);
    }
}

rhfiles_desktop_contract::provider!("desktop-system", |task, op, input| {
    match op {
        "open_file" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(open_file(path)?)).map_err(|e| e.to_string())
        }
        "open_in_windows_explorer" => {
            let (path, is_directory): (String, Option<bool>) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(open_in_windows_explorer(path, is_directory)?))
                .map_err(|e| e.to_string())
        }
        "show_properties" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(show_properties(path)?)).map_err(|e| e.to_string())
        }
        "read_file_preview" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(read_file_preview(path)?)).map_err(|e| e.to_string())
        }
        "get_file_icon" => {
            let (path, size): (String, u32) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(get_file_icon(path, size)?)).map_err(|e| e.to_string())
        }
        "get_new_file_templates" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(get_new_file_templates()?)).map_err(|e| e.to_string())
        }
        "create_new_file" => {
            let (parent, template, name): (String, String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(create_new_file(parent, template, name)?))
                .map_err(|e| e.to_string())
        }
        "get_file_association" => {
            let (extension,): (String,) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(get_file_association(extension)?)).map_err(|e| e.to_string())
        }
        "run_as_admin" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(run_as_admin(path)?)).map_err(|e| e.to_string())
        }
        "empty_recycle_bin" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(empty_recycle_bin()?)).map_err(|e| e.to_string())
        }
        "rotate_image" => {
            let (path, degrees): (String, i32) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(rotate_image(path, degrees)?)).map_err(|e| e.to_string())
        }
        "read_shortcut" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(read_shortcut(path)?)).map_err(|e| e.to_string())
        }
        "detect_ides" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(detect_ides())).map_err(|e| e.to_string())
        }
        "open_in_ide" => {
            let (ide_cmd, path): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(open_in_ide(ide_cmd, path)?)).map_err(|e| e.to_string())
        }
        "install_font" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(install_font(path)?)).map_err(|e| e.to_string())
        }
        "set_wallpaper" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(set_wallpaper(path)?)).map_err(|e| e.to_string())
        }
        "set_file_readonly" => {
            let (path, readonly): (String, bool) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(set_file_readonly(path, readonly)?)).map_err(|e| e.to_string())
        }
        "list_ads" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(list_ads(path)?)).map_err(|e| e.to_string())
        }
        "delete_ads" => {
            let (path, stream): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(delete_ads(path, stream)?)).map_err(|e| e.to_string())
        }
        "read_ads" => {
            let (path, stream): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(read_ads(path, stream)?)).map_err(|e| e.to_string())
        }
        "unblock_file" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(unblock_file(path)?)).map_err(|e| e.to_string())
        }
        "quicklook" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(quicklook(path)?)).map_err(|e| e.to_string())
        }
        "rtf_to_html" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(rtf_to_html(path)?)).map_err(|e| e.to_string())
        }
        "docx_to_text" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(docx_to_text(path)?)).map_err(|e| e.to_string())
        }
        "format_drive" => {
            let (drive, label, fs, quick): (String, String, String, bool) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(format_drive(drive, label, fs, quick)?)).map_err(|e| e.to_string())
        }
        "install_certificate" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(install_certificate(path)?)).map_err(|e| e.to_string())
        }
        "set_compat_mode" => {
            let (path, mode): (String, String) =
                serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(set_compat_mode(path, mode)?)).map_err(|e| e.to_string())
        }
        "get_compat_mode" => {
            let (path,): (String,) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(get_compat_mode(path)?)).map_err(|e| e.to_string())
        }
        "list_i18n_files" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(list_i18n_files(task)?)).map_err(|e| e.to_string())
        }
        "list_mtp_devices" => {
            let (): () = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(list_mtp_devices()?)).map_err(|e| e.to_string())
        }
        "compress_with" => {
            let (sources, dest, tool, executable, arguments): (
                Vec<String>,
                String,
                String,
                Option<String>,
                Option<Vec<String>>,
            ) = serde_json::from_slice(input).map_err(|e| e.to_string())?;
            serde_json::to_vec(&(compress_with(sources, dest, tool, executable, arguments)?))
                .map_err(|e| e.to_string())
        }
        _ => Err(format!("Unsupported desktop-system operation: {op}")),
    }
});

#[cfg(windows)]
fn executable_from_command_value(value: &str) -> Option<std::path::PathBuf> {
    let value = value.trim();
    if let Some(quoted) = value.strip_prefix('"') {
        let end = quoted.find('"')?;
        return Some(std::path::PathBuf::from(&quoted[..end]));
    }
    let lower = value.to_ascii_lowercase();
    let end = lower.find(".exe")? + 4;
    Some(std::path::PathBuf::from(value[..end].trim()))
}
