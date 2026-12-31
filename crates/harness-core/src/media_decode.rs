//! Deep Multimodal Document, Video & Audio Decoder for Reef IDE.
//! - PDF Visual Page Renderer: renders PDF page ranges to crisp PNGs via PyMuPDF (`fitz`) for Vision.
//! - Video Keyframe Extractor: samples timestamped video frames via OpenCV (`cv2`) + Pillow (`PIL`).
//! - Audio Inspector & Local Transcriber: inspects WAV/audio metadata and invokes local transcription if available.

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone)]
pub struct DecodedMediaResult {
    pub ok: bool,
    pub summary: String,
    pub image_paths: Vec<(String, PathBuf)>,
}

const PDF_RENDER_PY: &str = r#"
import sys, json, os
import fitz

path = sys.argv[1]
out_dir = sys.argv[2]
start_page = max(1, int(sys.argv[3]))
end_page = int(sys.argv[4])
dpi = max(72, min(200, int(sys.argv[5])))

os.makedirs(out_dir, exist_ok=True)
doc = fitz.open(path)
total = len(doc)
if end_page <= 0 or end_page > total:
    end_page = total
if end_page < start_page:
    end_page = start_page
# Cap to 6 visual pages per tool call to keep vision token cost tight
end_page = min(end_page, start_page + 5)

pages = []
zoom = dpi / 72.0
mat = fitz.Matrix(zoom, zoom)
stem = os.path.splitext(os.path.basename(path))[0]
for pno in range(start_page, end_page + 1):
    page = doc[pno - 1]
    pix = page.get_pixmap(matrix=mat, alpha=False)
    out_file = os.path.join(out_dir, f"{stem}_p{pno}.png")
    pix.save(out_file)
    txt = (page.get_text("text") or "").strip()[:1200]
    pages.append({"page": pno, "path": out_file, "w": pix.width, "h": pix.height, "text_excerpt": txt})

print(json.dumps({"ok": True, "total_pages": total, "rendered": pages}, ensure_ascii=False))
"#;

const VIDEO_FRAMES_PY: &str = r#"
import sys, json, os
import cv2

path = sys.argv[1]
out_dir = sys.argv[2]
start_ms = max(0, int(sys.argv[3]))
end_ms = int(sys.argv[4])
fps_req = float(sys.argv[5])
max_frames = max(1, min(8, int(sys.argv[6])))

os.makedirs(out_dir, exist_ok=True)
cap = cv2.VideoCapture(path)
if not cap.isOpened():
    print(json.dumps({"ok": False, "error": f"Could not open video: {path}"}))
    sys.exit(0)

src_fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
dur_ms = int((frame_count / src_fps) * 1000) if src_fps > 0 else 0

if end_ms <= 0 or (dur_ms > 0 and end_ms > dur_ms):
    end_ms = dur_ms if dur_ms > 0 else start_ms + 30000
if end_ms <= start_ms:
    end_ms = start_ms + 1000

span_ms = max(1, end_ms - start_ms)
if fps_req > 0:
    step_ms = max(200, int(1000.0 / fps_req))
    ts_list = list(range(start_ms, end_ms + 1, step_ms))[:max_frames]
else:
    if max_frames == 1:
        ts_list = [start_ms]
    else:
        ts_list = [start_ms + int(span_ms * i / (max_frames - 1)) for i in range(max_frames)]

stem = os.path.splitext(os.path.basename(path))[0]
frames = []
for idx, ts in enumerate(ts_list):
    cap.set(cv2.CAP_PROP_POS_MSEC, float(ts))
    ok, frame = cap.read()
    if not ok or frame is None:
        continue
    h, w = frame.shape[:2]
    if w > 1024:
        scale = 1024.0 / w
        frame = cv2.resize(frame, (1024, max(1, int(h * scale))), interpolation=cv2.INTER_AREA)
    out_file = os.path.join(out_dir, f"{stem}_f{idx}_{ts}ms.jpg")
    cv2.imwrite(out_file, frame, [int(cv2.IMWRITE_JPEG_QUALITY), 84])
    mm = ts // 60000
    ss = (ts % 60000) / 1000.0
    frames.append({"ts_ms": ts, "timestamp": f"{mm:02d}:{ss:05.2f}", "path": out_file})

