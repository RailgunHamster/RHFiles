#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use rhfiles_module_abi::{
    BAD_ABI, DESKTOP_BOOT_V1, DESKTOP_MODE_RUN, DESKTOP_MODE_UNINSTALL, DesktopBootV1, Factory,
};
use std::path::{Path, PathBuf};

const SHELL_VERSION: &str = include_str!(concat!(env!("OUT_DIR"), "/shell-version.txt"));

type RuntimeEntry = unsafe extern "C" fn(*const DesktopBootV1) -> i32;

fn managed_install_root(executable: &Path) -> Option<PathBuf> {
    let version_directory = executable.parent()?;
    if !version_directory
        .file_name()?
        .to_string_lossy()
        .eq_ignore_ascii_case("current")
    {
        return None;
    }
    version_directory.parent().map(Path::to_path_buf)
}

fn move_working_directory_out_of_version_folder() {
    let Some(root) = std::env::current_exe()
        .ok()
        .as_deref()
        .and_then(managed_install_root)
    else {
        return;
    };
    // Child processes inherit their parent's working directory. Keeping RHFiles
    // inside Velopack's versioned `current` folder lets an unrelated program
    // opened from the file manager prevent that folder from being replaced.
    let _ = std::env::set_current_dir(root);
}

fn launcher_user_root() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("RHFILES_TEST_PROFILE_ROOT") {
        return Some(PathBuf::from(root));
    }
    #[cfg(target_os = "macos")]
    return std::env::var_os("HOME")
        .filter(|p| !p.is_empty())
        .map(|p| PathBuf::from(p).join("Library/Application Support/RHFiles"));
    #[cfg(not(target_os = "macos"))]
    std::env::var_os("APPDATA")
        .filter(|p| !p.is_empty())
        .map(|p| PathBuf::from(p).join("RHFiles"))
}

fn requested_startup_profile() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 2 {
        return None;
    }
    let id = args[1].strip_prefix("--lan-service-startup=")?;
    let guid = id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        });
    let fallback = id.strip_prefix("unidentified-session-").is_some_and(|s| {
        s == "unknown" || (!s.is_empty() && s.len() <= 10 && s.bytes().all(|b| b.is_ascii_digit()))
    });
    (guid || fallback || id == "default").then(|| id.to_ascii_lowercase())
}

#[cfg(windows)]
fn desktop_guid_bytes(bytes: &[u8]) -> Option<String> {
    let bytes: [u8; 16] = bytes.try_into().ok()?;
    let id = windows::core::GUID::from_values(
        u32::from_le_bytes(bytes[0..4].try_into().ok()?),
        u16::from_le_bytes(bytes[4..6].try_into().ok()?),
        u16::from_le_bytes(bytes[6..8].try_into().ok()?),
        bytes[8..16].try_into().ok()?,
    );
    (id != windows::core::GUID::zeroed()).then(|| format!("{id:?}").to_ascii_lowercase())
}

#[cfg(windows)]
fn current_desktop_id() -> Option<String> {
    use windows::Win32::{
        System::Com::*,
        UI::{Shell::*, WindowsAndMessaging::GetForegroundWindow},
    };
    let result = unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        let result = (|| {
            let manager: IVirtualDesktopManager =
                CoCreateInstance(&VirtualDesktopManager, None, CLSCTX_ALL).ok()?;
            let foreground = GetForegroundWindow();
            if !manager
                .IsWindowOnCurrentVirtualDesktop(foreground)
                .ok()?
                .as_bool()
            {
                return None;
            }
            let id = manager.GetWindowDesktopId(foreground).ok()?;
            (id != windows::core::GUID::zeroed()).then(|| format!("{id:?}").to_ascii_lowercase())
        })();
        if initialized {
            CoUninitialize();
        }
        result
    };
    if result.is_some() {
        return result;
    }
    let explorer = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    let mut session = 0;
    let mut keys = Vec::new();
    if unsafe {
        windows::Win32::System::RemoteDesktop::ProcessIdToSessionId(
            std::process::id(),
            &mut session,
        )
    }
    .is_ok()
    {
        keys.push(format!(
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\SessionInfo\{session}\VirtualDesktops"
        ));
    }
    keys.push(r"Software\Microsoft\Windows\CurrentVersion\Explorer\VirtualDesktops".into());
    keys.into_iter().find_map(|path| {
        let key = explorer.open_subkey(path).ok()?;
        key.get_raw_value("CurrentVirtualDesktop")
            .ok()
            .and_then(|raw| desktop_guid_bytes(&raw.bytes))
            .or_else(|| {
                key.get_raw_value("VirtualDesktopIDs")
                    .ok()
                    .and_then(|raw| desktop_guid_bytes(&raw.bytes))
            })
    })
}

#[cfg(not(windows))]
fn current_desktop_id() -> Option<String> {
    Some("default".into())
}

