fn main() {
    println!("cargo:rerun-if-changed=resources/module-catalog.json");
    let catalog=std::fs::read("resources/module-catalog.json").unwrap_or_else(|_|{
        if std::env::var("PROFILE").as_deref()==Ok("release"){panic!("Run npm run build before building a release; the module catalog is required.");}
        let modules=["code","uiux","image","video"].map(|id|format!(r#"{{"id":"{id}","version":"0.1.0","files":[],"archive":"development.tar.gz","bytes":0,"sha256":""}}"#)).join(",");
        let platform = std::env::var("CARGO_CFG_TARGET_OS").unwrap();
        format!(r#"{{"schema":1,"target":"{platform}-x64","host":"{}","build":"development","bundled":true,"baseUrl":"https://omniwright.in/modules","modules":[{modules}]}}"#,env!("CARGO_PKG_VERSION")).into_bytes()
    });
    let mut catalog: serde_json::Value =
        serde_json::from_slice(&catalog).expect("Invalid module catalog; rebuild the frontend");
    if std::env::var("PROFILE").as_deref() != Ok("release") {
        // Development uses sibling sources and public assets, not optional release packs.
        catalog["bundled"] = true.into();
    }
    std::fs::write(
        std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("module-catalog.json"),
        serde_json::to_vec(&catalog).unwrap(),
    )
    .unwrap();
    tauri_build::build()
}
