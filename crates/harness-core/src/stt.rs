//! 100% Native Rust Offline Speech-to-Text Engine (`ReefSTT 2.0.0`)
//! - Pure Rust audio container & codec decoding via `symphonia` (WAV, MP3, M4A, AAC, FLAC, OGG, MP4, MKV, WEBM) — ZERO Python, ZERO ffmpeg!
//! - Broadcast-grade DSP pipeline: DC-offset removal, Peak/RMS AGC for quiet laptop mics, adaptive energy VAD silence trimming,
//!   and 31-tap Blackman Windowed-Sinc anti-aliasing `16kHz` resampler.
//! - Dynamic 80-mel or 128-mel Slaney Log-Mel Spectrogram (`n_fft=400`, `hop_length=160`, `16kHz`).
//! - Reuses Reef's bundled `OCR/onnxruntime.dll` (AVX2/VNNI CPU & DirectML support) with multilingual `Whisper-Small` (244M)
//!   and Full `past_key_values` KV-Cache (`O(T)` incremental decode, zero cross-attention recomputation).
//! - Timestamp end-anchoring, `step == 0` EOT guard, repetition penalty (`1.18`), and `1..=8` N-gram phrase-loop blocker.
//! - Native Windows `winmm` live microphone recording with async engine pre-warming (`prewarm_stt_engine`).

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

pub const WHISPER_SAMPLE_RATE: usize = 16_000;
const WHISPER_N_FFT: usize = 400;
const WHISPER_HOP_LENGTH: usize = 160;
const WHISPER_CHUNK_SAMPLES: usize = 480_000; // 30.0s @ 16kHz
const WHISPER_N_FRAMES: usize = 3_000;
const WHISPER_MAX_VOCAB: usize = 52_000;

const TOK_EOT: i64 = 50257;
const TOK_SOT: i64 = 50258;
const TOK_LANG_START: usize = 50259; // <|en|>
const TOK_LANG_END: usize = 50358;   // exclusive upper bound of language tokens
const TOK_EN: i64 = 50259;
const TOK_VI: i64 = 50278;
const TOK_TRANSLATE: i64 = 50358;
const TOK_TRANSCRIBE: i64 = 50359;
const TOK_SOLM: i64 = 50360;
const TOK_PREV: i64 = 50361;
const TOK_NO_SPEECH: usize = 50362;
const TOK_NOTIMESTAMPS: i64 = 50363;
const TOK_TIMESTAMP_BEGIN: i64 = 50364; // <|0.00|>, each step = +0.02s up to 51864 (<|30.00|>)
const TOK_TIMESTAMP_END: i64 = 51864;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttSegment {
    pub start_sec: f64,
    pub end_sec: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SttTranscript {
    pub text: String,
    pub language: String,
    pub duration_sec: f64,
    pub elapsed_ms: u64,
    pub engine: String,
    pub segments: Vec<SttSegment>,
}

#[derive(Debug, Clone)]
pub struct SttPaths {
    pub ort_dll: PathBuf,
    pub model_name: String,
    pub encoder_onnx: PathBuf,
    pub decoder_onnx: PathBuf,
    pub decoder_past_onnx: Option<PathBuf>,
    pub tokenizer_json: PathBuf,
    pub preprocessor_json: Option<PathBuf>,
    pub n_mels_hint: usize,
}

fn find_model_files_in_dir(model_dir: &Path, dll: &Path) -> Option<SttPaths> {
    let tok = model_dir.join("tokenizer.json");
    if !tok.is_file() {
        return None;
    }

    // Allow explicit override via REEF_STT_VARIANT (e.g. "int8", "q4", "fp16", "fp32") for benchmarking/tuning
    let variant_env = std::env::var("REEF_STT_VARIANT")
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let enc_candidates: Vec<&str> = match variant_env.as_deref() {
        Some("q4") => vec!["encoder_model_q4.onnx", "encoder_model_int8.onnx", "encoder_model_fp16.onnx", "encoder_model.onnx", "encoder_model_quantized.onnx"],
        Some("fp16") => vec!["encoder_model_fp16.onnx", "encoder_model_int8.onnx", "encoder_model_q4.onnx", "encoder_model.onnx", "encoder_model_quantized.onnx"],
        Some("fp32") => vec!["encoder_model.onnx", "encoder_model_fp16.onnx", "encoder_model_int8.onnx", "encoder_model_q4.onnx"],
        _ => vec![
            "encoder_model_int8.onnx",
            "encoder_model_uint8.onnx",
            "encoder_model_q4.onnx",
            "encoder_model_fp16.onnx",
            "encoder_model.onnx",
            "encoder_model_quantized.onnx",
        ],
    };
    let enc = enc_candidates
        .iter()
        .map(|f| model_dir.join(f))
        .find(|p| p.is_file())?;

    // Prefer merged KV-cache decoder, then split (decoder_model + decoder_with_past_model), then legacy single decoder
    let merged_candidates: Vec<&str> = match variant_env.as_deref() {
        Some("q4") => vec!["decoder_model_merged_q4.onnx", "decoder_model_merged_int8.onnx", "decoder_model_merged_fp16.onnx", "decoder_model_merged.onnx"],
        Some("fp16") => vec!["decoder_model_merged_fp16.onnx", "decoder_model_merged_int8.onnx", "decoder_model_merged_q4.onnx", "decoder_model_merged.onnx"],
        Some("fp32") => vec!["decoder_model_merged.onnx", "decoder_model_merged_fp16.onnx", "decoder_model_merged_int8.onnx"],
        _ => vec![
            "decoder_model_merged_int8.onnx",
            "decoder_model_merged_uint8.onnx",
            "decoder_model_merged_q4.onnx",
            "decoder_model_merged_fp16.onnx",
            "decoder_model_merged.onnx",
            "decoder_model_merged_quantized.onnx",
        ],
    };

    let (dec, dec_past) = if let Some(merged) = merged_candidates
        .iter()
        .map(|f| model_dir.join(f))
        .find(|p| p.is_file())
    {
        (merged, None)
    } else {
        let split_pairs = [
            ("decoder_model_fp16.onnx", "decoder_with_past_model_fp16.onnx"),
            ("decoder_model_int8.onnx", "decoder_with_past_model_int8.onnx"),
            ("decoder_model_q4.onnx", "decoder_with_past_model_q4.onnx"),
            ("decoder_model.onnx", "decoder_with_past_model.onnx"),
            ("decoder_model_quantized.onnx", "decoder_with_past_model_quantized.onnx"),
        ];
        if let Some((d1, d2)) = split_pairs
            .iter()
            .map(|(a, b)| (model_dir.join(a), model_dir.join(b)))
            .find(|(a, b)| a.is_file() && b.is_file())
        {
            (d1, Some(d2))
        } else {
            let legacy = [
                "decoder_model_int8.onnx",
                "decoder_model_q4.onnx",
                "decoder_model.onnx",
                "decoder_model_quantized.onnx",
            ]
            .iter()
            .map(|f| model_dir.join(f))
            .find(|p| p.is_file())?;
            (legacy, None)
        }
    };

    let preproc = model_dir.join("preprocessor_config.json");
    let n_mels_hint = std::fs::read_to_string(&preproc)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("feature_size").and_then(Value::as_u64))
        .map(|n| n as usize)
        .filter(|&n| n == 80 || n == 128)
        .unwrap_or(80);

    let model_name = model_dir
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "whisper-small".to_string());

    Some(SttPaths {
        ort_dll: dll.to_path_buf(),
        model_name,
        encoder_onnx: enc,
        decoder_onnx: dec,
        decoder_past_onnx: dec_past,
        tokenizer_json: tok,
        preprocessor_json: if preproc.is_file() { Some(preproc) } else { None },
        n_mels_hint,
    })
}

