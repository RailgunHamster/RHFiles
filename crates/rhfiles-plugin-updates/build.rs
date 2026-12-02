#[path = "src/layout.rs"]
mod layout;
use std::{fs, path::PathBuf};
fn main() {
    let repo = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap()).join("../..");
    let out = PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    for (name, root) in [("desktop", "src"), ("android", "android/web")] {
        let root = repo.join(root);
        println!("cargo:rerun-if-changed={}", root.display());
        for dir in ["js", "css", "i18n", "vendor"] {
            if root.join(dir).exists() {
                println!("cargo:rerun-if-changed={}", root.join(dir).display());
            }
        }
        let mut inventory = layout::inventory(&root).expect("index bundled plugins");
        if name == "android" {
            for relative in ["android/surface-assets.json", "android/reader", "src/vendor/rhvideo/frontend/manifest.json"] {
                println!("cargo:rerun-if-changed={}", repo.join(relative).display());
            }
            for (key, path) in layout::android_surfaces(&repo).expect("Android surface inventory") {
                println!("cargo:rerun-if-changed={}", path.display());
                let bytes = fs::read(path).expect("read Android surface asset");
                inventory.insert(key.clone(), layout::hash(&layout::canonical_bytes(&key, bytes)));
            }
        }
        fs::write(
            out.join(format!("{name}.json")),
            serde_json::to_vec(&inventory).unwrap(),
        )
        .unwrap();
    }
    println!("cargo:rerun-if-changed=src/layout.rs");
}
