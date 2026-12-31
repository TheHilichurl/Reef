#![recursion_limit = "256"]

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const APP_WINDOW_TITLE: &str = concat!("Reef v", env!("CARGO_PKG_VERSION"));

pub mod browser;
pub mod code_index;
pub mod config;
pub mod crud;
pub mod dap;
pub mod job_store;
pub mod lock;
pub mod mcp_client;
pub mod media_decode;
pub mod models;
pub mod ocr;
pub mod skills;
pub mod stt;
pub mod telemetry;
pub mod win32_gui;
pub mod win_client;
