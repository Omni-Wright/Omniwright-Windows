fn main() {
    println!("cargo:rerun-if-changed=resources/module-catalog.json");
    let catalog = match std::fs::read("resources/module-catalog.json") {
        Ok(bytes) => {
            let catalog: serde_json::Value = serde_json::from_slice(&bytes)
                .expect("Invalid module catalog. Rebuild the frontend.");
            assert_eq!(
                catalog["bundled"], false,
                "Run npm run build to regenerate the optional plugin catalog."
            );
            bytes
        }
        // Standalone debug checks and unit tests may precede the frontend build.
        Err(e)
            if e.kind() == std::io::ErrorKind::NotFound
                && std::env::var("PROFILE").as_deref() != Ok("release") =>
        {
            Vec::new()
        }
        Err(e) => panic!("Run npm run build to prepare the plugin catalog. {e}"),
    };
    std::fs::write(
        std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("module-catalog.json"),
        catalog,
    )
    .unwrap();
    tauri_build::build()
}