/// Locates `OCR/onnxruntime.dll` and `STT/models/whisper-small/*` (or any valid user-installed
/// Whisper model subdir under `STT/models/*` such as `whisper-medium` / `whisper-large-v3-turbo`).
pub fn resolve_stt_paths(workspace_root: Option<&Path>) -> Option<SttPaths> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(env_dir) = std::env::var("REEF_WORKSPACE") {
        if !env_dir.trim().is_empty() {
            roots.push(PathBuf::from(env_dir));
        }
    }
    if let Some(ws) = workspace_root {
        roots.push(ws.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().skip(1).take(7) {
            roots.push(anc.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }

    for root in roots {
        let dll = root.join("OCR").join("onnxruntime.dll");
        if !dll.is_file() {
            continue;
        }
        let models_root = root.join("STT").join("models");
        if !models_root.is_dir() {
            continue;
        }
        // Priority order: whisper-small -> whisper-large-v3-turbo -> whisper-medium -> any valid subdir
        for preferred in ["whisper-small", "whisper-large-v3-turbo", "whisper-medium"] {
            let dir = models_root.join(preferred);
            if dir.is_dir() {
                if let Some(found) = find_model_files_in_dir(&dir, &dll) {
                    return Some(found);
                }
            }
        }
        if let Ok(rd) = std::fs::read_dir(&models_root) {
            let mut dirs: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect();
            dirs.sort();
            for dir in dirs {
                if let Some(found) = find_model_files_in_dir(&dir, &dll) {
                    return Some(found);
                }
            }
        }
    }
    None
}

pub fn is_stt_available(workspace_root: Option<&Path>) -> bool {
    resolve_stt_paths(workspace_root).is_some()
}

pub fn stt_engine_label(workspace_root: Option<&Path>) -> String {
    if let Some(p) = resolve_stt_paths(workspace_root) {
        let enc_tag = p
            .encoder_onnx
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let prec = if enc_tag.contains("fp16") {
            "FP16"
        } else if enc_tag.contains("q4") {
            "Q4"
        } else if enc_tag.contains("int8") || enc_tag.contains("uint8") {
            "INT8"
        } else {
            "ONNX"
        };
        format!(
            "ReefSTT 2.0.0 ({} {} KV-Cache Pure Rust + ONNX)",
            p.model_name, prec
        )
    } else {
        "Unavailable (missing STT/models/whisper-small)".to_string()
    }
}

#[cfg(windows)]
mod ffi {
    use std::ffi::c_void;
    extern "C" {
        pub fn reef_whisper_create_ex(
            ort_dll_path: *const u16,
            enc_path: *const u16,
            dec_path: *const u16,
            dec_past_path: *const u16,
            threads: i32,
            use_dml: i32,
            out_n_mels: *mut i32,
            out_num_layers: *mut i32,
            out_num_heads: *mut i32,
            out_head_dim: *mut i32,
            out_has_kv_cache: *mut i32,
            out_using_dml: *mut i32,
            err_buf: *mut u8,
            err_cap: i32,
        ) -> *mut c_void;
        pub fn reef_whisper_encode_ex(
            ctx: *mut c_void,
            mel_data: *const f32,
            n_mels: i32,
            n_frames: i32,
            out_hidden: *mut f32,
            max_out_elems: i32,
            out_frames: *mut i32,
            out_dim: *mut i32,
            err_buf: *mut u8,
            err_cap: i32,
        ) -> i32;
        pub fn reef_whisper_prefill(
            ctx: *mut c_void,
            input_ids: *const i64,
            seq_len: i32,
            hidden: *const f32,
            hidden_frames: i32,
            hidden_dim: i32,
            out_last_logits: *mut f32,
            max_vocab: i32,
            out_vocab_size: *mut i32,
            err_buf: *mut u8,
            err_cap: i32,
        ) -> i32;
        pub fn reef_whisper_decode_next(
            ctx: *mut c_void,
            next_token_id: i64,
            out_logits: *mut f32,
            max_vocab: i32,
            out_vocab_size: *mut i32,
            err_buf: *mut u8,
            err_cap: i32,
        ) -> i32;
        pub fn reef_whisper_reset_kv(ctx: *mut c_void);
        pub fn reef_whisper_destroy(ctx: *mut c_void);
    }
}

#[cfg(windows)]
fn to_wide_null(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let mut v: Vec<u16> = path.as_os_str().encode_wide().collect();
    v.push(0);
    v
}

fn c_err_string(buf: &[u8]) -> String {
    let end = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..end]).trim().to_string()
}

/// Pure Rust GPT-2 byte-level BPE decoder loaded from Whisper's `tokenizer.json`.
struct WhisperTokenizer {
    id_to_piece: Vec<String>,
    lang_code_to_id: HashMap<String, i64>,
    id_to_lang_code: HashMap<i64, String>,
    byte_decoder: HashMap<char, u8>,
}

impl WhisperTokenizer {
    fn load(path: &Path) -> Result<Self, String> {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("failed to read tokenizer.json: {e}"))?;
        let val: Value = serde_json::from_str(&raw)
            .map_err(|e| format!("invalid tokenizer.json: {e}"))?;

        let mut id_to_piece = vec![String::new(); WHISPER_MAX_VOCAB];
        if let Some(vocab) = val.pointer("/model/vocab").and_then(Value::as_object) {
            for (piece, id_v) in vocab {
                if let Some(id) = id_v.as_u64() {
                    let idx = id as usize;
                    if idx < id_to_piece.len() {
                        id_to_piece[idx] = piece.clone();
                    }
                }
            }
        }
        let mut lang_code_to_id = HashMap::new();
        let mut id_to_lang_code = HashMap::new();
        if let Some(added) = val.get("added_tokens").and_then(Value::as_array) {
            for item in added {
                let id = item.get("id").and_then(Value::as_i64).unwrap_or(-1);
                let content = item.get("content").and_then(Value::as_str).unwrap_or("");
                if id >= 0 && (id as usize) < id_to_piece.len() && id_to_piece[id as usize].is_empty() {
                    id_to_piece[id as usize] = content.to_string();
                }
                if (TOK_LANG_START as i64..TOK_LANG_END as i64).contains(&id)
                    && content.starts_with("<|")
                    && content.ends_with("|>")
                {
                    let code = content[2..content.len() - 2].to_string();
                    lang_code_to_id.insert(code.clone(), id);
                    id_to_lang_code.insert(id, code);
                }
            }
        }

        Ok(Self {
            id_to_piece,
            lang_code_to_id,
            id_to_lang_code,
            byte_decoder: build_gpt2_byte_decoder(),
        })
    }

    fn decode_tokens(&self, tokens: &[i64]) -> String {
        let mut raw_bytes: Vec<u8> = Vec::new();
        for &tid in tokens {
            if tid < 0 || tid >= TOK_EOT {
                continue; // skip special & timestamp tokens cleanly
            }
            let piece = &self.id_to_piece[tid as usize];
            for ch in piece.chars() {
                if let Some(&b) = self.byte_decoder.get(&ch) {
                    raw_bytes.push(b);
                } else {
                    let mut tmp = [0u8; 4];
                    raw_bytes.extend_from_slice(ch.encode_utf8(&mut tmp).as_bytes());
                }
            }
        }
        String::from_utf8_lossy(&raw_bytes).trim().to_string()
    }

    fn resolve_language_token(&self, lang: &str) -> Option<(i64, String)> {
        let norm = lang.trim().to_ascii_lowercase();
        if norm.is_empty() || norm == "auto" {
            return None;
        }
        let code = match norm.as_str() {
            "vietnamese" | "vie" | "vi-vn" => "vi",
            "english" | "eng" | "en-us" | "en-gb" => "en",
            other => other,
        };
        if let Some(&id) = self.lang_code_to_id.get(code) {
            return Some((id, code.to_string()));
        }
        match code {
            "vi" => Some((TOK_VI, "vi".into())),
            "en" => Some((TOK_EN, "en".into())),
            _ => None,
        }
    }
}

/// Exact inverse of OpenAI GPT-2 / Whisper `bytes_to_unicode()`.
fn build_gpt2_byte_decoder() -> HashMap<char, u8> {
    let mut bs: Vec<u32> = Vec::new();
    for b in b'!'..=b'~' {
        bs.push(b as u32);
    }
    for b in 0xA1u32..=0xACu32 {
        bs.push(b);
    }
    for b in 0xAEu32..=0xFFu32 {
        bs.push(b);
    }
    let mut cs = bs.clone();
    let mut n = 0u32;
    for b in 0u32..256u32 {
        if !bs.contains(&b) {
            bs.push(b);
            cs.push(256 + n);
            n += 1;
        }
    }
    let mut map = HashMap::with_capacity(256);
    for (b, c) in bs.into_iter().zip(cs.into_iter()) {
        if let Some(ch) = char::from_u32(c) {
            map.insert(ch, b as u8);
        }
    }
    map
}

/// Exact Slaney-scale N-mel filterbank matching OpenAI Whisper (`n_mels = 80` or `128`, `n_freqs = 201`).
fn build_whisper_mel_filters(n_mels: usize) -> Vec<f32> {
    const N_FREQS: usize = WHISPER_N_FFT / 2 + 1; // 201
    let sr = WHISPER_SAMPLE_RATE as f64;
    let f_min = 0.0f64;
    let f_max = sr / 2.0; // 8000.0

    let hz_to_mel = |f: f64| -> f64 {
        let f_sp = 200.0 / 3.0;
        let min_log_hz = 1000.0;
        let min_log_mel = min_log_hz / f_sp;
        let logstep = (6.4f64).ln() / 27.0;
        if f >= min_log_hz {
            min_log_mel + (f / min_log_hz).ln() / logstep
        } else {
            f / f_sp
        }
    };
    let mel_to_hz = |m: f64| -> f64 {
        let f_sp = 200.0 / 3.0;
        let min_log_hz = 1000.0;
        let min_log_mel = min_log_hz / f_sp;
        let logstep = (6.4f64).ln() / 27.0;
        if m >= min_log_mel {
            min_log_hz * (logstep * (m - min_log_mel)).exp()
        } else {
            m * f_sp
        }
    };

    let m_min = hz_to_mel(f_min);
    let m_max = hz_to_mel(f_max);
    let mut f_pts = Vec::with_capacity(n_mels + 2);
    for i in 0..(n_mels + 2) {
        let m = m_min + (m_max - m_min) * (i as f64) / ((n_mels + 1) as f64);
        f_pts.push(mel_to_hz(m));
    }

    let mut fft_freqs = Vec::with_capacity(N_FREQS);
    for k in 0..N_FREQS {
        fft_freqs.push((k as f64) * (sr / 2.0) / ((N_FREQS - 1) as f64));
    }

    let mut weights = vec![0.0f32; n_mels * N_FREQS];
    for m in 0..n_mels {
        let f_left = f_pts[m];
        let f_center = f_pts[m + 1];
        let f_right = f_pts[m + 2];
        let enorm = 2.0 / (f_right - f_left);
        for k in 0..N_FREQS {
            let f = fft_freqs[k];
            let lower = (f - f_left) / (f_center - f_left);
            let upper = (f_right - f) / (f_right - f_center);
            let w = lower.min(upper).max(0.0) * enorm;
            weights[m * N_FREQS + k] = w as f32;
        }
    }
    weights
}

struct WhisperDsp {
    n_mels: usize,
    hann: [f32; WHISPER_N_FFT],
    mel_filters: Vec<f32>, // [n_mels * 201]
    cos25: [[f32; 25]; 25],
    sin25: [[f32; 25]; 25],
    tw_cos: [[f32; 25]; 16],
    tw_sin: [[f32; 25]; 16],
}

