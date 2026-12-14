#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    if let Some(result) = prompt_router_core::execution::sign_in::forward_browser_request() {
        if result.is_err() {
            std::process::exit(1);
        }
        return;
    }
    prompt_router_core::run();
}
