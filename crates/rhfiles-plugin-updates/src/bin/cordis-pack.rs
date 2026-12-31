use base64::{engine::general_purpose::STANDARD, Engine};
use rhfiles_plugin_updates::{
    package, verify, write_file, Channel, Envelope, Manifest, Result, SIGNER,
};
use std::{env, fs, path::Path};

fn run(args: &[String]) -> Result<()> {
    match args {
        [op, repo, updated] if op == "stage-android-surfaces" => {
            for (relative, source) in rhfiles_plugin_updates::layout::android_surfaces(Path::new(repo)).map_err(|e| e.to_string())? {
                let to = Path::new(updated).join(relative);
                fs::create_dir_all(to.parent().unwrap()).map_err(|e|e.to_string())?;
                fs::copy(source,to).map_err(|e|e.to_string())?;
            }
        }
        [op, platform, arch, engine, source, updated] if op == "stage-tool" => {
            rhfiles_plugin_updates::tools::stage_input(platform, arch, engine, Path::new(source), Path::new(updated))?;
        }
        [op, platform, paths] if op == "check-inputs" => {
            let changes=fs::read_to_string(paths).map_err(|e|e.to_string())?;
            let shell:Vec<_>=changes.lines().filter(|p|requires_shell(platform,p)).collect();
            if !shell.is_empty(){
                return Err(format!("These changes require a {} shell release:\n{}",platform,shell.join("\n")));
            }
            for artifact in changes.lines().filter_map(|path|component_binary(platform,path)).collect::<std::collections::BTreeSet<_>>() {
                println!("{artifact}");
            }
        }
        [op, platform, shell, seq, base, updated, output] if op=="pack" => {
            if !matches!(platform.as_str(),"windows"|"macos"|"android") ||
                shell.split('.').count()!=3 || !shell.split('.').all(|n|n.parse::<u32>().is_ok()) {
                return Err("Invalid shell platform or version".into());
            }
            let out=Path::new(output);
            let manifest=package(Path::new(base),Path::new(updated),out,platform,shell,seq.parse().map_err(|_|"Invalid sequence")?)?;
            write_file(&out.join("manifest.json"),&serde_json::to_vec_pretty(&manifest).map_err(|e|e.to_string())?)?;
            for (id,pkg) in &manifest.plugins { println!("{id}\t{} bytes",pkg.bytes); }
            println!("{platform}/{shell}/{}",manifest.baseline);
        }
        [op,directory] if op=="seal" => {
            let dir=Path::new(directory);
            let bytes=fs::read(dir.join("manifest.json")).map_err(|e|e.to_string())?;
            let doc:Manifest=serde_json::from_slice(&bytes).map_err(|e|e.to_string())?;
            let signature=fs::read_to_string(dir.join("manifest.json.sig")).map_err(|e|e.to_string())?;
            let envelope=serde_json::to_vec(&Envelope{manifest:STANDARD.encode(bytes),signature:signature.trim().into()}).map_err(|e|e.to_string())?;
            let channel=Channel{platform:doc.platform,shell:doc.shell,baseline:doc.baseline};
            let signed=verify(&envelope,&channel,SIGNER)?;
            let store=rhfiles_plugin_updates::Store {root:dir.to_owned(),channel};
            for (id,pkg) in signed.manifest.plugins {store.read_pack(&id,&pkg)?;}
            write_file(&dir.join("catalog.json"),&envelope)?;
        }
        _ => return Err("Usage: cordis-pack pack <windows|macos|android> <shell> <sequence> <bundled-assets> <updated-assets> <output> | seal <output>".into()),
    }
    Ok(())
}

// Output filenames match the architectures actually shipped by the three
// release pipelines. Source edits without a corresponding binary cannot
// advance the published catalog.
#[derive(serde::Deserialize)]
struct NativeProvider {
    id: String,
    #[serde(rename = "crate")]
    package: String,
    platforms: Vec<String>,
}
fn native_provider(path: &str) -> Option<&'static NativeProvider> {
    static CATALOG: std::sync::OnceLock<Vec<NativeProvider>> = std::sync::OnceLock::new();
    let (package, _) = path.strip_prefix("crates/")?.split_once('/')?;
    CATALOG
        .get_or_init(|| {
            serde_json::from_str(include_str!("../../../cordis-components.json"))
                .expect("invalid embedded Cordis component catalog")
        })
        .iter()
        .find(|p| p.package == package)
}
fn component_binary(platform: &str, path: &str) -> Option<String> {
    let (arch, extension) = match platform {
        "windows" => ("x64", "dll"),
        "macos" => ("arm64", "dylib"),
        "android" => ("arm64", "so"),
        _ => return None,
    };
    let native = |id: &str| format!("native/native-{arch}-{id}.{extension}");
    if let Some(provider) = native_provider(path) {
        return provider
            .platforms
            .iter()
            .any(|os| os == platform)
            .then(|| native(&provider.id));
    }
    if path.starts_with("crates/rhfiles-transfer/") {
        return Some(native("nearby-transfer"));
    }
    if path.starts_with("crates/rhfiles-directory-plugin/") {
        return Some(native("directory"));
    }
    let service = path.strip_prefix("crates/rhfiles-service/src/");
    if platform == "android" {
        if let Some((group, _)) = path
            .strip_prefix("android/managed/")
            .and_then(|s| s.split_once('/'))
        {
            let id = format!("jvm-{group}");
            rhfiles_plugin_updates::layout::managed_id(&id)?;
            return Some(format!("managed/{id}.dex"));
        }
        return service.is_some().then(|| native("phone-file-server"));
    }
    if service.is_some_and(|p| {
        matches!(
            p,
            "auth.rs"
                | "dav.rs"
                | "http.rs"
                | "invitations.rs"
                | "locks.rs"
                | "operations.rs"
                | "recycle.rs"
                | "storage.rs"
                | "uploads.rs"
                | "webdav_compat.rs"
        ) || p.starts_with("storage/")
    }) {
        return Some(native("desktop-file-server"));
    }
    if matches!(platform, "windows" | "macos")
        && ((path.starts_with("src-tauri/src/") && path != "src-tauri/src/main.rs")
            || path.starts_with("crates/rhfiles-core/")
            || service.is_some())
    {
        return Some(native("desktop-runtime"));
    }
    let tool = path.strip_prefix("src-tauri/thirdparty/")?;
    let engine = match (platform, tool) {
        ("windows", p) if p.starts_with("libvlc-") => "vlc",
        ("windows", "7z.exe" | "7z.dll") => "sevenzip",
        ("macos", p) if p.starts_with("7zip-macos/") => "sevenzip",
        ("windows", "ffmpeg.exe") => "ffmpeg",
        ("windows", "dust.exe") => "dust",
        ("windows", "everything/dll/Everything64.dll") => "everything",
        _ => return None,
    };
    Some(format!("tools/{arch}/{engine}"))
}