impl WhisperDsp {
    fn new(n_mels: usize) -> Self {
        let n_mels = if n_mels == 128 { 128 } else { 80 };
        let mut hann = [0.0f32; WHISPER_N_FFT];
        for (i, h) in hann.iter_mut().enumerate() {
            *h = (0.5 * (1.0 - (2.0 * PI * (i as f64) / (WHISPER_N_FFT as f64)).cos())) as f32;
        }
        let mut cos25 = [[0.0f32; 25]; 25];
        let mut sin25 = [[0.0f32; 25]; 25];
        for k in 0..25 {
            for n in 0..25 {
                let a = -2.0 * PI * ((k * n) as f64) / 25.0;
                cos25[k][n] = a.cos() as f32;
                sin25[k][n] = a.sin() as f32;
            }
        }
        let mut tw_cos = [[0.0f32; 25]; 16];
        let mut tw_sin = [[0.0f32; 25]; 16];
        for r in 0..16 {
            for k2 in 0..25 {
                let a = -2.0 * PI * ((r * k2) as f64) / 400.0;
                tw_cos[r][k2] = a.cos() as f32;
                tw_sin[r][k2] = a.sin() as f32;
            }
        }
        Self {
            n_mels,
            hann,
            mel_filters: build_whisper_mel_filters(n_mels),
            cos25,
            sin25,
            tw_cos,
            tw_sin,
        }
    }

    fn power_spectrum_400(&self, x: &[f32; WHISPER_N_FFT], out_mag2: &mut [f32; 201]) {
        let mut stage_re = [[0.0f32; 25]; 16];
        let mut stage_im = [[0.0f32; 25]; 16];
        for r in 0..16 {
            let mut row = [0.0f32; 25];
            for m in 0..25 {
                row[m] = x[16 * m + r];
            }
            for k2 in 0..25 {
                let mut re = 0.0f32;
                let mut im = 0.0f32;
                let c_row = &self.cos25[k2];
                let s_row = &self.sin25[k2];
                for m in 0..25 {
                    let v = row[m];
                    re += v * c_row[m];
                    im += v * s_row[m];
                }
                let wc = self.tw_cos[r][k2];
                let ws = self.tw_sin[r][k2];
                stage_re[r][k2] = re * wc - im * ws;
                stage_im[r][k2] = re * ws + im * wc;
            }
        }

        for k2 in 0..25 {
            let mut a_re = [0.0f32; 16];
            let mut a_im = [0.0f32; 16];
            const BITREV16: [usize; 16] = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
            for i in 0..16 {
                let j = BITREV16[i];
                a_re[i] = stage_re[j][k2];
                a_im[i] = stage_im[j][k2];
            }
            let mut len = 2usize;
            while len <= 16 {
                let half = len / 2;
                let ang = -2.0 * PI / (len as f64);
                let wlen_re = ang.cos() as f32;
                let wlen_im = ang.sin() as f32;
                let mut i = 0;
                while i < 16 {
                    let mut w_re = 1.0f32;
                    let mut w_im = 0.0f32;
                    for j in 0..half {
                        let u_re = a_re[i + j];
                        let u_im = a_im[i + j];
                        let v_re = a_re[i + j + half] * w_re - a_im[i + j + half] * w_im;
                        let v_im = a_re[i + j + half] * w_im + a_im[i + j + half] * w_re;
                        a_re[i + j] = u_re + v_re;
                        a_im[i + j] = u_im + v_im;
                        a_re[i + j + half] = u_re - v_re;
                        a_im[i + j + half] = u_im - v_im;
                        let nw_re = w_re * wlen_re - w_im * wlen_im;
                        let nw_im = w_re * wlen_im + w_im * wlen_re;
                        w_re = nw_re;
                        w_im = nw_im;
                    }
                    i += len;
                }
                len <<= 1;
            }
            for k1 in 0..16 {
                let k = k2 + 25 * k1;
                if k <= 200 {
                    out_mag2[k] = a_re[k1] * a_re[k1] + a_im[k1] * a_im[k1];
                }
            }
        }
    }

    /// Computes exact Whisper `[n_mels, 3000]` normalized log-mel spectrogram for a <=30s 16kHz mono chunk.
    fn compute_log_mel(&self, chunk: &[f32]) -> Vec<f32> {
        let mut padded_chunk = vec![0.0f32; WHISPER_CHUNK_SAMPLES];
        let copy_len = chunk.len().min(WHISPER_CHUNK_SAMPLES);
        padded_chunk[..copy_len].copy_from_slice(&chunk[..copy_len]);

        let pad = WHISPER_N_FFT / 2;
        let mut sig = vec![0.0f32; WHISPER_CHUNK_SAMPLES + 2 * pad];
        for i in 0..pad {
            sig[i] = padded_chunk[pad - i];
        }
        sig[pad..pad + WHISPER_CHUNK_SAMPLES].copy_from_slice(&padded_chunk);
        for i in 0..pad {
            sig[pad + WHISPER_CHUNK_SAMPLES + i] = padded_chunk[WHISPER_CHUNK_SAMPLES - 2 - i];
        }

        let mut mel = vec![0.0f32; self.n_mels * WHISPER_N_FRAMES];
        let mut frame = [0.0f32; WHISPER_N_FFT];
        let mut mag2 = [0.0f32; 201];
        let mut max_log = f32::NEG_INFINITY;

        let active_frames = ((copy_len + WHISPER_N_FFT) / WHISPER_HOP_LENGTH + 2).min(WHISPER_N_FRAMES);
        let floor_log10 = (1e-10f32).log10();

        for t in 0..WHISPER_N_FRAMES {
            if t >= active_frames {
                for m in 0..self.n_mels {
                    mel[m * WHISPER_N_FRAMES + t] = floor_log10;
                }
                if floor_log10 > max_log {
                    max_log = floor_log10;
                }
                continue;
            }
            let start = t * WHISPER_HOP_LENGTH;
            for i in 0..WHISPER_N_FFT {
                frame[i] = sig[start + i] * self.hann[i];
            }
            self.power_spectrum_400(&frame, &mut mag2);
            for m in 0..self.n_mels {
                let filt = &self.mel_filters[m * 201..(m + 1) * 201];
                let mut sum = 0.0f32;
                for k in 0..201 {
                    sum += filt[k] * mag2[k];
                }
                let lv = sum.max(1e-10).log10();
                if lv > max_log {
                    max_log = lv;
                }
                mel[m * WHISPER_N_FRAMES + t] = lv;
            }
        }

        // Standard OpenAI Whisper dynamic-range clamp [max_log - 8.0, max_log] -> normalized
        let min_clamp = max_log - 8.0;
        for v in &mut mel {
            *v = (v.max(min_clamp) + 4.0) / 4.0;
        }
        mel
    }
}

/// R-08: 31-tap Blackman Windowed-Sinc anti-aliasing resampler (`f_c = 0.46 * min(src, dst)`).
/// Eliminates Nyquist aliasing when downsampling 44.1kHz / 48kHz mic & media tracks to 16kHz.
pub fn resample_sinc_16k(input: &[f32], src_rate: usize, dst_rate: usize) -> Vec<f32> {
    if src_rate == dst_rate || input.is_empty() || src_rate == 0 || dst_rate == 0 {
        return input.to_vec();
    }
    let ratio = (src_rate as f64) / (dst_rate as f64);
    let out_len = ((input.len() as f64) / ratio).ceil().max(1.0) as usize;
    let cutoff = 0.46 * (dst_rate.min(src_rate) as f64) / (src_rate as f64); // normalized to src_rate
    const HALF_TAPS: isize = 15; // 31 taps total (-15..=+15)
    const FULL_SPAN: f64 = 30.0;

    let mut out = Vec::with_capacity(out_len);
    let in_len = input.len() as isize;
    for i in 0..out_len {
        let center = (i as f64) * ratio;
        let base = center.floor() as isize;
        let mut acc = 0.0f64;
        let mut w_sum = 0.0f64;
        for k in -HALF_TAPS..=HALF_TAPS {
            let idx = base + k;
            if idx < 0 || idx >= in_len {
                continue;
            }
            let x = (idx as f64) - center;
            let sinc = if x.abs() < 1e-9 {
                2.0 * cutoff
            } else {
                let px = 2.0 * PI * cutoff * x;
                px.sin() / (PI * x)
            };
            // Blackman window over [-HALF_TAPS, +HALF_TAPS]
            let u = ((x + (HALF_TAPS as f64)) / FULL_SPAN).clamp(0.0, 1.0);
            let win = 0.42 - 0.5 * (2.0 * PI * u).cos() + 0.08 * (4.0 * PI * u).cos();
            let w = sinc * win;
            acc += (input[idx as usize] as f64) * w;
            w_sum += w;
        }
        out.push(if w_sum.abs() > 1e-9 { (acc / w_sum) as f32 } else { 0.0 });
    }
    out
}

/// R-08: Removes DC-offset and applies smart Peak/RMS AGC (max 28x gain + soft tanh knee)
/// so quiet laptop microphones (`-35 dBFS`) match Whisper's training loudness distribution
/// without amplifying pure background silence.
pub fn preprocess_speech_pcm(pcm: &mut [f32]) {
    if pcm.is_empty() {
        return;
    }
    // 1. Subtract DC mean
    let mean = (pcm.iter().map(|&s| s as f64).sum::<f64>() / (pcm.len() as f64)) as f32;
    let mut peak = 0.0f32;
    for s in pcm.iter_mut() {
        *s -= mean;
        let a = s.abs();
        if a > peak {
            peak = a;
        }
    }
    // 2. Smart AGC only when genuine speech energy is present (`peak > 0.008`)
    if peak > 0.008 && peak < 0.85 {
        let gain = (0.85 / peak).min(28.0);
        for s in pcm.iter_mut() {
            let v = *s * gain;
            // Gentle soft-clipping knee above 0.92 prevents harsh harmonic distortion
            *s = if v.abs() > 0.92 {
                0.95 * (v / 0.95).tanh()
            } else {
                v
            };
        }
    }
}