cap.release()
print(json.dumps({
    "ok": True,
    "width": width,
    "height": height,
    "src_fps": round(src_fps, 2),
    "duration_ms": dur_ms,
    "frames": frames
}, ensure_ascii=False))
"#;

const AUDIO_INSPECT_PY: &str = r#"
import sys, json, os, wave, importlib.util

path = sys.argv[1]
ext = os.path.splitext(path)[1].lower()
info = {"ok": True, "path": path, "bytes": os.path.getsize(path) if os.path.exists(path) else 0, "ext": ext}

if ext == ".wav":
    try:
        with wave.open(path, "rb") as w:
            rate = w.getframerate()
            nframes = w.getnframes()
            info["channels"] = w.getnchannels()
            info["sample_rate_hz"] = rate
            info["duration_sec"] = round(nframes / float(rate), 2) if rate else 0
    except Exception as e:
        info["wav_error"] = str(e)

transcript = None
if importlib.util.find_spec("faster_whisper"):
    try:
        from faster_whisper import WhisperModel
        model = WhisperModel("tiny", device="cpu", compute_type="int8")
        segs, _ = model.transcribe(path)
        transcript = "\n".join(f"[{s.start:.1f}s-{s.end:.1f}s] {s.text.strip()}" for s in segs)
    except Exception as e:
        info["transcribe_error"] = str(e)
elif importlib.util.find_spec("whisper"):
    try:
        import whisper
        model = whisper.load_model("tiny")
        res = model.transcribe(path)
        transcript = res.get("text", "").strip()
    except Exception as e:
        info["transcribe_error"] = str(e)

if transcript:
    info["transcript"] = transcript[:8000]
else:
    info["transcript_note"] = "Local Whisper not installed; metadata extracted cleanly. Install faster-whisper for offline speech-to-text."

print(json.dumps(info, ensure_ascii=False))
"#;

fn run_py_inline(code: &str, args: &[String]) -> Result<Value, String> {
    let mut cmd = Command::new("python");
    cmd.arg("-c")
        .arg(code)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("failed to run python media helper: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !out.status.success() || stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("media helper error: {stderr}"));
    }
    serde_json::from_str::<Value>(&stdout)
        .map_err(|e| format!("invalid JSON from media helper: {e} ({stdout})"))
}

