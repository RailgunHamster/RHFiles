use crate::types::*;
use rhfiles_core::enumerator;


use std::path::{Path, PathBuf};
use tauri::{Emitter, Listener};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

static PLUGIN: crate::business::Provider = crate::business::Provider::new("desktop-system", "rhfiles_desktop_system");
pub(crate) use rhfiles_desktop_contract::text::is_probably_text_content;
fn find_dust_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    if let Some(dir) = rhfiles_plugin_updates::host::runtime_directory("dust") {
        return Some(dir.join("dust.exe"));
    }
    #[cfg(target_os = "macos")]
    return crate::macos::executable("dust");
    let mut candidates = Vec::new();
    if let Ok(current_exe) = std::env::current_exe()
        && let Some(exe_dir) = current_exe.parent()
    {
        candidates.push(exe_dir.join("dust.exe"));
        candidates.push(exe_dir.join("resources").join("dust.exe"));
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("thirdparty")
            .join("dust.exe"),
    );
    if let Some(on_path) = which("dust.exe").or_else(|| which("dust")) {
        candidates.push(on_path);
    }
    candidates.into_iter().find(|path| path.is_file())
}

#[tauri::command(async)]
pub fn analyze_disk_usage(
    path: String,
    depth: u8,
    max_entries: u16,
) -> Result<serde_json::Value, String> {
    let target = PathBuf::from(&path);
    if !target.is_dir() {
        return Err(format!("Not a folder: {path}"));
    }
    let dust =
        find_dust_executable().ok_or_else(|| if cfg!(target_os = "macos") {
            "dust was not found. Install it with: brew install dust".to_string()
        } else { "Bundled dust.exe was not found".to_string() })?;
    let depth = depth.clamp(1, 4).to_string();
    let max_entries = max_entries.clamp(20, 500).to_string();
    let mut command = std::process::Command::new(dust);
    command
        .args(["-j", "-P", "-d", &depth, "-n", &max_entries])
        .arg(&target);
    #[cfg(target_os = "windows")]
    command.creation_flags(0x08000000u32);
    let output = command.output().map_err(|error| error.to_string())?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if error.is_empty() {
            format!("dust exited with status {}", output.status)
        } else {
            error
        });
    }
    let mut result: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("Invalid dust JSON: {error}"))?;
    annotate_dust_nodes(&mut result);
    Ok(result)
}

fn annotate_dust_nodes(value: &mut serde_json::Value) {
    if let Some(object) = value.as_object_mut() {
        let is_dir = object
            .get("name")
            .and_then(serde_json::Value::as_str)
            .map(PathBuf::from)
            .is_some_and(|path| path.is_dir());
        object.insert("is_dir".to_string(), serde_json::Value::Bool(is_dir));
        if let Some(children) = object
            .get_mut("children")
            .and_then(serde_json::Value::as_array_mut)
        {
            children.iter_mut().for_each(annotate_dust_nodes);
        }
    }
}

#[cfg(all(test, windows))]
mod dust_tests {
    use super::*;

    #[test]
    fn bundled_dust_returns_json_for_a_small_folder() {
        let result = analyze_disk_usage(env!("CARGO_MANIFEST_DIR").to_string(), 1, 20)
            .expect("bundled dust should analyze the Tauri source folder");
        assert!(
            result
                .get("name")
                .and_then(|value| value.as_str())
                .is_some()
        );
        assert!(result.get("size").is_some());
    }
}