/// R-08: Adaptive 20ms-frame energy VAD trimming leading & trailing silence while preserving
/// natural 200ms lead / 240ms tail padding. Returns empty vec on pure silence (preventing hallucinations).
pub fn trim_silence_vad(pcm: &[f32]) -> Vec<f32> {
    if pcm.is_empty() {
        return Vec::new();
    }
    const FRAME_SAMPLES: usize = 320; // 20ms @ 16kHz
    let n_frames = pcm.len() / FRAME_SAMPLES;
    if n_frames == 0 {
        let rms = (pcm.iter().map(|&s| s * s).sum::<f32>() / (pcm.len() as f32)).sqrt();
        return if rms >= 0.008 { pcm.to_vec() } else { Vec::new() };
    }

    let mut frame_rms: Vec<f32> = Vec::with_capacity(n_frames);
    let mut max_rms = 0.0f32;
    for f in 0..n_frames {
        let sl = &pcm[f * FRAME_SAMPLES..(f + 1) * FRAME_SAMPLES];
        let r = (sl.iter().map(|&s| s * s).sum::<f32>() / (FRAME_SAMPLES as f32)).sqrt();
        if r > max_rms {
            max_rms = r;
        }
        frame_rms.push(r);
    }

    // Pure silence / ultra-quiet noise floor -> fast empty exit
    if max_rms < 0.008 {
        return Vec::new();
    }

    let mut sorted = frame_rms.clone();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p15_idx = ((sorted.len() as f64) * 0.15) as usize;
    let noise_floor = sorted.get(p15_idx).copied().unwrap_or(0.002);
    let thresh = (noise_floor * 3.5).max(max_rms * 0.08).clamp(0.006, 0.045);

    let first_active = frame_rms.iter().position(|&r| r >= thresh);
    let last_active = frame_rms.iter().rposition(|&r| r >= thresh);
    let (Some(first_f), Some(last_f)) = (first_active, last_active) else {
        return Vec::new();
    };

    // Keep natural 200ms (10 frames) lead + 240ms (12 frames) tail padding
    let start_sample = first_f.saturating_sub(10) * FRAME_SAMPLES;
    let end_sample = ((last_f + 1 + 12) * FRAME_SAMPLES).min(pcm.len());
    pcm[start_sample..end_sample].to_vec()
}

/// R-09 / Stage-3 Generalized Guard: Detects any repeating N-gram phrase cycle
/// (`L = 1..=24` BPE tokens repeating `>= 3` consecutive times — catches both short word stutters
/// and long multi-word Whisper hallucination phrases caused by language mismatch or silence)
/// at the end of emitted non-timestamp tokens and strips the redundant tail cleanly.
pub fn detect_and_strip_ngram_loop(text_tokens: &mut Vec<i64>) -> bool {
    let n = text_tokens.len();
    for pat_len in 1..=24usize {
        if n >= pat_len * 3 {
            let a = &text_tokens[n - pat_len * 3..n - pat_len * 2];
            let b = &text_tokens[n - pat_len * 2..n - pat_len];
            let c = &text_tokens[n - pat_len..n];
            if a == b && b == c {
                // Keep 1 occurrence and drop the 2 redundant repeated cycles
                text_tokens.truncate(n - pat_len * 2);
                return true;
            }
        }
    }
    false
}

/// Decodes ANY supported audio/video file (WAV, MP3, M4A, AAC, FLAC, OGG, MP4, MKV, WEBM)
/// into 16kHz mono `f32` PCM in 100% pure Rust using `symphonia` + Windowed-Sinc anti-aliasing resampler.
pub fn decode_audio_to_16k_mono(path: &Path) -> Result<(Vec<f32>, f64), String> {
    let file = File::open(path).map_err(|e| format!("failed to open '{}': {e}", path.display()))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
        hint.with_extension(ext);
    }

    let probed = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default())
        .map_err(|e| format!("unsupported audio/video container '{}': {e}", path.display()))?;
    let mut format = probed.format;

    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL && t.codec_params.sample_rate.is_some())
        .ok_or_else(|| "no decodable audio track found in media file".to_string())?;
    let track_id = track.id;
    let src_rate = track.codec_params.sample_rate.unwrap_or(16_000) as usize;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("failed to create audio decoder: {e}"))?;

    let mut mono_src: Vec<f32> = Vec::new();
    let mut sample_buf: Option<SampleBuffer<f32>> = None;

    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(_)) | Err(SymphoniaError::ResetRequired) => break,
            Err(_) => break,
        };
        if packet.track_id() != track_id {
            continue;
        }
        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec = *decoded.spec();
                let channels = spec.channels.count().max(1);
                let cap = decoded.capacity() as u64;
                let buf = sample_buf.get_or_insert_with(|| SampleBuffer::<f32>::new(cap, spec));
                if buf.capacity() < decoded.frames() * channels {
                    *buf = SampleBuffer::<f32>::new(cap, spec);
                }
                buf.copy_interleaved_ref(decoded);
                let samples = buf.samples();
                if channels == 1 {
                    mono_src.extend_from_slice(samples);
                } else {
                    for frame in samples.chunks_exact(channels) {
                        let sum: f32 = frame.iter().copied().sum();
                        mono_src.push(sum / (channels as f32));
                    }
                }
            }
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(_) => break,
        }
    }

    if mono_src.is_empty() {
        return Err("audio track contained 0 decoded samples".into());
    }

    let duration_sec = (mono_src.len() as f64) / (src_rate as f64);
    let pcm_16k = resample_sinc_16k(&mono_src, src_rate, WHISPER_SAMPLE_RATE);
    Ok((pcm_16k, duration_sec))
}

#[cfg(windows)]
struct CachedWhisperEngine {
    ctx: *mut std::ffi::c_void,
    tokenizer: WhisperTokenizer,
    dsp: WhisperDsp,
    n_mels: usize,
    has_kv_cache: bool,
    engine_label: String,
}

#[cfg(windows)]
unsafe impl Send for CachedWhisperEngine {}

#[cfg(windows)]
impl Drop for CachedWhisperEngine {
    fn drop(&mut self) {
        if !self.ctx.is_null() {
            unsafe { ffi::reef_whisper_destroy(self.ctx) };
            self.ctx = std::ptr::null_mut();
        }
    }
}

#[cfg(windows)]
static STT_ENGINE_CACHE: OnceLock<Mutex<Option<CachedWhisperEngine>>> = OnceLock::new();

/// Clears cached engine (used when switching variants in benchmarks/tests).
#[cfg(windows)]
pub fn reset_stt_engine_cache() {
    if let Some(slot) = STT_ENGINE_CACHE.get() {
        if let Ok(mut g) = slot.lock() {
            *g = None;
        }
    }
}

#[cfg(windows)]
fn with_engine<F, R>(workspace_root: Option<&Path>, f: F) -> Result<R, String>
where
    F: FnOnce(&mut CachedWhisperEngine) -> Result<R, String>,
{
    let slot = STT_ENGINE_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = slot.lock().map_err(|_| "STT engine mutex poisoned".to_string())?;
    if guard.is_none() {
        let paths = resolve_stt_paths(workspace_root).ok_or_else(|| {
            "ReefSTT 2.0 models not found. Expected OCR/onnxruntime.dll and STT/models/whisper-small/*.onnx".to_string()
        })?;
        let tokenizer = WhisperTokenizer::load(&paths.tokenizer_json)?;
        let dll_w = to_wide_null(&paths.ort_dll);
        let enc_w = to_wide_null(&paths.encoder_onnx);
        let dec_w = to_wide_null(&paths.decoder_onnx);
        let dec_past_w = paths.decoder_past_onnx.as_ref().map(|p| to_wide_null(p));
        let threads = std::env::var("REEF_STT_THREADS")
            .ok()
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or_else(|| {
                // Empirical sweet spot on hybrid P/E-core desktop CPUs: 4 threads saturates L2/L3
                // bandwidth for O(1) KV-cached seq_len=1 decode (~18 ms/step) without spin-lock
                // contention across E-cores (8-12 threads degrades to 60-110 ms/step).
                std::thread::available_parallelism()
                    .map(|n| n.get().clamp(2, 4) as i32)
                    .unwrap_or(4)
            });

        // Default to DML=1 (Encoder on DirectML GPU ~95ms with automatic safe CPU AVX2 fallback
        // inside ort_whisper_shim.c; KV-cache decoder always stays on deterministic CPU AVX2).
        let use_dml = std::env::var("REEF_STT_DML")
            .ok()
            .and_then(|s| s.parse::<i32>().ok())
            .unwrap_or(1);

        let mut out_n_mels = paths.n_mels_hint as i32;
        let mut out_num_layers = 0i32;
        let mut out_num_heads = 0i32;
        let mut out_head_dim = 0i32;
        let mut out_has_kv = 0i32;
        let mut out_using_dml = 0i32;
        let mut err_buf = [0u8; 512];

        let ctx = unsafe {
            ffi::reef_whisper_create_ex(
                dll_w.as_ptr(),
                enc_w.as_ptr(),
                dec_w.as_ptr(),
                dec_past_w
                    .as_ref()
                    .map(|v| v.as_ptr())
                    .unwrap_or(std::ptr::null()),
                threads,
                use_dml,
                &mut out_n_mels,
                &mut out_num_layers,
                &mut out_num_heads,
                &mut out_head_dim,
                &mut out_has_kv,
                &mut out_using_dml,
                err_buf.as_mut_ptr(),
                err_buf.len() as i32,
            )
        };
        if ctx.is_null() {
            return Err(format!("ReefSTT 2.0 init failed: {}", c_err_string(&err_buf)));
        }
        let n_mels = if out_n_mels == 128 || paths.n_mels_hint == 128 {
            128
        } else {
            80
        };
        let accel = if out_using_dml > 0 { "DirectML" } else { "CPU AVX2" };
        let kv_tag = if out_has_kv > 0 { "KV-Cache" } else { "Legacy" };
        let engine_label = format!(
            "ReefSTT 2.0.0 ({} {}L {} {})",
            paths.model_name, out_num_layers, kv_tag, accel
        );
        *guard = Some(CachedWhisperEngine {
            ctx,
            tokenizer,
            dsp: WhisperDsp::new(n_mels),
            n_mels,
            has_kv_cache: out_has_kv > 0,
            engine_label,
        });
    }
    f(guard.as_mut().unwrap())
}