fn launcher_data_dir() -> Option<PathBuf> {
    let root = launcher_user_root()?;
    let mut desktop = current_desktop_id();
    if let Some(startup) = requested_startup_profile() {
        desktop = Some(startup);
    }
    #[cfg(debug_assertions)]
    if std::env::var_os("RHFILES_TEST_PROFILE_ROOT").is_some() {
        if let Ok(override_id) = std::env::var("RHFILES_TEST_DESKTOP_ID") {
            desktop = if override_id == "unavailable" {
                None
            } else {
                Some(override_id)
            };
        }
    }
    let Some(desktop_id) = desktop else {
        #[cfg(windows)]
        let session = {
            let mut s = 0;
            unsafe {
                windows::Win32::System::RemoteDesktop::ProcessIdToSessionId(
                    std::process::id(),
                    &mut s,
                )
            }
            .ok()
            .map(|_| s)
        };
        #[cfg(not(windows))]
        let session: Option<u32> = None;
        let fallback = format!(
            "unidentified-session-{}",
            session
                .map(|id| id.to_string())
                .unwrap_or_else(|| "unknown".into())
        );
        return Some(root.join("desktops").join(fallback));
    };
    let legacy_file = root.join("legacy-desktop.txt");
    match std::fs::read_to_string(&legacy_file) {
        Ok(owner) if owner.trim() == desktop_id || owner.trim().is_empty() => Some(root),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(root),
        _ => Some(root.join("desktops").join(desktop_id)),
    }
}

fn bundled_runtime_path() -> Result<PathBuf, String> {
    let name = format!(
        "{}rhfiles_tauri_lib.{}",
        std::env::consts::DLL_PREFIX,
        std::env::consts::DLL_EXTENSION
    );
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = exe.parent().ok_or("Missing application directory")?;
    let mut roots = vec![dir.join("cordis"), dir.to_owned()];
    #[cfg(target_os = "macos")]
    if let Some(contents) = dir.parent() {
        roots.insert(0, contents.join("Resources/cordis"));
    }
    #[cfg(debug_assertions)]
    if dir.ends_with("deps") {
        roots.extend(dir.parent().map(Path::to_owned));
    }
    roots
        .into_iter()
        .map(|r| r.join(&name))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("Missing bundled desktop runtime library: {name}"))
}

fn load_library(path: &Path) -> Result<libloading::Library, String> {
    #[cfg(windows)]
    let lib = unsafe {
        // LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS
        libloading::os::windows::Library::load_with_flags(path, 0x100 | 0x1000)
            .map(libloading::Library::from)
    };
    #[cfg(not(windows))]
    let lib = unsafe { libloading::Library::new(path) };
    lib.map_err(|e| format!("Failed to load runtime {}: {e}", path.display()))
}

fn report_fatal(message: &str) {
    eprintln!("RHFiles: {message}");
    #[cfg(windows)]
    unsafe {
        windows::Win32::UI::WindowsAndMessaging::MessageBoxW(
            None,
            &windows::core::HSTRING::from(message),
            windows::core::w!("RHFiles"),
            windows::Win32::UI::WindowsAndMessaging::MB_ICONERROR,
        );
    }
}

// Workers and the Explorer broker run this same executable and return before
// the workspace is created. They can never acknowledge a UI boot.
fn starts_workspace(mode: u32, exe: Option<&Path>, first_arg: Option<&str>) -> bool {
    mode == DESKTOP_MODE_RUN
        && !matches!(
            first_arg,
            Some(
                "--rhfiles-network-worker"
                    | "--rhfiles-network-worker-stdin"
                    | "--rhfiles-shell-broker"
                    | "--rhfiles-network-probe"
            )
        )
        && !exe.and_then(Path::file_name).is_some_and(|name| {
            name.to_string_lossy()
                .eq_ignore_ascii_case("RHFilesShell.exe")
        })
}

