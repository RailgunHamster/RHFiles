fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var_os("CARGO_FEATURE_TAURI_HOST").is_some() {
        println!("cargo:rerun-if-changed=src/platform/workspace.m");
        cc::Build::new()
            .file("src/platform/workspace.m")
            .flag("-fobjc-arc")
            .compile("rhfiles_workspace_metal");
        for name in ["AppKit", "QuartzCore", "Metal"] {
            println!("cargo:rustc-link-lib=framework={name}");
        }
    }
}