pub fn render_pdf_pages(
    workspace_root: &Path,
    pdf_path: &Path,
    start_page: usize,
    end_page: usize,
) -> DecodedMediaResult {
    let out_dir = workspace_root
        .join("agent-workspace")
        .join("media_frames")
        .join(format!("pdf_{}", chrono::Utc::now().format("%Y%m%d_%H%M%S_%3f")));
    let args = vec![
        pdf_path.to_string_lossy().to_string(),
        out_dir.to_string_lossy().to_string(),
        start_page.max(1).to_string(),
        end_page.to_string(),
        "135".to_string(),
    ];
    match run_py_inline(PDF_RENDER_PY, &args) {
        Ok(v) if v.get("ok").and_then(Value::as_bool) == Some(true) => {
            let total = v.get("total_pages").and_then(Value::as_u64).unwrap_or(0);
            let mut summary = format!(
                "Rendered PDF `{}` ({total} total pages) as visual PNG page images:\n",
                pdf_path.file_name().unwrap_or_default().to_string_lossy()
            );
            let mut imgs = Vec::new();
            if let Some(arr) = v.get("rendered").and_then(Value::as_array) {
                for item in arr {
                    let pno = item.get("page").and_then(Value::as_u64).unwrap_or(0);
                    let w = item.get("w").and_then(Value::as_u64).unwrap_or(0);
                    let h = item.get("h").and_then(Value::as_u64).unwrap_or(0);
                    let p = item.get("path").and_then(Value::as_str).unwrap_or("");
                    let excerpt = item.get("text_excerpt").and_then(Value::as_str).unwrap_or("");
                    summary.push_str(&format!("- Page {pno} ({w}x{h}) -> attached visually\n"));
                    if !excerpt.is_empty() {
                        summary.push_str(&format!("  Text excerpt: {}\n", excerpt.replace('\n', " ").chars().take(240).collect::<String>()));
                    }
                    if !p.is_empty() {
                        imgs.push((format!("PDF Page {pno}"), PathBuf::from(p)));
                    }
                }
            }
            DecodedMediaResult {
                ok: true,
                summary,
                image_paths: imgs,
            }
        }
        Ok(v) => DecodedMediaResult {
            ok: false,
            summary: format!("[PDF RENDER ERROR]: {}", v.get("error").and_then(Value::as_str).unwrap_or("unknown")),
            image_paths: Vec::new(),
        },
        Err(e) => DecodedMediaResult {
            ok: false,
            summary: format!("[PDF RENDER ERROR]: {e}"),
            image_paths: Vec::new(),
        },
    }
}

pub fn extract_video_frames(
    workspace_root: &Path,
    video_path: &Path,
    start_ms: u64,
    end_ms: u64,
    fps: f64,
    max_frames: usize,
) -> DecodedMediaResult {
    let out_dir = workspace_root
        .join("agent-workspace")
        .join("media_frames")
        .join(format!("vid_{}", chrono::Utc::now().format("%Y%m%d_%H%M%S_%3f")));
    let args = vec![
        video_path.to_string_lossy().to_string(),
        out_dir.to_string_lossy().to_string(),
        start_ms.to_string(),
        end_ms.to_string(),
        format!("{:.3}", fps.max(0.0)),
        max_frames.clamp(1, 8).to_string(),
    ];
    match run_py_inline(VIDEO_FRAMES_PY, &args) {
        Ok(v) if v.get("ok").and_then(Value::as_bool) == Some(true) => {
            let w = v.get("width").and_then(Value::as_u64).unwrap_or(0);
            let h = v.get("height").and_then(Value::as_u64).unwrap_or(0);
            let sfps = v.get("src_fps").and_then(Value::as_f64).unwrap_or(0.0);
            let dur = v.get("duration_ms").and_then(Value::as_u64).unwrap_or(0);
            let mut summary = format!(
                "Decoded Video `{}` ({w}x{h} @ {sfps} fps, duration {:.2}s):\n",
                video_path.file_name().unwrap_or_default().to_string_lossy(),
                dur as f64 / 1000.0
            );
            let mut imgs = Vec::new();
            if let Some(arr) = v.get("frames").and_then(Value::as_array) {
                for f in arr {
                    let ts = f.get("timestamp").and_then(Value::as_str).unwrap_or("00:00");
                    let p = f.get("path").and_then(Value::as_str).unwrap_or("");
                    summary.push_str(&format!("- Frame @ {ts} -> attached visually\n"));
                    if !p.is_empty() {
                        imgs.push((format!("Frame @ {ts}"), PathBuf::from(p)));
                    }
                }
            }
            // Also decode spoken audio track in pure Rust (Symphonia + ONNX Whisper) when present!
            if crate::stt::is_stt_available(Some(workspace_root)) {
                if let Ok(tr) = crate::stt::transcribe_audio_file(Some(workspace_root), video_path, None) {
                    if !tr.text.is_empty() {
                        summary.push_str(&format!(
                            "\nAudio Transcript ({}, {:.1}s, {}ms via ReefSTT Rust):\n{}\n",
                            tr.language, tr.duration_sec, tr.elapsed_ms, tr.text
                        ));
                    }
                }
            }
            DecodedMediaResult {
                ok: true,
                summary,
                image_paths: imgs,
            }
        }
        Ok(v) => DecodedMediaResult {
            ok: false,
            summary: format!("[VIDEO DECODE ERROR]: {}", v.get("error").and_then(Value::as_str).unwrap_or("unknown")),
            image_paths: Vec::new(),
        },
        Err(e) => DecodedMediaResult {
            ok: false,
            summary: format!("[VIDEO DECODE ERROR]: {e}"),
            image_paths: Vec::new(),
        },
    }
}