// Single-instance forwarding runs in Tauri, *after* loading the runtime.
// Elect one owner beforehand. A crash releases this lease but leaves its
// unconfirmed attempt intact so the next real launch still counts it.
fn boot_lease(dir: &Path) -> std::io::Result<Option<std::fs::File>> {
    let channel = dir
        .join("cordis")
        .join(std::env::consts::OS)
        .join(SHELL_VERSION);
    std::fs::create_dir_all(&channel)?;
    let lease = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(channel.join("desktop-launch.lock"))?;
    match lease.try_lock() {
        Ok(()) => Ok(Some(lease)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

fn load_and_run_runtime(mode: u32) -> i32 {
    let data_dir = launcher_data_dir();
    let workspace = starts_workspace(
        mode,
        std::env::current_exe().ok().as_deref(),
        std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(std::ffi::OsStr::to_str),
    );
    let mut bundled_only = false;
    let lease = match data_dir.as_deref().filter(|_| workspace) {
        Some(dir) => match boot_lease(dir) {
            Ok(value) => value,
            Err(err) => {
                eprintln!("Cannot lock RHFiles plugin startup, using bundled runtime: {err}");
                bundled_only = true;
                None
            }
        },
        None => None,
    };
    let mut last_error = None;
    for _ in 0..4 {
        let bundled = || rhfiles_plugin_updates::host::LauncherBoot {
            guarded: true,
            revision: "bundled".into(),
            ..Default::default()
        };
        let boot = match data_dir.as_deref().filter(|_| !bundled_only) {
            Some(dir) => rhfiles_plugin_updates::host::prepare_desktop_runtime(
                dir,
                std::env::consts::OS,
                SHELL_VERSION,
                rhfiles_plugin_updates::SIGNER,
                lease.is_some(),
            )
            .unwrap_or_else(|_| bundled()),
            None => bundled(),
        };
        let path = match boot.runtime_library.clone() {
            Some(path) => path,
            None => match bundled_runtime_path() {
                Ok(path) => path,
                Err(err) => {
                    report_fatal(&err);
                    return 1;
                }
            },
        };
        let loaded = (|| -> Result<(libloading::Library, RuntimeEntry), String> {
            let library = load_library(&path)?;
            let factory = unsafe {
                *library
                    .get::<Factory>(b"rhfiles_plugin_factory_v1\0")
                    .map_err(|e| e.to_string())?
            };
            if !unsafe { rhfiles_modules::native::identifies(factory, "desktop-runtime") } {
                return Err("Invalid desktop-runtime plugin identity".into());
            }
            let entry = unsafe {
                *library
                    .get::<RuntimeEntry>(b"rhfiles_desktop_runtime_entry_v1\0")
                    .map_err(|e| e.to_string())?
            };
            Ok((library, entry))
        })();

        match loaded {
            Ok((library, entry)) => {
                let diag = boot.diagnostic.as_deref().unwrap_or("");
                let params = DesktopBootV1 {
                    size: std::mem::size_of::<DesktopBootV1>() as u32,
                    version: DESKTOP_BOOT_V1,
                    mode,
                    launcher_guarded: u32::from(boot.guarded),
                    rolled_back: u32::from(boot.rolled_back),
                    selected_sequence: boot.sequence,
                    selected_revision: boot.revision.as_bytes().into(),
                    diagnostic: diag.as_bytes().into(),
                };
                let status = unsafe { entry(&params) };
                std::mem::forget(library);
                return status;
            }
            Err(err) => {
                last_error = Some(err);
                if boot.runtime_library.is_some() {
                    if lease.is_none() {
                        // A worker's load failure must not blacklist the
                        // generation used by the running application.
                        bundled_only = true;
                        continue;
                    }
                    if let Some(dir) = data_dir.as_deref() {
                        let _ = rhfiles_plugin_updates::host::quarantine_desktop_revision(
                            dir,
                            std::env::consts::OS,
                            SHELL_VERSION,
                            &boot.revision,
                        );
                        continue;
                    }
                }
                break;
            }
        }
    }
    report_fatal(
        last_error
            .as_deref()
            .unwrap_or("Unable to start RHFiles desktop runtime"),
    );
    BAD_ABI
}

fn main() {
    // Velopack must handle install/update lifecycle arguments before Tauri starts.
    #[cfg(windows)]
    velopack::VelopackApp::build()
        .on_before_uninstall_fast_callback(|_| {
            let _ = load_and_run_runtime(DESKTOP_MODE_UNINSTALL);
        })
        .run();
    move_working_directory_out_of_version_folder();
    let code = load_and_run_runtime(DESKTOP_MODE_RUN);
    if code != 0 {
        std::process::exit(code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_workspace_launches_can_own_boot_health() {
        for flag in [
            "--rhfiles-network-worker",
            "--rhfiles-network-worker-stdin",
            "--rhfiles-shell-broker",
            "--rhfiles-network-probe",
        ] {
            assert!(!starts_workspace(DESKTOP_MODE_RUN, None, Some(flag)));
        }
        assert!(!starts_workspace(DESKTOP_MODE_UNINSTALL, None, None));
        assert!(!starts_workspace(
            DESKTOP_MODE_RUN,
            Some(Path::new("RHFILESshell.exe")),
            None
        ));
        for arg in [
            None,
            Some("--lan-service-startup=default"),
            Some("documents"),
        ] {
            assert!(starts_workspace(DESKTOP_MODE_RUN, None, arg));
        }
    }

    #[test]
    fn second_launch_is_a_follower_until_the_owner_exits() {
        let dir = tempfile::tempdir().unwrap();
        let guard = boot_lease(dir.path()).unwrap().unwrap();
        for _ in 0..5 {
            assert!(boot_lease(dir.path()).unwrap().is_none());
        }
        let other = boot_lease(&dir.path().join("second-profile"))
            .unwrap()
            .unwrap();
        drop(guard);
        assert!(boot_lease(dir.path()).unwrap().is_some());
        drop(other);
    }

    #[test]
    fn detects_only_velopack_current_directories() {
        assert_eq!(
            managed_install_root(Path::new(r"D:\software\RHFiles\current\RHFiles.exe")),
            Some(PathBuf::from(r"D:\software\RHFiles"))
        );
        assert_eq!(
            managed_install_root(Path::new(r"D:\build\release\RHFiles.exe")),
            None
        );
    }
}
