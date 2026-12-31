#![cfg_attr(windows, windows_subsystem = "windows")]

use desktop_app::ide_launcher;
use std::path::PathBuf;

#[cfg(windows)]
fn show_error_dialog(title: &str, message: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(
            hwnd: *mut core::ffi::c_void,
            text: *const u16,
            caption: *const u16,
            utype: u32,
        ) -> i32;
    }
    let to_wide = |s: &str| -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    };
    let w_text = to_wide(message);
    let w_title = to_wide(title);
    unsafe {
        MessageBoxW(core::ptr::null_mut(), w_text.as_ptr(), w_title.as_ptr(), 0x10);
    }
}

#[cfg(not(windows))]
fn show_error_dialog(title: &str, message: &str) {
    eprintln!("{title}: {message}");
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let install_root = ide_launcher::detect_install_root(&cwd);

    // Optional positional folder/file path (e.g. from Explorer "Open with Reef" or CLI)
    let mut target_ws: Option<PathBuf> = None;
    let mut iter = args.iter();
    while let Some(a) = iter.next() {
        if a == "--workspace" {
            let _ = iter.next();
            continue;
        }
        if a.starts_with("--") {
            continue;
        }
        let p = PathBuf::from(a);
        if p.exists() {
            target_ws = Some(p);
            break;
        }
    }

    let daemon_exe = ide_launcher::resolve_daemon_exe(&install_root);
    if let Err(err) = ide_launcher::launch_reef_ide_with_options(
        &install_root,
        target_ws.as_deref(),
        Some(&daemon_exe),
    ) {
        show_error_dialog("Reef IDE", &format!("Failed to start Reef IDE:\n\n{err}"));
        std::process::exit(1);
    }
}