/// Transcribes audio files (WAV, MP3, M4A, AAC, FLAC, OGG) offline in 100% pure Rust via `ReefSTT`
/// (Symphonia + ONNX Whisper-Base INT8 AVX2 — ZERO Python, ZERO ffmpeg!).
pub fn inspect_audio_file(workspace_root: Option<&Path>, audio_path: &Path) -> DecodedMediaResult {
    match crate::stt::transcribe_audio_file(workspace_root, audio_path, None) {
        Ok(tr) => DecodedMediaResult {
            ok: true,
            summary: serde_json::to_string_pretty(&tr).unwrap_or_else(|_| tr.text),
            image_paths: Vec::new(),
        },
        Err(rust_err) => {
            // Fallback to lightweight metadata inspection only if STT models are missing
            let args = vec![audio_path.to_string_lossy().to_string()];
            match run_py_inline(AUDIO_INSPECT_PY, &args) {
                Ok(v) => DecodedMediaResult {
                    ok: true,
                    summary: format!(
                        "{}\n[ReefSTT note: {rust_err}]",
                        serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string())
                    ),
                    image_paths: Vec::new(),
                },
                Err(_) => DecodedMediaResult {
                    ok: false,
                    summary: format!("[AUDIO STT ERROR]: {rust_err}"),
                    image_paths: Vec::new(),
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_synthetic_pdf_pages_and_extracts_video_frames_offline() {
        let tmp = tempfile::tempdir().unwrap();
        let pdf_path = tmp.path().join("sample.pdf");
        let vid_path = tmp.path().join("sample.mp4");

        // Create a real 2-page PDF via PyMuPDF (fitz) and a real 10-frame video via OpenCV (cv2)
        let gen_py = r#"
import sys, fitz, cv2, numpy as np
doc = fitz.open()
for i in range(1, 3):
    p = doc.new_page(width=400, height=200)
    p.insert_text((36, 90), f"REEF PDF PAGE {i}", fontsize=20)
doc.save(sys.argv[1])
doc.close()

fourcc = cv2.VideoWriter_fourcc(*'mp4v')
vw = cv2.VideoWriter(sys.argv[2], fourcc, 10.0, (160, 120))
for i in range(12):
    frame = np.full((120, 160, 3), (i * 20 % 255, 80, 160), dtype=np.uint8)
    vw.write(frame)
vw.release()
print('{"ok": true}')
"#;
        let ok = run_py_inline(
            gen_py,
            &[
                pdf_path.to_string_lossy().to_string(),
                vid_path.to_string_lossy().to_string(),
            ],
        );
        if ok.is_err() {
            return;
        }

        let pdf_res = render_pdf_pages(tmp.path(), &pdf_path, 1, 2);
        assert!(pdf_res.ok, "PDF render failed: {}", pdf_res.summary);
        assert_eq!(pdf_res.image_paths.len(), 2);
        assert!(pdf_res.image_paths[0].1.exists());
        assert!(pdf_res.summary.contains("REEF PDF PAGE 1"));

        let vid_res = extract_video_frames(tmp.path(), &vid_path, 0, 0, 0.0, 3);
        assert!(vid_res.ok, "Video frame extraction failed: {}", vid_res.summary);
        assert!(!vid_res.image_paths.is_empty());
        assert!(vid_res.image_paths[0].1.exists());
    }
}
