// The storage integration fixtures exercise the core without building the desktop executable.
extern crate router_core as prompt_router_core;
include!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../src-tauri/tests/database.rs"
));
