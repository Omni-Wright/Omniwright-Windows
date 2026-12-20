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
            // Both installers consume the same verified portable files.
            // The embedded target must describe the binary, not the compiler host.
            if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("aarch64") {
                let mut catalog = catalog;
                let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap();
                assert_eq!(catalog["target"], format!("{os}-x64"));
                catalog["target"] = format!("{os}-arm64").into();
                serde_json::to_vec(&catalog).unwrap()
            } else {
                bytes
            }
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
