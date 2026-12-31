use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=src/ort_whisper_shim.c");
    #[cfg(target_os = "windows")]
    {
        let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
        let ort_inc = manifest_dir
            .join("..")
            .join("..")
            .join("OCR")
            .join("src")
            .join("ort_include");
        if ort_inc.exists() {
            cc::Build::new()
                .file("src/ort_whisper_shim.c")
                .include(&ort_inc)
                .warnings(false)
                .compile("reef_ort_whisper_shim");
            println!("cargo:rustc-link-lib=winmm");
        }
    }
}