/// R-10: Pre-warms `STT_ENGINE_CACHE` asynchronously (called when user starts mic recording)
/// AND compiles DirectML encoder shaders with a silent dummy pass so the VERY FIRST spoken
/// utterance hits full warm GPU latency (`~95 ms` encoder) with `0 ms` cold init delay.
#[cfg(windows)]
pub fn prewarm_stt_engine(workspace_root: Option<&Path>) -> bool {
    with_engine(workspace_root, |eng| {
        let zeros = vec![0.0f32; eng.n_mels * WHISPER_N_FRAMES];
        let mut hidden = vec![0.0f32; 1500 * 1280];
        let mut hf = 0i32;
        let mut hd = 0i32;
        let mut err = [0u8; 256];
        let _ = unsafe {
            ffi::reef_whisper_encode_ex(
                eng.ctx,
                zeros.as_ptr(),
                eng.n_mels as i32,
                WHISPER_N_FRAMES as i32,
                hidden.as_mut_ptr(),
                hidden.len() as i32,
                &mut hf,
                &mut hd,
                err.as_mut_ptr(),
                err.len() as i32,
            )
        };
        Ok(true)
    })
    .unwrap_or(false)
}

#[cfg(not(windows))]
pub fn prewarm_stt_engine(_workspace_root: Option<&Path>) -> bool {
    false
}

/// Computes softmax probability of `target_idx` across `logits[..vlen]`.
fn softmax_prob_at(logits: &[f32], target_idx: usize) -> f32 {
    if target_idx >= logits.len() {
        return 0.0;
    }
    let max_v = logits
        .iter()
        .copied()
        .fold(f32::NEG_INFINITY, f32::max);
    if !max_v.is_finite() {
        return 0.0;
    }
    let mut denom = 0.0f64;
    for &v in logits {
        if v.is_finite() {
            denom += ((v - max_v) as f64).exp();
        }
    }
    if denom <= 0.0 {
        return 0.0;
    }
    (((logits[target_idx] - max_v) as f64).exp() / denom) as f32
}

/// R-09 #4: Softmax-calibrated auto language selector.
/// Picks the highest-probability language token across `TOK_LANG_START..TOK_LANG_END`;
/// on very short/noisy clips (`< 1.8s`) where a rare language wins with low confidence (`< 0.55`),
/// falls back to the higher-logit of `vi` vs `en` to prevent mis-locking onto obscure languages.
fn select_auto_language_id(logits_up_to_lang_end: &[f32], chunk_dur: f64) -> usize {
    let lim = logits_up_to_lang_end.len().min(TOK_LANG_END);
    if lim <= TOK_LANG_START {
        return TOK_EN as usize;
    }
    let lang_slice = &logits_up_to_lang_end[TOK_LANG_START..lim];
    let mut best_rel = 0usize;
    let mut best_val = f32::NEG_INFINITY;
    for (i, &v) in lang_slice.iter().enumerate() {
        if v > best_val {
            best_val = v;
            best_rel = i;
        }
    }
    let best_id = TOK_LANG_START + best_rel;
    if best_id == (TOK_VI as usize) || best_id == (TOK_EN as usize) {
        return best_id;
    }
    let best_prob = softmax_prob_at(lang_slice, best_rel);
    if chunk_dur < 1.8 && best_prob < 0.55 && (TOK_VI as usize) < lim && (TOK_EN as usize) < lim {
        if logits_up_to_lang_end[TOK_VI as usize] >= logits_up_to_lang_end[TOK_EN as usize] {
            return TOK_VI as usize;
        } else {
            return TOK_EN as usize;
        }
    }
    best_id
}

/// Transcribes raw 16kHz mono `f32` PCM samples offline in pure Rust + ONNX Runtime KV-Cache.
/// If an explicit non-auto `language_hint` trips the hallucination phrase-loop guard (classic
/// Whisper failure mode when the caller guesses the wrong language for an audio file),
/// automatically retries once with `auto` language detection and returns the clean transcript
/// if a different language decodes cleanly without looping.
#[cfg(windows)]
pub fn transcribe_pcm_16k(
    workspace_root: Option<&Path>,
    raw_pcm_16k: &[f32],
    language_hint: Option<&str>,
) -> Result<SttTranscript, String> {
    let t0 = std::time::Instant::now();
    let explicit_lang_requested = language_hint
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        .is_some();

    let (primary, loop_hit) =
        transcribe_pcm_16k_inner(workspace_root, raw_pcm_16k, language_hint, t0)?;

    if loop_hit && explicit_lang_requested {
        if let Ok((auto_tr, auto_loop)) =
            transcribe_pcm_16k_inner(workspace_root, raw_pcm_16k, None, t0)
        {
            if !auto_loop
                && !auto_tr.text.trim().is_empty()
                && !auto_tr.language.eq_ignore_ascii_case(&primary.language)
            {
                return Ok(auto_tr);
            }
        }
    }
    Ok(primary)
}

