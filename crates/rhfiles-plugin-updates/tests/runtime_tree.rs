use rhfiles_plugin_updates::{layout, package, tools, Channel, Store};
use std::{fs, path::Path, process::Command};

#[cfg(any(windows, target_os = "macos"))]
#[test]
fn installed_archive_runtime_creates_and_reads_an_archive_and_rejects_extra_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src-tauri/thirdparty");
    let archives = root.join("archive-input");
    fs::create_dir(&archives).unwrap();
    #[cfg(windows)]
    let (platform, arch, name) = {
        for file in ["7z.exe", "7z.dll"] {
            fs::copy(repo.join(file), archives.join(file)).unwrap();
        }
        ("windows", "x64", "7z.exe")
    };
    #[cfg(target_os = "macos")]
    let (platform, arch, name) = {
        fs::copy(repo.join("7zip-macos/7zz"), archives.join("7zz")).unwrap();
        (
            "macos",
            if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            },
            "7zz",
        )
    };
    let base = root.join("base");
    let updated = root.join("updated");
    for dir in [&base, &updated] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("index.html"), "<html></html>").unwrap();
    }
    tools::stage_input(platform, arch, "sevenzip", &archives, &updated).unwrap();
    let store = Store {
        root: root.join("store"),
        channel: Channel {
            platform: platform.into(),
            shell: "1.0.0".into(),
            baseline: rhfiles_plugin_updates::baseline(&layout::inventory(&base).unwrap()),
        },
    };
    let manifest = package(&base, &updated, &store.root, platform, "1.0.0", 1).unwrap();
    let deployed = tools::prepare(&store, "sevenzip", &manifest.plugins).unwrap();
    fs::write(root.join("input.txt"), "Cordis archive verification").unwrap();
    let run = |args: &[&str]| {
        let output = Command::new(deployed.join(name))
            .current_dir(root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        output.stdout
    };
    run(&["a", "test.7z", "input.txt"]);
    assert_eq!(
        run(&["x", "-so", "test.7z", "input.txt"]),
        b"Cordis archive verification"
    );
    assert_eq!(
        tools::prepare(&store, "sevenzip", &manifest.plugins).unwrap(),
        deployed
    );
    fs::write(deployed.join("unexpected.dll"), b"unexpected").unwrap();
    assert!(tools::prepare(&store, "sevenzip", &manifest.plugins).is_err());
}