fn requires_shell(platform: &str, path: &str) -> bool {
    let android = platform == "android";
    let root = if android { "android/web/" } else { "src/" };
    if let Some(relative) = path.strip_prefix(root) {
        // Node's browser fixtures are run from the checkout, never by the APK.
        if android && relative.starts_with("tests/") && relative.ends_with(".mjs") {
            return false;
        }
        return rhfiles_plugin_updates::layout::owner(relative).is_none();
    }
    if component_binary(platform, path).is_some() {
        return false;
    }
    if native_provider(path).is_some() {
        return false;
    }
    if path.starts_with("crates/") {
        return !path.contains("/tests/") && !path.contains("/examples/") && !path.ends_with(".md");
    }
    if android {
        path.starts_with("android/managed/")
            || path.starts_with("android/src-tauri/")
            || path.starts_with("android/gradle/app/src/main/")
            || path.starts_with("android/manifest/")
            || path == "scripts/android-sync.ps1"
    } else {
        path.starts_with("src-tauri/") || path == "Cargo.lock" || path == "Cargo.toml"
    }
}
fn main() {
    if let Err(error) = run(&env::args().skip(1).collect::<Vec<_>>()) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_classification_respects_the_platform_and_native_boundary() {
        for name in ["media","files","protocols","search","preferences","system","devices"] {
            let path=format!("crates/rhfiles-desktop-{name}/src/lib.rs");
            assert!(!requires_shell("windows",&path));
            assert_eq!(component_binary("windows",&path),Some(format!("native/native-x64-desktop-{name}.dll")));
        }
        assert!(!requires_shell("windows", "src/pdf-viewer.html"));
        assert!(!requires_shell("windows", "src/new-feature.html"));
        assert!(!requires_shell(
            "windows",
            "src/vendor/rhvideo/frontend/static/index.html"
        ));
        assert!(!requires_shell(
            "windows",
            "src/vendor/pdfjs/images/loading-icon.gif"
        ));
        assert!(!requires_shell("macos", "src/js/file-viewer-window.js"));
        assert!(!requires_shell("android", "android/web/js/updates.js"));
        assert!(!requires_shell(
            "android",
            "android/web/tests/native-workspace-check.mjs"
        ));
        assert!(requires_shell(
            "android",
            "android/gradle/app/src/main/java/WorkspaceTexture.kt"
        ));
        assert_eq!(
            component_binary("windows", "crates/rhfiles-directory-plugin/encoder/src/lib.rs")
                .as_deref(),
            Some("native/native-x64-directory.dll")
        );
        assert!(!requires_shell("windows", "src-tauri/src/file_ops.rs"));
        assert_eq!(
            component_binary("windows", "src-tauri/src/file_ops.rs").as_deref(),
            Some("native/native-x64-desktop-runtime.dll")
        );
        assert!(requires_shell("windows", "src-tauri/src/main.rs"));
        assert!(requires_shell(
            "macos",
            "crates/rhfiles-module-abi/src/lib.rs"
        ));
        assert!(requires_shell(
            "android",
            "android/gradle/app/src/main/AndroidManifest.xml"
        ));
        assert!(!requires_shell("android", "android/reader/reader.js"));
        assert_eq!(
            component_binary("windows", "crates/rhfiles-service/src/http.rs").as_deref(),
            Some("native/native-x64-desktop-file-server.dll")
        );
        assert_eq!(
            component_binary("macos", "crates/rhfiles-desktop-server/src/lib.rs").as_deref(),
            Some("native/native-arm64-desktop-file-server.dylib")
        );
        assert!(!requires_shell(
            "windows",
            "crates/rhfiles-service/src/groups.rs"
        ));
        assert_eq!(
            component_binary("windows", "crates/rhfiles-service/src/groups.rs").as_deref(),
            Some("native/native-x64-desktop-runtime.dll")
        );
        assert_eq!(
            component_binary("android", "crates/rhfiles-service/src/groups.rs").as_deref(),
            Some("native/native-arm64-phone-file-server.so")
        );
    }
}