#[cfg(windows)]
fn transcribe_pcm_16k_inner(
    workspace_root: Option<&Path>,
    raw_pcm_16k: &[f32],
    language_hint: Option<&str>,
    t0: std::time::Instant,
) -> Result<(SttTranscript, bool), String> {
    let orig_duration_sec = (raw_pcm_16k.len() as f64) / (WHISPER_SAMPLE_RATE as f64);
    if raw_pcm_16k.is_empty() {
        return Ok((
            SttTranscript {
                text: String::new(),
                language: language_hint.unwrap_or("auto").to_string(),
                duration_sec: 0.0,
                elapsed_ms: 0,
                engine: stt_engine_label(workspace_root),
                segments: Vec::new(),
            },
            false,
        ));
    }

    // R-08: DC-offset removal + Peak/RMS AGC + Adaptive VAD silence trimming
    let mut cleaned = raw_pcm_16k.to_vec();
    preprocess_speech_pcm(&mut cleaned);
    let trimmed = trim_silence_vad(&cleaned);
    if trimmed.is_empty() {
        return Ok((
            SttTranscript {
                text: String::new(),
                language: language_hint.unwrap_or("auto").to_string(),
                duration_sec: (orig_duration_sec * 100.0).round() / 100.0,
                elapsed_ms: t0.elapsed().as_millis() as u64,
                engine: stt_engine_label(workspace_root),
                segments: Vec::new(),
            },
            false,
        ));
    }

    with_engine(workspace_root, |eng| {
        let mut hidden_buf = vec![0.0f32; 1500 * 1280]; // supports base (512), small (768), medium (1024), large (1280)
        let mut logits_buf = vec![0.0f32; WHISPER_MAX_VOCAB];
        let mut err_buf = [0u8; 512];

        let mut detected_lang_tok: Option<(i64, String)> =
            language_hint.and_then(|l| eng.tokenizer.resolve_language_token(l));
        let mut any_loop_detected = false;

        let mut segments = Vec::new();
        let mut full_parts = Vec::new();
        let mut offset = 0usize;
        let profile = std::env::var("REEF_STT_PROFILE").ok().as_deref() == Some("1");
        let t_pre_chunks = t0.elapsed().as_millis();

        while offset < trimmed.len() {
            let end = (offset + WHISPER_CHUNK_SAMPLES).min(trimmed.len());
            let chunk = &trimmed[offset..end];
            let chunk_dur = (chunk.len() as f64) / (WHISPER_SAMPLE_RATE as f64);
            let start_sec = (offset as f64) / (WHISPER_SAMPLE_RATE as f64);
            let end_sec = (end as f64) / (WHISPER_SAMPLE_RATE as f64);
            offset = end;

            let rms =
                (chunk.iter().map(|&s| s * s).sum::<f32>() / (chunk.len().max(1) as f32)).sqrt();
            if rms < 0.002 {
                continue;
            }

            let t_mel = std::time::Instant::now();
            let mel = eng.dsp.compute_log_mel(chunk);
            let mel_ms = t_mel.elapsed().as_millis();

            let t_enc = std::time::Instant::now();
            let mut hidden_frames = 0i32;
            let mut hidden_dim = 0i32;
            let enc_rc = unsafe {
                ffi::reef_whisper_encode_ex(
                    eng.ctx,
                    mel.as_ptr(),
                    eng.n_mels as i32,
                    WHISPER_N_FRAMES as i32,
                    hidden_buf.as_mut_ptr(),
                    hidden_buf.len() as i32,
                    &mut hidden_frames,
                    &mut hidden_dim,
                    err_buf.as_mut_ptr(),
                    err_buf.len() as i32,
                )
            };
            if enc_rc != 0 {
                return Err(format!("Whisper encoder failed: {}", c_err_string(&err_buf)));
            }
            let enc_ms = t_enc.elapsed().as_millis();
            let t_pref = std::time::Instant::now();

            let mut vocab = 0i32;
            let mut seq_fallback: Vec<i64> = Vec::new();

            // R-07 + R-09: Zero-waste single cross-attention prefill!
            // If language is "auto" & KV-cache is active: prefill [TOK_SOT] ONCE -> detect lang ->
            // incrementally feed lang_id + TOK_TRANSCRIBE through KV-cache (saves full prefill pass!).
            if eng.has_kv_cache {
                if let Some((lang_id, _)) = detected_lang_tok.clone() {
                    let prompt_ids = [TOK_SOT, lang_id, TOK_TRANSCRIBE];
                    let rc = unsafe {
                        ffi::reef_whisper_prefill(
                            eng.ctx,
                            prompt_ids.as_ptr(),
                            prompt_ids.len() as i32,
                            hidden_buf.as_ptr(),
                            hidden_frames,
                            hidden_dim,
                            logits_buf.as_mut_ptr(),
                            WHISPER_MAX_VOCAB as i32,
                            &mut vocab,
                            err_buf.as_mut_ptr(),
                            err_buf.len() as i32,
                        )
                    };
                    if rc != 0 {
                        return Err(format!("Whisper prefill failed: {}", c_err_string(&err_buf)));
                    }
                } else {
                    // Auto-detect language in Step 0 prefill
                    let init_ids = [TOK_SOT];
                    let rc = unsafe {
                        ffi::reef_whisper_prefill(
                            eng.ctx,
                            init_ids.as_ptr(),
                            1,
                            hidden_buf.as_ptr(),
                            hidden_frames,
                            hidden_dim,
                            logits_buf.as_mut_ptr(),
                            WHISPER_MAX_VOCAB as i32,
                            &mut vocab,
                            err_buf.as_mut_ptr(),
                            err_buf.len() as i32,
                        )
                    };
                    if rc != 0 {
                        return Err(format!("Whisper lang prefill failed: {}", c_err_string(&err_buf)));
                    }
                    let vlen = (vocab as usize).min(WHISPER_MAX_VOCAB);
                    let lim = vlen.min(TOK_LANG_END);
                    let best_id = select_auto_language_id(&logits_buf[..lim], chunk_dur);
                    let code = eng
                        .tokenizer
                        .id_to_lang_code
                        .get(&(best_id as i64))
                        .cloned()
                        .unwrap_or_else(|| "en".into());
                    let lang_id = best_id as i64;
                    detected_lang_tok = Some((lang_id, code));

                    // Advance KV-cache with [lang_id] and [TOK_TRANSCRIBE] (O(1) cached steps!)
                    for &ctrl_tok in &[lang_id, TOK_TRANSCRIBE] {
                        let rc2 = unsafe {
                            ffi::reef_whisper_decode_next(
                                eng.ctx,
                                ctrl_tok,
                                logits_buf.as_mut_ptr(),
                                WHISPER_MAX_VOCAB as i32,
                                &mut vocab,
                                err_buf.as_mut_ptr(),
                                err_buf.len() as i32,
                            )
                        };
                        if rc2 != 0 {
                            return Err(format!("Whisper prompt advance failed: {}", c_err_string(&err_buf)));
                        }
                    }
                }
            } else {
                // Legacy non-KV fallback path
                let lang_id = if let Some((id, _)) = detected_lang_tok {
                    id
                } else {
                    let init_ids = [TOK_SOT];
                    let rc = unsafe {
                        ffi::reef_whisper_prefill(
                            eng.ctx,
                            init_ids.as_ptr(),
                            1,
                            hidden_buf.as_ptr(),
                            hidden_frames,
                            hidden_dim,
                            logits_buf.as_mut_ptr(),
                            WHISPER_MAX_VOCAB as i32,
                            &mut vocab,
                            err_buf.as_mut_ptr(),
                            err_buf.len() as i32,
                        )
                    };
                    if rc != 0 {
                        return Err(format!("Whisper lang detect failed: {}", c_err_string(&err_buf)));
                    }
                    let lim = (vocab as usize).min(TOK_LANG_END);
                    let mut best_id = TOK_EN as usize;
                    let mut best_val = f32::NEG_INFINITY;
                    for tid in TOK_LANG_START..lim {
                        if logits_buf[tid] > best_val {
                            best_val = logits_buf[tid];
                            best_id = tid;
                        }
                    }
                    let code = eng
                        .tokenizer
                        .id_to_lang_code
                        .get(&(best_id as i64))
                        .cloned()
                        .unwrap_or_else(|| "en".into());
                    detected_lang_tok = Some((best_id as i64, code));
                    best_id as i64
                };
                seq_fallback = vec![TOK_SOT, lang_id, TOK_TRANSCRIBE];
                let rc = unsafe {
                    ffi::reef_whisper_prefill(
                        eng.ctx,
                        seq_fallback.as_ptr(),
                        seq_fallback.len() as i32,
                        hidden_buf.as_ptr(),
                        hidden_frames,
                        hidden_dim,
                        logits_buf.as_mut_ptr(),
                        WHISPER_MAX_VOCAB as i32,
                        &mut vocab,
                        err_buf.as_mut_ptr(),
                        err_buf.len() as i32,
                    )
                };
                if rc != 0 {
                    return Err(format!("Whisper fallback prefill failed: {}", c_err_string(&err_buf)));
                }
            }

            let pref_ms = t_pref.elapsed().as_millis();
            let t_dec = std::time::Instant::now();
            let mut dec_steps = 0usize;
            // Autoregressive decoding with timestamps enabled (end-anchoring), repetition penalty (1.18),
            // step==0 EOT guard, and 1..=8 N-gram loop blocker.
            let mut text_tokens: Vec<i64> = Vec::new();
            let mut last_tok: i64 = TOK_TRANSCRIBE;
            let mut last_timestamp_tok: i64 = TOK_TIMESTAMP_BEGIN;
            let max_ts_tok = (TOK_TIMESTAMP_BEGIN + (((chunk_dur + 1.5) / 0.02).ceil() as i64))
                .clamp(TOK_TIMESTAMP_BEGIN + 25, TOK_TIMESTAMP_END);
            let max_new_tokens = ((chunk_dur * 16.0).ceil() as usize).clamp(48, 224);

            for step in 0..max_new_tokens {
                dec_steps = step + 1;
                let vlen = (vocab as usize).min(WHISPER_MAX_VOCAB);
                if vlen == 0 {
                    break;
                }

                // Step 0 no-speech check via genuine softmax probability
                if step == 0 && TOK_NO_SPEECH < vlen {
                    let p_no_speech = softmax_prob_at(&logits_buf[..vlen], TOK_NO_SPEECH);
                    if p_no_speech > 0.65 && rms < 0.03 {
                        break;
                    }
                }

                // Mask non-emittable control tokens (keep 0..=TOK_EOT and valid timestamps)
                let suppress_controls = [
                    TOK_SOT,
                    TOK_TRANSLATE,
                    TOK_TRANSCRIBE,
                    TOK_SOLM,
                    TOK_PREV,
                    TOK_NO_SPEECH as i64,
                    TOK_NOTIMESTAMPS,
                ];
                for &ct in &suppress_controls {
                    if (ct as usize) < vlen {
                        logits_buf[ct as usize] = f32::NEG_INFINITY;
                    }
                }
                for lt in TOK_LANG_START..TOK_LANG_END.min(vlen) {
                    logits_buf[lt] = f32::NEG_INFINITY;
                }

                // Mask timestamps strictly before last_timestamp_tok (monotonic) or beyond audio end
                for ts in (TOK_TIMESTAMP_BEGIN as usize)..vlen.min((TOK_TIMESTAMP_END + 1) as usize) {
                    let t_id = ts as i64;
                    if t_id < last_timestamp_tok || t_id > max_ts_tok {
                        logits_buf[ts] = f32::NEG_INFINITY;
                    }
                }

                // R-09: On step == 0, NEVER allow immediate EOT; prefer <|0.00|> timestamp start
                if step == 0 && (TOK_EOT as usize) < vlen {
                    logits_buf[TOK_EOT as usize] = f32::NEG_INFINITY;
                }

                // Only penalize immediate single-token stutter (`t == last_tok`); NEVER apply a blanket
                // multi-token repetition penalty across the last 32 tokens because Whisper BPE splits
                // Vietnamese diacritics into shared UTF-8 byte tokens (e.g. `0xE1` tone prefixes &
                // repeated syllables like `kiểm tra ... kiểm thử`), causing tone-mark corruption!
                if let Some(&prev_t) = text_tokens.last() {
                    let idx = prev_t as usize;
                    if idx < (TOK_EOT as usize).min(vlen) && logits_buf[idx].is_finite() {
                        if logits_buf[idx] > 0.0 {
                            logits_buf[idx] /= 1.15;
                        } else {
                            logits_buf[idx] *= 1.15;
                        }
                    }
                }

                // Whisper timestamp pairing rule: after an initial timestamp (<|0.00|>), require a text token;
                // after an end timestamp (preceded by text), allow either EOT or next segment timestamp.
                if last_tok >= TOK_TIMESTAMP_BEGIN && text_tokens.is_empty() {
                    for ts in (TOK_TIMESTAMP_BEGIN as usize)..vlen.min((TOK_TIMESTAMP_END + 1) as usize) {
                        logits_buf[ts] = f32::NEG_INFINITY;
                    }
                    if (TOK_EOT as usize) < vlen {
                        logits_buf[TOK_EOT as usize] = f32::NEG_INFINITY;
                    }
                }

                let mut best_tok = TOK_EOT;
                let mut best_score = f32::NEG_INFINITY;
                for tid in 0..vlen {
                    let s = logits_buf[tid];
                    if s > best_score {
                        best_score = s;
                        best_tok = tid as i64;
                    }
                }

                if best_tok == TOK_EOT {
                    break;
                }

                // If Whisper emitted an end timestamp at/past the end of our VAD-trimmed speech, stop cleanly!
                if best_tok >= TOK_TIMESTAMP_BEGIN {
                    let ts_sec = ((best_tok - TOK_TIMESTAMP_BEGIN) as f64) * 0.02;
                    last_timestamp_tok = best_tok;
                    if !text_tokens.is_empty() && ts_sec >= (chunk_dur - 0.15).max(0.2) {
                        // Next token after a closing timestamp at end of chunk is EOT; stop early to save a decode step!
                        if last_tok < TOK_TIMESTAMP_BEGIN {
                            break;
                        }
                    }
                } else {
                    text_tokens.push(best_tok);
                    if detect_and_strip_ngram_loop(&mut text_tokens) {
                        any_loop_detected = true;
                        break;
                    }
                }

                last_tok = best_tok;

                // Advance decoder by 1 token (O(1) KV-cache!)
                if eng.has_kv_cache {
                    let rc = unsafe {
                        ffi::reef_whisper_decode_next(
                            eng.ctx,
                            best_tok,
                            logits_buf.as_mut_ptr(),
                            WHISPER_MAX_VOCAB as i32,
                            &mut vocab,
                            err_buf.as_mut_ptr(),
                            err_buf.len() as i32,
                        )
                    };
                    if rc != 0 {
                        return Err(format!("Whisper KV decode failed at step {step}: {}", c_err_string(&err_buf)));
                    }
                } else {
                    seq_fallback.push(best_tok);
                    let rc = unsafe {
                        ffi::reef_whisper_prefill(
                            eng.ctx,
                            seq_fallback.as_ptr(),
                            seq_fallback.len() as i32,
                            hidden_buf.as_ptr(),
                            hidden_frames,
                            hidden_dim,
                            logits_buf.as_mut_ptr(),
                            WHISPER_MAX_VOCAB as i32,
                            &mut vocab,
                            err_buf.as_mut_ptr(),
                            err_buf.len() as i32,
                        )
                    };
                    if rc != 0 {
                        return Err(format!("Whisper decoder failed at step {step}: {}", c_err_string(&err_buf)));
                    }
                }
            }

            unsafe { ffi::reef_whisper_reset_kv(eng.ctx) };
            if profile {
                let dec_ms = t_dec.elapsed().as_millis();
                eprintln!(
                    "[STT PROFILE] vad_agc={t_pre_chunks}ms mel={mel_ms}ms enc={enc_ms}ms prefill={pref_ms}ms decode={dec_ms}ms ({dec_steps} steps, {} text_toks, {:.1}ms/step)",
                    text_tokens.len(),
                    (dec_ms as f64) / (dec_steps.max(1) as f64)
                );
            }

            let seg_text = eng.tokenizer.decode_tokens(&text_tokens);
            if !seg_text.is_empty() {
                full_parts.push(seg_text.clone());
                segments.push(SttSegment {
                    start_sec: (start_sec * 100.0).round() / 100.0,
                    end_sec: (end_sec * 100.0).round() / 100.0,
                    text: seg_text,
                });
            }
        }

        let lang_final = detected_lang_tok
            .map(|(_, c)| c)
            .unwrap_or_else(|| language_hint.unwrap_or("auto").to_string());

        Ok((
            SttTranscript {
                text: full_parts.join(" ").trim().to_string(),
                language: lang_final,
                duration_sec: (orig_duration_sec * 100.0).round() / 100.0,
                elapsed_ms: t0.elapsed().as_millis() as u64,
                engine: eng.engine_label.clone(),
                segments,
            },
            any_loop_detected,
        ))
    })
}

