//! UI-independent application core. No Tauri, DOM, or JavaScript dependency.
pub mod context;
pub mod core;
pub mod database;
pub mod design;
mod design_layout;
pub mod execution;
pub mod memory;
pub mod providers;
pub mod render;
pub mod routing;
pub mod security;
pub mod transport;
