use std::path::PathBuf;
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=../../assets/reef-icon.ico");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let ico_path = manifest_dir.join("..").join("..").join("assets").join("reef-icon.ico");
    if !ico_path.is_file() {
        return;
    }

    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap_or_default());
    let rc_path = out_dir.join("reef_icon.rc");
    let ico_escaped = ico_path
        .canonicalize()
        .unwrap_or(ico_path)
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/");
    let rc_content = format!("1 ICON \"{ico_escaped}\"\n");
    if std::fs::write(&rc_path, rc_content).is_err() {
        return;
    }

    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_env == "gnu" {
        let obj_path = out_dir.join("reef_icon.o");
        let ok = Command::new("windres")
            .args([
                "-i",
                &rc_path.to_string_lossy(),
                "-O",
                "coff",
                "-o",
                &obj_path.to_string_lossy(),
            ])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok && obj_path.is_file() {
            println!("cargo:rustc-link-arg={}", obj_path.display());
        }
    } else if target_env == "msvc" {
        let res_path = out_dir.join("reef_icon.res");
        let ok = Command::new("rc")
            .args(["/nologo", "/fo", &res_path.to_string_lossy(), &rc_path.to_string_lossy()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok && res_path.is_file() {
            println!("cargo:rustc-link-arg={}", res_path.display());
        }
    }
}