fn is_video_thumbnail_candidate(path: &std::path::Path) -> bool {
    const VIDEO_EXTENSIONS: &[&str] = &[
        "mp4", "mkv", "avi", "webm", "mov", "wmv", "m4v", "flv", "mpg", "mpeg", "ts", "m2ts",
        "3gp", "rmvb", "vob",
    ];
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| VIDEO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[tauri::command(async)]
pub fn get_thumbnail(
    path: String,
    size: u32,
    app: tauri::AppHandle,
    configured_ffmpeg_path: Option<String>,
) -> Result<String, String> {
    let file = PathBuf::from(&path);
    // Videos have no image data to decode, so a frame is rendered with the
    // bundled FFmpeg (the `thumbnail` filter skips black lead-in frames).
    if is_video_thumbnail_candidate(&file)
        && let Ok(frame) = crate::media::generate_video_thumbnail(
            &app,
            configured_ffmpeg_path.as_deref(),
            &file,
            size,
        )
    {
        return Ok(frame);
    }
    enumerator::generate_thumbnail(&file, size)
}

#[tauri::command]
pub fn log_error(
    message: String,
    source: Option<String>,
    stack: Option<String>,
) -> Result<(), String> {
    let timestamp = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let entry = format!(
        "[{}] {} (source: {})\n{}",
        timestamp,
        message,
        source.unwrap_or_default(),
        stack.unwrap_or_default()
    );
    let log_dir = crate::profile::data_dir()?.join("logs");
    std::fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
    let log_path = log_dir.join(format!(
        "error-{}.log",
        chrono::Local::now().format("%Y-%m-%d")
    ));
    use std::io::Write;
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .and_then(|mut f| writeln!(f, "{}", entry))
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_error_logs() -> Result<Vec<String>, String> {
    let log_dir = crate::profile::data_dir()?.join("logs");
    if !log_dir.exists() {
        return Ok(Vec::new());
    }
    let mut logs = Vec::new();
    for entry in std::fs::read_dir(&log_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if let Some(name) = path.to_str() {
            if name.ends_with(".log") {
                if let Ok(content) = std::fs::read_to_string(&path) {
                    logs.push(content);
                }
            }
        }
    }
    Ok(logs)
}

#[tauri::command]
pub async fn run_gui_tests(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    use std::sync::mpsc;
    let (tx, rx): (mpsc::Sender<String>, mpsc::Receiver<String>) = mpsc::channel();
    let tx = std::sync::Mutex::new(Some(tx));

    let listener = app.listen("test-results", move |event| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let payload = event.payload().to_string();
            let _ = tx.send(payload);
        }
    });

    app.emit("run-tests", ()).map_err(|e| e.to_string())?;

    let result = rx.recv_timeout(std::time::Duration::from_secs(60));
    app.unlisten(listener);

    match result {
        Ok(json_str) => {
            let val: serde_json::Value = serde_json::from_str(&json_str).unwrap_or_else(
                |_| serde_json::json!({ "error": "Failed to parse test results", "raw": json_str }),
            );
            Ok(val)
        }
        Err(_) => Ok(serde_json::json!({ "error": "Test runner timed out after 60s" })),
    }
}

