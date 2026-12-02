use std::{env, fs, path::Path};
fn main() {
    let catalog = Path::new("../cordis-components.json");
    println!("cargo:rerun-if-changed={}", catalog.display());
    let platform = env::var("CARGO_CFG_TARGET_OS").unwrap();
    let catalog: Vec<serde_json::Value> =
        serde_json::from_slice(&fs::read(catalog).unwrap()).unwrap();
    let ids: Vec<_> = catalog
        .iter()
        .filter(|row| {
            row["platforms"]
                .as_array()
                .unwrap()
                .iter()
                .any(|os| os == &platform)
        })
        .map(|row| row["id"].as_str().unwrap())
        .collect();
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("native-seeds.rs"),
        format!("&{ids:?}"),
    )
    .unwrap();
}