/// Transcribes ANY audio or video file offline in 100% Rust (Symphonia + Sinc DSP + ONNX Whisper KV-Cache).
#[cfg(windows)]
pub fn transcribe_audio_file(
    workspace_root: Option<&Path>,
    path: &Path,
    language_hint: Option<&str>,
) -> Result<SttTranscript, String> {
    let (pcm_16k, _dur) = decode_audio_to_16k_mono(path)?;
    transcribe_pcm_16k(workspace_root, &pcm_16k, language_hint)
}

#[cfg(not(windows))]
pub fn transcribe_audio_file(
    _workspace_root: Option<&Path>,
    _path: &Path,
    _language_hint: Option<&str>,
) -> Result<SttTranscript, String> {
    Err("Native Windows ONNX STT is only enabled on Windows targets".into())
}

// =========================================================================
// Native Windows Microphone Recorder (`winmm` waveIn API — 100% Pure Rust!)
// =========================================================================

#[cfg(windows)]
mod mic_win {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use windows_sys::Win32::Media::Audio::{
        waveInAddBuffer, waveInClose, waveInOpen, waveInPrepareHeader, waveInReset, waveInStart,
        waveInStop, waveInUnprepareHeader, CALLBACK_NULL, HWAVEIN, WAVEFORMATEX, WAVEHDR,
        WAVE_FORMAT_PCM, WAVE_MAPPER,
    };

    struct ActiveMic {
        stop_flag: Arc<AtomicBool>,
        handle: Option<std::thread::JoinHandle<Result<Vec<f32>, String>>>,
    }

    static ACTIVE_MIC: OnceLock<Mutex<Option<ActiveMic>>> = OnceLock::new();