#[tauri::command]
pub fn write_test_results(results: String) -> Result<(), String> {
    let tmp = std::env::var("TEMP").unwrap_or_else(|_| ".".to_string());
    let path = std::path::PathBuf::from(tmp).join("rhfiles-test-results.json");
    std::fs::write(&path, &results).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn open_with_program(path: String, program: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return crate::macos::open_with(Path::new(&path), &program);
    #[cfg(target_os = "windows")]
    use std::os::windows::process::CommandExt;
    let dir = bounded_program_directory(&path)?.to_string_lossy().into_owned();

    match program.as_str() {
        "vscode" => {
            let exe = find_vscode_executable().ok_or_else(|| {
                "Visual Studio Code was not found. Install VS Code or enable its command-line launcher."
                    .to_string()
            })?;
            #[cfg(target_os = "windows")]
            {
                let mut command = std::process::Command::new(&exe);
                command.arg(&path).creation_flags(0);
                if let Some(directory) = enumerator::webdav_launch_directory(Path::new(&path)) {
                    command.current_dir(directory);
                }
                command.spawn().map_err(|e| e.to_string())?;
            }
            #[cfg(not(target_os = "windows"))]
            {
                std::process::Command::new(&exe)
                    .arg(&path)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
        }
        "visual_studio" => {
            let vswhere = std::path::PathBuf::from(
                "C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe",
            );
            let devenv = if vswhere.exists() {
                let mut command = std::process::Command::new(&vswhere);
                command.args(["-latest", "-property", "installationPath"]);
                #[cfg(target_os = "windows")]
                command.creation_flags(0x08000000);
                command.output().ok().and_then(|o| {
                    let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
                    if s.is_empty() {
                        None
                    } else {
                        Some(
                            std::path::PathBuf::from(s)
                                .join("Common7")
                                .join("IDE")
                                .join("devenv.exe"),
                        )
                    }
                })
            } else {
                None
            };
            let exe = devenv.unwrap_or_else(|| std::path::PathBuf::from("devenv"));
            #[cfg(target_os = "windows")]
            {
                let mut command = std::process::Command::new(&exe);
                command.arg(&path).creation_flags(0);
                if let Some(directory) = enumerator::webdav_launch_directory(Path::new(&path)) {
                    command.current_dir(directory);
                }
                command.spawn().map_err(|e| e.to_string())?;
            }
            #[cfg(not(target_os = "windows"))]
            {
                std::process::Command::new(&exe)
                    .arg(&path)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
        }
        "cmd" => {
            let command = format!("pushd \"{}\"", dir);
            std::process::Command::new("cmd")
                .args(["/d", "/k", &command])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        "powershell" => {
            let exe = powershell_executable();
            let command = format!("Set-Location -LiteralPath '{}'", dir.replace('\'', "''"));
            std::process::Command::new(&exe)
                .args(["-NoLogo", "-NoExit", "-Command", &command])
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        "powershell_script" => {
            rhfiles_core::enumerator::run_powershell_script(std::path::Path::new(&path), false)?;
        }
        "powershell_keep_open" => {
            rhfiles_core::enumerator::run_powershell_script(std::path::Path::new(&path), true)?;
        }
        "git_bash" => {
            let exe = find_git_bash_executable().ok_or_else(|| {
                "Git Bash was not found. Install Git for Windows or configure its path in PATH."
                    .to_string()
            })?;
            std::process::Command::new(&exe)
                .arg(git_bash_directory_argument(&dir))
                .spawn()
                .map_err(|e| e.to_string())?;
        }
        "verso" | "verso_files" => {
            rhfiles_core::enumerator::open_in_verso(std::path::Path::new(&path), Some("files"))?;
        }
        "verso_changes" => {
            rhfiles_core::enumerator::open_in_verso(std::path::Path::new(&path), Some("changes"))?;
        }
        "verso_history" => {
            rhfiles_core::enumerator::open_in_verso(std::path::Path::new(&path), Some("history"))?;
        }
        "vlc" => {
            let fallback = std::path::PathBuf::from("C:\\Program Files\\VideoLAN\\VLC\\vlc.exe");
            let exe = if fallback.exists() {
                fallback
            } else {
                which("vlc").unwrap_or_else(|| std::path::PathBuf::from("vlc"))
            };
            #[cfg(target_os = "windows")]
            {
                let mut command = std::process::Command::new(&exe);
                command.arg(&path).creation_flags(0x08000000);
                if let Some(directory) = enumerator::webdav_launch_directory(Path::new(&path)) {
                    command.current_dir(directory);
                }
                command.spawn().map_err(|e| e.to_string())?;
            }
            #[cfg(not(target_os = "windows"))]
            {
                std::process::Command::new(&exe)
                    .arg(&path)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
        }
        "vlc_folder" => {
            let fallback = std::path::PathBuf::from("C:\\Program Files\\VideoLAN\\VLC\\vlc.exe");
            let exe = if fallback.exists() {
                fallback
            } else {
                which("vlc").unwrap_or_else(|| std::path::PathBuf::from("vlc"))
            };
            #[cfg(target_os = "windows")]
            {
                std::process::Command::new(&exe)
                    .args(["--recursive=expand", &format!("{}\\", path)])
                    .creation_flags(0x08000000)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            #[cfg(not(target_os = "windows"))]
            {
                std::process::Command::new(&exe)
                    .args(["--recursive=expand", &format!("{}/", path)])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
        }
        "potplayer" => {
            let exe64 =
                std::path::PathBuf::from("C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe");
            let exe32 = std::path::PathBuf::from(
                "C:\\Program Files (x86)\\DAUM\\PotPlayer\\PotPlayerMini.exe",
            );
            let exe = if exe64.exists() { exe64 } else { exe32 };
            #[cfg(target_os = "windows")]
            {
                let mut command = std::process::Command::new(&exe);
                command.arg(&path).creation_flags(0x08000000);
                if let Some(directory) = enumerator::webdav_launch_directory(Path::new(&path)) {
                    command.current_dir(directory);
                }
                command.spawn().map_err(|e| e.to_string())?;
            }
            #[cfg(not(target_os = "windows"))]
            {
                std::process::Command::new(&exe)
                    .arg(&path)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
        }
        _ => return Err(format!("Unknown program: {}", program)),
    }
    Ok(())
}

fn terminal_working_directory(path: &Path) -> PathBuf {
    if path.is_dir() {
        path.to_path_buf()
    } else {
        path.parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(path)
            .to_path_buf()
    }
}
fn bounded_program_directory(path:&str)->Result<PathBuf,String>{
    let p=PathBuf::from(path);
    #[cfg(windows)]
    if let Some(result)=crate::network_io::remote::<serde_json::Value>(path,crate::network_io::Request::FileInfo(path.into())){
        let detail=result?;return Ok(if detail["is_dir"]==true{p.clone()}else{p.parent().unwrap_or(&p).to_path_buf()});
    }
    Ok(terminal_working_directory(&p))
}

fn git_bash_directory_argument(directory: &str) -> String {
    format!("--cd={directory}")
}

#[cfg(target_os = "windows")]
fn git_for_windows_registry_candidates() -> Vec<PathBuf> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let mut candidates = Vec::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let root = RegKey::predef(root);
        for key_path in [
            r"SOFTWARE\GitForWindows",
            r"SOFTWARE\WOW6432Node\GitForWindows",
        ] {
            let Ok(key) = root.open_subkey(key_path) else {
                continue;
            };
            let Ok(install_path) = key.get_value::<String, _>("InstallPath") else {
                continue;
            };
            candidates.push(PathBuf::from(install_path).join("git-bash.exe"));
        }
    }
    candidates
}

#[cfg(not(target_os = "windows"))]
fn git_for_windows_registry_candidates() -> Vec<PathBuf> {
    Vec::new()
}

fn find_git_bash_executable() -> Option<PathBuf> {
    let mut candidates = git_for_windows_registry_candidates();
    for variable in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(variable) {
            candidates.push(PathBuf::from(root).join("Git").join("git-bash.exe"));
        }
    }
    candidates.push(PathBuf::from(r"C:\Program Files\Git\git-bash.exe"));
    candidates.push(PathBuf::from(r"C:\Program Files (x86)\Git\git-bash.exe"));
    if let Some(path) = which("git-bash.exe") {
        candidates.push(path);
    }

    let mut command = std::process::Command::new("git");
    command.arg("--exec-path");
    #[cfg(target_os = "windows")]
    command.creation_flags(0x08000000);
    if let Ok(output) = command.output()
        && output.status.success()
    {
        let exec_path = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim());
        candidates.extend(
            exec_path
                .ancestors()
                .map(|ancestor| ancestor.join("git-bash.exe")),
        );
    }

    candidates.into_iter().find(|candidate| candidate.is_file())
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

#[cfg(target_os = "windows")]
fn vscode_registry_candidates() -> Vec<std::path::PathBuf> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let mut candidates = Vec::new();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let root = RegKey::predef(root);
        for key_path in [
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Code.exe",
            r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Code - Insiders.exe",
            r"SOFTWARE\Classes\Applications\Code.exe\shell\open\command",
            r"SOFTWARE\Classes\Applications\Code - Insiders.exe\shell\open\command",
        ] {
            let Ok(key) = root.open_subkey(key_path) else {
                continue;
            };
            let Ok(value) = key.get_value::<String, _>("") else {
                continue;
            };
            if let Some(path) = executable_from_command_value(&value) {
                candidates.push(path);
            }
        }
    }
    candidates
}

#[cfg(not(target_os = "windows"))]
fn vscode_registry_candidates() -> Vec<std::path::PathBuf> {
    Vec::new()
}

fn find_vscode_executable() -> Option<std::path::PathBuf> {
    let mut candidates = Vec::new();
    let add_install_root = |candidates: &mut Vec<std::path::PathBuf>, variable: &str| {
        let Ok(root) = std::env::var(variable) else {
            return;
        };
        let root = std::path::PathBuf::from(root);
        candidates.push(root.join("Microsoft VS Code").join("Code.exe"));
        candidates.push(
            root.join("Microsoft VS Code Insiders")
                .join("Code - Insiders.exe"),
        );
    };

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let programs = std::path::PathBuf::from(local_app_data).join("Programs");
        candidates.push(programs.join("Microsoft VS Code").join("Code.exe"));
        candidates.push(
            programs
                .join("Microsoft VS Code Insiders")
                .join("Code - Insiders.exe"),
        );
    }
    add_install_root(&mut candidates, "ProgramFiles");
    add_install_root(&mut candidates, "ProgramW6432");
    add_install_root(&mut candidates, "ProgramFiles(x86)");
    candidates.extend(vscode_registry_candidates());

    for launcher_name in [
        "Code.exe",
        "code-insiders.exe",
        "code.cmd",
        "code-insiders.cmd",
    ] {
        let Some(launcher) = which(launcher_name) else {
            continue;
        };
        if launcher
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
        {
            candidates.push(launcher.clone());
        }
        if let Some(bin_dir) = launcher.parent()
            && let Some(install_dir) = bin_dir.parent()
        {
            candidates.push(install_dir.join("Code.exe"));
            candidates.push(install_dir.join("Code - Insiders.exe"));
        }
    }

    candidates.into_iter().find(|candidate| candidate.is_file())
}

#[cfg(test)]
mod program_discovery_tests {
    use super::*;

    #[test]
    fn extracts_quoted_executable_from_registry_command() {
        let parsed =
            executable_from_command_value(r#""C:\Program Files\Microsoft VS Code\Code.exe" "%1""#);
        assert_eq!(
            parsed,
            Some(std::path::PathBuf::from(
                r"C:\Program Files\Microsoft VS Code\Code.exe"
            ))
        );
    }

    #[test]
    fn extracts_unquoted_executable_without_arguments() {
        let parsed = executable_from_command_value(r"C:\Tools\Code.exe --reuse-window");
        assert_eq!(parsed, Some(std::path::PathBuf::from(r"C:\Tools\Code.exe")));
    }

    #[test]
    fn terminal_actions_on_a_file_use_its_containing_directory() {
        let path = std::path::Path::new(if cfg!(windows) { r"C:\Projects\demo\notes.txt" } else { "/Users/demo/Projects/notes.txt" });
        assert_eq!(
            terminal_working_directory(path),
            std::path::PathBuf::from(if cfg!(windows) { r"C:\Projects\demo" } else { "/Users/demo/Projects" })
        );
    }

    #[test]
    fn git_bash_receives_cd_and_directory_as_one_argument() {
        assert_eq!(
            git_bash_directory_argument(r"C:\Projects\demo folder"),
            r"--cd=C:\Projects\demo folder"
        );
    }
}

fn powershell_executable() -> std::path::PathBuf {
    static POWERSHELL_EXE: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

    POWERSHELL_EXE
        .get_or_init(|| {
            if let Some(program_files) = std::env::var_os("ProgramFiles") {
                let standard_path = std::path::PathBuf::from(program_files)
                    .join("PowerShell")
                    .join("7")
                    .join("pwsh.exe");
                if standard_path.is_file() {
                    return standard_path;
                }
            }
            which("pwsh").unwrap_or_else(|| std::path::PathBuf::from("powershell.exe"))
        })
        .clone()
}

#[tauri::command(async)]
pub fn open_terminal(path: String, terminal: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return enumerator::open_terminal(Path::new(&path), &terminal);
    match terminal.as_str() {
        "powershell" | "cmd" => open_with_program(path, terminal),
        _ => {
            let directory = bounded_program_directory(&path)?;
            enumerator::open_terminal(&directory, &terminal)
        }
    }
}

#[tauri::command(async)]
pub fn copy_file_path(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return rhfiles_core::macos::request(serde_json::json!({"action":"clipboard.text","text":path})).map(|_| ());
    let script = format!("Set-Clipboard -Value '{}'", path.replace('\'', "''"));
    let mut command = std::process::Command::new("powershell");
    command.args(["-NoProfile", "-Command", &script]);
    #[cfg(windows)]
    command.creation_flags(0x08000000u32);
    let status = command.status()
        .map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(format!(
            "PowerShell clipboard command exited with status {status}"
        ));
    }
    Ok(())
}

#[tauri::command(async)]
pub fn show_open_with_dialog(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { let app = rhfiles_core::macos::request(serde_json::json!({"action":"open-with","path":path}))?;
      return match app.as_str() { Some(app) => crate::macos::open_with(std::path::Path::new(&path),app), None => Ok(()) }; }
    std::process::Command::new("rundll32.exe")
        .args(["shell32.dll,OpenAs_RunDLL", &path])
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn is_cancelled_share_status(code: u32, message: &str) -> bool {
    matches!(
        code,
        0x8000_4004 | // E_ABORT
        0x8007_04C7 | // HRESULT_FROM_WIN32(ERROR_CANCELLED)
        0x8001_0108 | // RPC_E_DISCONNECTED
        0x8001_0111 | // RPC_E_CALL_CANCELED
        0x8000_000B
    ) || {
        let lower = message.to_ascii_lowercase();
        lower.contains("cancel") || lower.contains("abort") || lower.contains("user dismissed")
    }
}

fn validate_share_paths(paths: &[String]) -> Result<Vec<(PathBuf, bool)>, String> {
    if paths.is_empty() {
        return Err("No files or folders were selected for sharing".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    let mut items = Vec::with_capacity(paths.len());
    for value in paths {
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        let path = PathBuf::from(value);
        let key = value.replace('/', "\\").to_lowercase();
        if !seen.insert(key) {
            continue;
        }
        let metadata = std::fs::metadata(&path)
            .map_err(|error| format!("Cannot share {}: {error}", path.display()))?;
        items.push((path, metadata.is_dir()));
    }
    if items.is_empty() {
        return Err("No valid files or folders were selected for sharing".to_string());
    }
    Ok(items)
}

#[cfg(target_os = "windows")]
fn pump_sta_messages(deadline: std::time::Instant) {
    use std::time::Duration;
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage,
    };
    let mut message = MSG::default();
    while unsafe { PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() } {
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    if std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(target_os = "windows")]
fn wait_with_message_pump<T>(
    receiver: &std::sync::mpsc::Receiver<T>,
    timeout: std::time::Duration,
) -> Result<T, String> {
    use std::sync::mpsc::TryRecvError;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match receiver.try_recv() {
            Ok(value) => return Ok(value),
            Err(TryRecvError::Disconnected) => {
                return Err("the share worker stopped unexpectedly".to_string())
            }
            Err(TryRecvError::Empty) => {}
        }
        if std::time::Instant::now() >= deadline {
            return Err("timed out waiting on channel".to_string());
        }
        // WinRT event handlers registered on an STA thread are delivered
        // through its message queue; without this pump the DataRequested
        // callback never arrives and the share sheet dies on a timeout.
        pump_sta_messages(deadline);
    }
}

#[cfg(target_os = "windows")]
fn show_windows_share_ui(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    use std::sync::mpsc;
    use std::time::Duration;
    use windows::ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager};
    use windows::Foundation::TypedEventHandler;
    use windows::Storage::{IStorageItem, StorageFile, StorageFolder};
    use windows::Win32::System::WinRT::{
        RO_INIT_SINGLETHREADED, RoGetActivationFactory, RoInitialize,
    };
    use windows::Win32::UI::Shell::IDataTransferManagerInterop;
    use windows::core::{HSTRING, Interface};
    use windows_collections::IIterable;

    let items = validate_share_paths(&paths)?;
    let tauri_hwnd = window
        .hwnd()
        .map_err(|error| format!("Could not obtain the RHFiles window handle: {error}"))?;
    // Tauri currently exposes HWND through windows 0.61 while RHFiles uses
    // windows 0.62 directly. Re-wrap the same native pointer at the boundary.
    let hwnd = windows::Win32::Foundation::HWND(tauri_hwnd.0);

    // Run the whole flow on a dedicated thread: WinRT share events require a
    // single-threaded apartment with a pumped message loop, and threads from
    // the async pool may already carry an incompatible COM apartment. The
    // window handle travels as a plain integer because raw pointers are not
    // sendable across threads.
    let hwnd_value = hwnd.0 as usize;
    let (result_tx, result_rx) = mpsc::channel::<Result<(), String>>();
    let worker = std::thread::Builder::new()
        .name("rhfiles-windows-share".to_string())
        .spawn(move || {
            let hwnd = windows::Win32::Foundation::HWND(hwnd_value as *mut core::ffi::c_void);
            let outcome = (|| -> Result<(), String> {
                // A fresh thread guarantees the STA request succeeds instead of
                // silently degrading to an apartment that cannot receive events.
                unsafe { RoInitialize(RO_INIT_SINGLETHREADED) }
                    .map_err(|error| format!("Windows sharing is unavailable: {error}"))?;
                let class =
                    HSTRING::from("Windows.ApplicationModel.DataTransfer.DataTransferManager");
                let interop: IDataTransferManagerInterop = unsafe { RoGetActivationFactory(&class) }
                    .map_err(|error| format!("Windows sharing is unavailable: {error}"))?;
                let manager: DataTransferManager = unsafe { interop.GetForWindow(hwnd) }
                    .map_err(|error| format!("Windows sharing is unavailable for this window: {error}"))?;

                let (setup_tx, setup_rx) = mpsc::channel::<Result<(), String>>();
                let (complete_tx, complete_rx) = mpsc::channel::<bool>();
                let title = if items.len() == 1 {
                    items[0]
                        .0
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_else(|| "RHFiles".to_string())
                } else {
                    format!("{} items from RHFiles", items.len())
                };

                let handler: TypedEventHandler<DataTransferManager, DataRequestedEventArgs> =
                    TypedEventHandler::new(
                        move |_, args: windows::core::Ref<'_, DataRequestedEventArgs>| {
                            let result = (|| -> windows::core::Result<()> {
                                let Some(args) = args.as_ref() else {
                                    return Ok(());
                                };
                                let data = args.Request()?.Data()?;
                                let properties = data.Properties()?;
                                let title = HSTRING::from(&title);
                                properties.SetTitle(&title)?;
                                properties.SetDescription(&HSTRING::from("Shared from RHFiles"))?;

                                let mut storage_items = Vec::with_capacity(items.len());
                                for (path, is_directory) in &items {
                                    let path = HSTRING::from(path.to_string_lossy().as_ref());
                                    let item = if *is_directory {
                                        StorageFolder::GetFolderFromPathAsync(&path)?
                                            .join()?
                                            .cast::<IStorageItem>()?
                                    } else {
                                        StorageFile::GetFileFromPathAsync(&path)?
                                            .join()?
                                            .cast::<IStorageItem>()?
                                    };
                                    storage_items.push(Some(item));
                                }
                                let storage_items: IIterable<IStorageItem> = storage_items.into();
                                data.SetStorageItemsReadOnly(&storage_items)?;

                                let completed = complete_tx.clone();
                                data.ShareCompleted(&TypedEventHandler::new(move |_, _| {
                                    let _ = completed.send(true);
                                    Ok(())
                                }))?;
                                let cancelled = complete_tx.clone();
                                data.ShareCanceled(&TypedEventHandler::new(move |_, _| {
                                    let _ = cancelled.send(false);
                                    Ok(())
                                }))?;
                                Ok(())
                            })();
                            let _ = setup_tx.send(result.map_err(|error| error.to_string()));
                            Ok(())
                        },
                    );
                let token = manager
                    .DataRequested(&handler)
                    .map_err(|error| format!("Could not prepare the Windows share data: {error}"))?;
                if let Err(error) = unsafe { interop.ShowShareUIForWindow(hwnd) } {
                    let _ = manager.RemoveDataRequested(token);
                    if is_cancelled_share_status(error.code().0 as u32, &error.to_string()) {
                        return Ok(());
                    }
                    return Err(format!("Could not open the Windows share panel: {error}"));
                }

                let setup = match wait_with_message_pump(&setup_rx, Duration::from_secs(15)) {
                    Ok(setup) => setup,
                    Err(error) => {
                        let _ = manager.RemoveDataRequested(token);
                        if is_cancelled_share_status(0, &error) {
                            return Ok(());
                        }
                        return Err(format!("Windows did not request the share data: {error}"));
                    }
                };
                if let Err(error) = setup {
                    let _ = manager.RemoveDataRequested(token);
                    if is_cancelled_share_status(0, &error) {
                        return Ok(());
                    }
                    return Err(format!(
                        "Could not prepare the selected items for sharing: {error}"
                    ));
                }
                // Keep DataTransferManager and its event handler alive while the
                // system UI owns the operation. Closing the share sheet is a
                // normal, successful exit.
                let _ = wait_with_message_pump(&complete_rx, Duration::from_secs(300));
                let _ = manager.RemoveDataRequested(token);
                Ok(())
            })();
            let _ = result_tx.send(outcome);
        })
        .map_err(|error| format!("Could not start the Windows share worker: {error}"))?;
    let worker_handle = worker;
    let join_result = worker_handle
        .join()
        .map_err(|_| "the share worker stopped unexpectedly".to_string());
    join_result?;
    result_rx
        .recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|error| format!("the share worker did not report back: {error}"))?
}

#[tauri::command]
pub async fn share_files(window: tauri::WebviewWindow, paths: Vec<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    { let _ = window; return rhfiles_core::macos::request(serde_json::json!({"action":"share","paths":paths})).map(|_| ()); }
    #[cfg(target_os = "windows")]
    {
        tauri::async_runtime::spawn_blocking(move || show_windows_share_ui(window, paths))
            .await
            .map_err(|error| format!("Windows sharing task failed: {error}"))?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        let _ = paths;
        Err("The Windows share panel is only available on Windows".to_string())
    }
}

#[cfg(test)]
mod share_tests {
    use super::*;

    #[test]
    fn share_path_validation_keeps_files_and_folders_and_removes_duplicates() {
        let unique = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock after Unix epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "rhfiles-share-validation-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).expect("create share test directory");
        let file = directory.join("share.txt");
        std::fs::write(&file, "share").expect("write share test file");
        let values = vec![
            file.to_string_lossy().into_owned(),
            directory.to_string_lossy().into_owned(),
            file.to_string_lossy().into_owned(),
        ];
        let items = validate_share_paths(&values).expect("validate share paths");
        assert_eq!(items.len(), 2);
        assert!(!items[0].1);
        assert!(items[1].1);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn share_path_validation_reports_missing_items() {
        let path = std::env::temp_dir().join("rhfiles-share-item-that-does-not-exist");
        let error = validate_share_paths(&[path.to_string_lossy().into_owned()])
            .expect_err("missing share path should fail");
        assert!(error.contains("Cannot share"));
    }

    #[test]
    fn share_cancel_status_is_not_a_failure() {
        assert!(is_cancelled_share_status(0x8007_04C7, ""));
        assert!(is_cancelled_share_status(0, "The operation was canceled"));
        assert!(!is_cancelled_share_status(0, "Cannot share C:\\missing.txt"));
    }
}

#[tauri::command(async)]
pub fn open_file(path: String)-> Result<(),String> {
    PLUGIN.call("open_file",(path,))
}

#[tauri::command(async)]
pub fn open_in_windows_explorer(path: String, is_directory: Option<bool>)-> Result<(),String> {
    PLUGIN.call("open_in_windows_explorer",(path, is_directory,))
}

#[tauri::command(async)]
pub fn show_properties(path: String)-> Result<(),String> {
    PLUGIN.call("show_properties",(path,))
}

#[tauri::command(async)]
pub fn read_file_preview(path: String)-> Result<FilePreview,String> {
    PLUGIN.call("read_file_preview",(path,))
}

#[tauri::command(async)]
pub fn get_file_icon(path: String, size: u32)-> Result<String,String> {
    PLUGIN.call("get_file_icon",(path, size,))
}

#[tauri::command(async)]
pub fn get_new_file_templates()-> Result<serde_json::Value,String> {
    PLUGIN.call("get_new_file_templates",())
}

#[tauri::command(async)]
pub fn create_new_file(parent: String, template: String, name: String)-> Result<(),String> {
    PLUGIN.call("create_new_file",(parent, template, name,))
}

#[tauri::command(async)]
pub fn get_file_association(extension: String)-> Result<String,String> {
    PLUGIN.call("get_file_association",(extension,))
}

#[tauri::command(async)]
pub fn run_as_admin(path: String)-> Result<(),String> {
    PLUGIN.call("run_as_admin",(path,))
}

#[tauri::command(async)]
pub fn empty_recycle_bin()-> Result<(),String> {
    PLUGIN.call("empty_recycle_bin",())
}

#[tauri::command(async)]
pub fn rotate_image(path: String, degrees: i32)-> Result<(),String> {
    PLUGIN.call("rotate_image",(path, degrees,))
}

#[tauri::command(async)]
pub fn read_shortcut(path: String)-> Result<serde_json::Value,String> {
    PLUGIN.call("read_shortcut",(path,))
}

#[tauri::command(async)]
pub fn detect_ides()-> Result<serde_json::Value,String> {
    PLUGIN.call("detect_ides",())
}

#[tauri::command(async)]
pub fn open_in_ide(ide_cmd: String, path: String)-> Result<(),String> {
    PLUGIN.call("open_in_ide",(ide_cmd, path,))
}

#[tauri::command(async)]
pub fn install_font(path: String)-> Result<(),String> {
    PLUGIN.call("install_font",(path,))
}

#[tauri::command(async)]
pub fn set_wallpaper(path: String)-> Result<(),String> {
    PLUGIN.call("set_wallpaper",(path,))
}

#[tauri::command(async)]
pub fn set_file_readonly(path: String, readonly: bool)-> Result<(),String> {
    PLUGIN.call("set_file_readonly",(path, readonly,))
}

#[tauri::command(async)]
pub fn list_ads(path: String)-> Result<Vec<String>,String> {
    PLUGIN.call("list_ads",(path,))
}

#[tauri::command(async)]
pub fn delete_ads(path: String, stream: String)-> Result<(),String> {
    PLUGIN.call("delete_ads",(path, stream,))
}

#[tauri::command(async)]
pub fn read_ads(path: String, stream: String)-> Result<String,String> {
    PLUGIN.call("read_ads",(path, stream,))
}

#[tauri::command(async)]
pub fn unblock_file(path: String)-> Result<(),String> {
    PLUGIN.call("unblock_file",(path,))
}

#[tauri::command(async)]
pub fn quicklook(path: String)-> Result<(),String> {
    PLUGIN.call("quicklook",(path,))
}

#[tauri::command(async)]
pub fn rtf_to_html(path: String)-> Result<String,String> {
    PLUGIN.call("rtf_to_html",(path,))
}

#[tauri::command(async)]
pub fn docx_to_text(path: String)-> Result<String,String> {
    PLUGIN.call("docx_to_text",(path,))
}

#[tauri::command(async)]
pub fn format_drive(drive: String, label: String, fs: String, quick: bool)-> Result<(),String> {
    PLUGIN.call("format_drive",(drive, label, fs, quick,))
}

#[tauri::command(async)]
pub fn install_certificate(path: String)-> Result<(),String> {
    PLUGIN.call("install_certificate",(path,))
}

#[tauri::command(async)]
pub fn set_compat_mode(path: String, mode: String)-> Result<(),String> {
    PLUGIN.call("set_compat_mode",(path, mode,))
}

#[tauri::command(async)]
pub fn get_compat_mode(path: String)-> Result<String,String> {
    PLUGIN.call("get_compat_mode",(path,))
}

#[tauri::command(async)]
pub fn list_i18n_files(_app: tauri::AppHandle)-> Result<Vec<I18nFileInfo>,String> {
    PLUGIN.call("list_i18n_files",())
}

#[tauri::command(async)]
pub fn list_mtp_devices()-> Result<Vec<FileInfo>,String> {
    PLUGIN.call("list_mtp_devices",())
}

#[tauri::command(async)]
pub fn compress_with(sources: Vec<String>,
    dest: String,
    tool: String,
    executable: Option<String>,
    arguments: Option<Vec<String>>,
    cancel: tauri::State<'_, CancelFlag>,)-> Result<(),String> {
    let _operation=cancel.begin("compress")?;
    PLUGIN.call("compress_with",(sources, dest, tool, executable, arguments,))
}