    pub fn start_recording() -> Result<(), String> {
        let slot = ACTIVE_MIC.get_or_init(|| Mutex::new(None));
        let mut guard = slot.lock().map_err(|_| "mic mutex poisoned".to_string())?;
        if guard.is_some() {
            return Err("microphone recording is already active".into());
        }
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_c = Arc::clone(&stop_flag);
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();

        let handle = std::thread::spawn(move || -> Result<Vec<f32>, String> {
            let fmt = WAVEFORMATEX {
                wFormatTag: WAVE_FORMAT_PCM as u16,
                nChannels: 1,
                nSamplesPerSec: WHISPER_SAMPLE_RATE as u32,
                nAvgBytesPerSec: (WHISPER_SAMPLE_RATE * 2) as u32,
                nBlockAlign: 2,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            let mut hwi: HWAVEIN = std::ptr::null_mut();
            let res = unsafe {
                waveInOpen(&mut hwi, WAVE_MAPPER, &fmt, 0, 0, CALLBACK_NULL)
            };
            if res != 0 {
                let msg = format!("Failed to open default Windows microphone (waveInOpen code {res})");
                let _ = ready_tx.send(Err(msg.clone()));
                return Err(msg);
            }

            const BUF_COUNT: usize = 4;
            const CHUNK_SAMPLES: usize = 3200; // 200ms per buffer @ 16kHz
            let mut buffers: Vec<Vec<i16>> = (0..BUF_COUNT).map(|_| vec![0i16; CHUNK_SAMPLES]).collect();
            let mut headers: Vec<WAVEHDR> = Vec::with_capacity(BUF_COUNT);
            for b in &mut buffers {
                let mut hdr: WAVEHDR = unsafe { std::mem::zeroed() };
                hdr.lpData = b.as_mut_ptr() as *mut u8;
                hdr.dwBufferLength = (CHUNK_SAMPLES * 2) as u32;
                headers.push(hdr);
            }
            for hdr in &mut headers {
                unsafe {
                    waveInPrepareHeader(hwi, hdr, std::mem::size_of::<WAVEHDR>() as u32);
                    waveInAddBuffer(hwi, hdr, std::mem::size_of::<WAVEHDR>() as u32);
                }
            }
            let start_rc = unsafe { waveInStart(hwi) };
            if start_rc != 0 {
                unsafe { waveInClose(hwi) };
                let msg = format!("waveInStart failed (code {start_rc})");
                let _ = ready_tx.send(Err(msg.clone()));
                return Err(msg);
            }
            let _ = ready_tx.send(Ok(()));

            let mut recorded: Vec<f32> = Vec::with_capacity(WHISPER_SAMPLE_RATE * 10);
            let max_samples = WHISPER_SAMPLE_RATE * 120;
            const WHDR_DONE: u32 = 0x00000001;

            while !stop_c.load(Ordering::Relaxed) && recorded.len() < max_samples {
                let mut got_any = false;
                for (i, hdr) in headers.iter_mut().enumerate() {
                    if (hdr.dwFlags & WHDR_DONE) != 0 {
                        let n_samples = (hdr.dwBytesRecorded as usize) / 2;
                        for &s in &buffers[i][..n_samples.min(CHUNK_SAMPLES)] {
                            recorded.push((s as f32) / 32768.0);
                        }
                        hdr.dwBytesRecorded = 0;
                        hdr.dwFlags &= !WHDR_DONE;
                        unsafe {
                            waveInAddBuffer(hwi, hdr, std::mem::size_of::<WAVEHDR>() as u32);
                        }
                        got_any = true;
                    }
                }
                if !got_any {
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            }

            unsafe {
                waveInStop(hwi);
                waveInReset(hwi);
            }
            for (i, hdr) in headers.iter_mut().enumerate() {
                if hdr.dwBytesRecorded > 0 {
                    let n_samples = (hdr.dwBytesRecorded as usize) / 2;
                    for &s in &buffers[i][..n_samples.min(CHUNK_SAMPLES)] {
                        recorded.push((s as f32) / 32768.0);
                    }
                }
                unsafe {
                    waveInUnprepareHeader(hwi, hdr, std::mem::size_of::<WAVEHDR>() as u32);
                }
            }
            unsafe { waveInClose(hwi) };
            Ok(recorded)
        });

        match ready_rx.recv_timeout(std::time::Duration::from_secs(3)) {
            Ok(Ok(())) => {
                *guard = Some(ActiveMic {
                    stop_flag,
                    handle: Some(handle),
                });
                Ok(())
            }
            Ok(Err(e)) => Err(e),
            Err(_) => Err("timed out opening microphone".into()),
        }
    }

    pub fn stop_recording_and_transcribe(
        workspace_root: Option<&Path>,
        language_hint: Option<&str>,
    ) -> Result<SttTranscript, String> {
        let active = {
            let slot = ACTIVE_MIC.get_or_init(|| Mutex::new(None));
            let mut guard = slot.lock().map_err(|_| "mic mutex poisoned".to_string())?;
            guard.take()
        }
        .ok_or_else(|| "no active microphone recording".to_string())?;

        active.stop_flag.store(true, Ordering::Relaxed);
        let pcm = active
            .handle
            .ok_or_else(|| "missing mic thread".to_string())?
            .join()
            .map_err(|_| "mic capture thread panicked".to_string())??;

        transcribe_pcm_16k(workspace_root, &pcm, language_hint)
    }

    pub fn is_recording() -> bool {
        ACTIVE_MIC
            .get()
            .and_then(|m| m.lock().ok())
            .map(|g| g.is_some())
            .unwrap_or(false)
    }
}

#[cfg(windows)]
pub fn start_mic_recording() -> Result<(), String> {
    mic_win::start_recording()
}

#[cfg(windows)]
pub fn stop_mic_recording_and_transcribe(
    workspace_root: Option<&Path>,
    language_hint: Option<&str>,
) -> Result<SttTranscript, String> {
    mic_win::stop_recording_and_transcribe(workspace_root, language_hint)
}

#[cfg(windows)]
pub fn is_mic_recording() -> bool {
    mic_win::is_recording()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mel_spectrogram_and_resampler_have_exact_whisper_shapes() {
        let dsp80 = WhisperDsp::new(80);
        let dsp128 = WhisperDsp::new(128);
        let sine: Vec<f32> = (0..16000)
            .map(|i| (2.0 * PI * 440.0 * (i as f64) / 16000.0).sin() as f32 * 0.5)
            .collect();
        let mel80 = dsp80.compute_log_mel(&sine);
        assert_eq!(mel80.len(), 80 * WHISPER_N_FRAMES);
        assert!(mel80.iter().all(|v| v.is_finite()));
        let mel128 = dsp128.compute_log_mel(&sine);
        assert_eq!(mel128.len(), 128 * WHISPER_N_FRAMES);
        assert!(mel128.iter().all(|v| v.is_finite()));

        let resampled = resample_sinc_16k(&sine, 48_000, 16_000);
        assert!((resampled.len() as isize - 5334).abs() <= 2);
    }

    #[test]
    fn sinc_resampler_attenuates_nyquist_aliasing_and_ngram_blocker_halts_phrase_loops() {
        // 1. 14 kHz sine wave sampled at 48 kHz MUST be strongly attenuated when downsampling to 16 kHz (Nyquist = 8 kHz)
        let n_src = 48_000usize;
        let high_freq: Vec<f32> = (0..n_src)
            .map(|i| (2.0 * PI * 14_000.0 * (i as f64) / 48_000.0).sin() as f32)
            .collect();
        let down = resample_sinc_16k(&high_freq, 48_000, 16_000);
        // Ignore 32 edge samples for FIR warm-up/tail
        let mid = &down[32..down.len() - 32];
        let rms_in = (high_freq.iter().map(|&x| x * x).sum::<f32>() / (high_freq.len() as f32)).sqrt();
        let rms_out = (mid.iter().map(|&x| x * x).sum::<f32>() / (mid.len() as f32)).sqrt();
        let db = 20.0 * (rms_out / rms_in).max(1e-9).log10();
        assert!(
            db < -35.0,
            "31-tap Blackman Windowed-Sinc must attenuate 14kHz aliasing by < -35 dB, got {db:.2} dB"
        );

        // 2. N-gram phrase loop blocker halts 3-token repeating phrase [A, B, C] x 3 immediately and trims extras
        let mut toks = vec![101, 202, 500, 501, 502, 500, 501, 502, 500, 501, 502];
        assert!(detect_and_strip_ngram_loop(&mut toks));
        assert_eq!(toks, vec![101, 202, 500, 501, 502]);

        // Non-repeating sequence is untouched
        let mut clean = vec![10, 20, 30, 10, 20, 40];
        assert!(!detect_and_strip_ngram_loop(&mut clean));
        assert_eq!(clean, vec![10, 20, 30, 10, 20, 40]);
    }

    #[test]
    fn vad_and_agc_normalize_quiet_dc_shifted_speech_and_drop_silence() {
        // Pure silence / tiny noise -> trimmed to empty
        let silence = vec![0.0005f32; 16_000 * 2];
        assert!(trim_silence_vad(&silence).is_empty());

        // Quiet (-32 dBFS) speech burst with +0.03 DC offset + 1.5s leading & 3.0s trailing silence
        let mut sig = vec![0.03f32; 16_000 * 6];
        for i in (16_000 * 2)..(16_000 * 3) {
            sig[i] += 0.025 * (2.0 * PI * 300.0 * (i as f64) / 16_000.0).sin() as f32;
        }
        preprocess_speech_pcm(&mut sig);
        let peak = sig.iter().map(|s| s.abs()).fold(0.0f32, f32::max);
        assert!(peak > 0.65 && peak <= 0.96, "AGC must boost quiet speech cleanly, peak={peak}");
        let trimmed = trim_silence_vad(&sig);
        assert!(
            trimmed.len() < 16_000 * 2 && trimmed.len() >= 16_000,
            "VAD must trim long silent margins while preserving 1s speech + padding, len={}",
            trimmed.len()
        );
    }

    #[cfg(windows)]
    #[test]
    fn live_rust_whisper_transcribes_spoken_wav_offline() {
        if !is_stt_available(None) {
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let wav_path = tmp.path().join("speech_test.wav");

        let ps = format!(
            "Add-Type -AssemblyName System.Speech; \
             $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
             $s.Rate = -1; \
             $s.SetOutputToWaveFile('{}'); \
             $s.Speak('Hello Reef, offline speech recognition is working cleanly.'); \
             $s.Dispose()",
            wav_path.to_string_lossy().replace('\'', "''")
        );
        let status = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &ps])
            .status();
        if !matches!(status, Ok(s) if s.success()) || !wav_path.exists() {
            return;
        }

        let tr = transcribe_audio_file(None, &wav_path, Some("en")).unwrap();
        println!(
            "LIVE_RUST_STT_OUTPUT: '{}' (lang={}, dur={}s, elapsed={}ms, engine={})",
            tr.text, tr.language, tr.duration_sec, tr.elapsed_ms, tr.engine
        );
        let low = tr.text.to_ascii_lowercase();
        assert!(
            low.contains("hello")
                && (low.contains("speech") || low.contains("working") || low.contains("recognition")),
            "Unexpected Whisper Rust transcript: '{}' (elapsed={}ms, dur={}s)",
            tr.text,
            tr.elapsed_ms,
            tr.duration_sec
        );

        // Stage-3 Sibling Generalization Test: 14-token & 20-token repeating hallucination cycles
        let mut long_cycle: Vec<i64> = vec![100, 101];
        let pat14: Vec<i64> = (500..514).collect();
        for _ in 0..3 {
            long_cycle.extend_from_slice(&pat14);
        }
        assert!(detect_and_strip_ngram_loop(&mut long_cycle));
        assert_eq!(long_cycle.len(), 2 + 14);

        let mut non_loop: Vec<i64> = (1000..1060).collect();
        assert!(!detect_and_strip_ngram_loop(&mut non_loop));
        assert_eq!(non_loop.len(), 60);

        // Live mismatched-language rescue: forcing `language="vi"` on English audio must NOT stall 20s;
        // it must catch any phrase loop quickly and auto-rescue back to English cleanly!
        let tr_rescue = transcribe_audio_file(None, &wav_path, Some("vi")).unwrap();
        assert!(
            tr_rescue.elapsed_ms < 8_000,
            "Mismatched-language STT rescue took too long: {}ms (text={})",
            tr_rescue.elapsed_ms,
            tr_rescue.text
        );
    }

    #[cfg(windows)]
    #[test]
    fn live_rust_whisper_bench_vi_and_en_warm() {
        let bench_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("agent-workspace")
            .join("qa_stt_bench");
        let vi_path = bench_dir.join("vi_sample.mp3");
        let en_path = bench_dir.join("en_sample.wav");
        if !vi_path.is_file() || !en_path.is_file() || !is_stt_available(None) {
            return;
        }
        // Cold warm-up
        let t_pre = std::time::Instant::now();
        assert!(prewarm_stt_engine(None));
        let prewarm_ms = t_pre.elapsed().as_millis();

        // Warm Vietnamese (auto language!) + 2 additional clips if present
        let vi_auto = transcribe_audio_file(None, &vi_path, None).unwrap();
        let vi_hint = transcribe_audio_file(None, &vi_path, Some("vi")).unwrap();
        let en_auto = transcribe_audio_file(None, &en_path, None).unwrap();

        println!("PREWARM_MS: {prewarm_ms}ms");
        println!(
            "VI_AUTO: '{}' (lang={}, dur={}s, warm={}ms, engine={})",
            vi_auto.text, vi_auto.language, vi_auto.duration_sec, vi_auto.elapsed_ms, vi_auto.engine
        );
        println!(
            "VI_HINT: '{}' (lang={}, dur={}s, warm={}ms)",
            vi_hint.text, vi_hint.language, vi_hint.duration_sec, vi_hint.elapsed_ms
        );
        println!(
            "EN_AUTO: '{}' (lang={}, dur={}s, warm={}ms)",
            en_auto.text, en_auto.language, en_auto.duration_sec, en_auto.elapsed_ms
        );
        for extra in ["vi_dev.mp3", "vi_short.mp3"] {
            let ep = bench_dir.join(extra);
            if ep.is_file() {
                let tr = transcribe_audio_file(None, &ep, None).unwrap();
                println!(
                    "EXTRA({extra}): '{}' (lang={}, dur={}s, warm={}ms)",
                    tr.text, tr.language, tr.duration_sec, tr.elapsed_ms
                );
            }
        }
        assert_eq!(vi_auto.language, "vi", "Expected auto-detected vi, got {}", vi_auto.language);
        assert_eq!(en_auto.language, "en", "Expected auto-detected en, got {}", en_auto.language);
    }
}
