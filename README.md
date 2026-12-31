# Reef IDE (`v1.5.5`)

Reef is a standalone Windows x64 desktop IDE with a local Rust AI agent daemon (`reef.exe`) and a built-in workbench extension. It runs independently of any system VS Code installation, stores API keys encrypted per-user with Windows DPAPI, and connects to Anthropic, OpenAI-compatible, or Gemini API endpoints that you supply.

## Download (Windows 10/11 x64 — 1-Click Installer)

- **[Download Reef-Setup-1.5.5-x64.exe (Windows x64 Installer)](https://github.com/TheHilichurl/Reef/releases/latest/download/Reef-Setup-1.5.5-x64.exe)**
- [All Releases & Release Notes](https://github.com/TheHilichurl/Reef/releases/latest)

**What the installer includes:**
- Standalone portable IDE runtime + `Reef.exe` GUI launcher (no VS Code required, no admin/UAC elevation needed).
- Rust daemon & CLI (`bin/reef.exe`), local code indexer, patch engine, and MCP client.
- Offline screen OCR (`OCR/ReefOCR.exe`, PP-OCRv6 + Vi/En ONNX models, bundled ONNX Runtime DLLs).
- Offline speech-to-text (`Whisper-Small` INT8 ONNX models for `ReefSTT 2.0`).
- Desktop shortcut, Start Menu shortcut, Windows Explorer **"Open with Reef"** context menu, and standard Windows Uninstaller.

Double-click `Reef-Setup-1.5.5-x64.exe`, click **Install**, and Reef IDE launches automatically when finished. On an existing installation, running a newer installer automatically closes Reef, upgrades in-place while preserving your settings, MCP servers, and DPAPI API keys, and reopens the updated app. On first launch, open **Reef Settings -> API Keys** and add your own API key.

> Note on Windows SmartScreen: Release binaries are currently unsigned. On first run on a new PC, Windows SmartScreen may show a warning; click **More info -> Run anyway** if you choose to run the prebuilt binary, or build from source below.

---

## Interface Preview

![Reef IDE Workbench](docs/images/reef-workbench.png)

![Reef IDE Settings](docs/images/reef-settings.png)

---

## What Reef Actually Does

- **Code Editing & Inline Hunk Review:** Reads/searches workspace files with an incremental local Rust index (`.reef/index/`, 0 API tokens), applies V4A patches with pre-edit backups (`agent-workspace/backups/`), and opens created/modified files in the editor with inline **Keep / Discard** controls per hunk and per file.
- **Multi-Provider API Engine & Prompt Cache Hygiene:** Supports Anthropic Messages, OpenAI-compatible, and Gemini wire protocols, sticky single-model sessions with optional adaptive effort, context compaction for long sessions (50–100+ turns), and retry handling for stalled/dropped streams.
- **Local Tools & Windows Integration:** PowerShell/CMD execution, native Win32 process/port inspection, bundled Rust SQLite (`rusqlite`), headless browser automation via Microsoft Edge/Chromium, and DAP debugging (Python/Node/etc. when debug adapters are installed).
- **External MCP Hub:** Connects external `stdio`, Streamable HTTP, and legacy HTTP+SSE MCP servers with on-demand tool search (`mcp_search_tools`), parallel calls (`mcp_call_batch`), health tests, and custom ENV configuration in **Settings -> Tools & MCP**.
- **Offline Vision & Speech:** Local `ReefOCR.exe` (CPU AVX2, Vietnamese/English and CJK models) and pure-Rust `ReefSTT 2.0` (`Whisper-Small` INT8 ONNX + live microphone recording).
- **Customizable UI & Reefy Companion:** Standard and 2D Pixel IDE styles, custom dark/light background color and RGB accent picker, optional toggleable `Reefy` pixel companion, history pin/rename/export (`.md`), inline turn edit/rewind, smart `@git`/`@problems`/`@folder:`/`@symbol:` mentions, and optional task-completion sound notifications.
- **Optional Inline Code Completion (FIM):** Disabled by default (`0` tokens), toggled only inside **Settings -> General**, with a non-blocking daily token warning threshold.

---

## Honest Scope & Known Limitations

- **OS Support:** Windows 10/11 64-bit (`x86_64`) only. Linux/macOS builds are not supported for the Win32 GUI/OCR/DPAPI layers.
- **Bring Your Own API Key:** Reef does not include hosted LLM inference. Speed, reasoning quality, and cost depend on the provider/model you configure.
- **Optional Host Dependencies:** Core IDE, editing, local search, OCR, STT, and SQLite work on a blank Windows machine. Optional features require standard host tools if you use them: `git` (for `@git` and git diff tools), `Node.js/npx` or `Python/uvx` (only if you attach external stdio MCP servers or Python DAP), and `Python` with `playwright` (for headless `browser_*` tools via Microsoft Edge/Chromium).
- **OCR CPU Requirement:** `OCR/ReefOCR.exe` is compiled with AVX2/FMA (supported on most Intel Haswell 2013+ / AMD Ryzen CPUs). On CPUs without AVX2, screen capture falls back to PowerShell capture without local OCR.
- **Resource Footprint:** Because the UI runs on an Electron IDE runtime plus local Rust daemon (and optional ONNX models loaded on demand), baseline RAM usage is comparable to VS Code (~350–600 MB idle; higher while ONNX OCR/STT workers are active, with idle worker auto-reaping).

---

## Repository Structure

| Path | Purpose |
| :--- | :--- |
| `crates/harness-core` | Scoped file CRUD, atomic file locks, local code index, Win32/SQLite tools, MCP client, DAP client, OCR/STT bridges, skills loader |
| `crates/patch-engine` | V4A diff/patch application, backup snapshots, rollback |
| `crates/llm-client` | Anthropic / OpenAI-compat / Gemini streaming clients, DPAPI key vault, tool schemas |
| `crates/agent-engine` | ReAct execution loop, session compaction, subagents, workflow runner, scheduler |
| `crates/mcp-server` | Windows Named Pipe (`\\.\pipe\reef_mcp`) and `stdio` JSON-RPC 2.0 server |
| `crates/desktop-app` | `reef.exe` (CLI + daemon) and `reef-ide.exe` / `Reef.exe` (zero-console Windows GUI launcher) |
| `ide-extensions/reef-workbench` | Sidebar chat UI, Settings panel, inline hunk review, FIM provider, Reefy companion |
| `ide-extensions/reef-theme-pack` | Built-in Dark and Light color themes |
| `config/*.default.*` | Clean tracked default templates (auto-seeded to gitignored local configs on first run) |
| `OCR/` | `ReefOCR.exe`, C++ source (`OCR/src/`), ONNX Runtime DLLs, and PP-OCRv6 / Vi-En ONNX models |
| `installer/reef_setup.iss` | Inno Setup 6 script for building `dist/Reef-Setup-<version>-x64.exe` |
| `scripts/` | Runtime setup, STT download, verification, and release packaging scripts |

---

## Fork & Build From Scratch (Blank Windows PC)

Anyone can fork/clone this repository onto a clean Windows machine and build/modify Reef without any pre-existing personal data:

### Prerequisites
- [Rust toolchain](https://rustup.rs/) (`cargo`, `rustc`)
- PowerShell 5.1+ (built into Windows)
- [Node.js 20+](https://nodejs.org/) (for extension syntax/unit tests and icon generation)
- Optional: [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`winget install --id JRSoftware.InnoSetup -e`) if you want to compile the `.exe` installer
- Optional: MSYS2 MinGW-w64 (`g++`, `windres`) only if you modify and rebuild `OCR/src/reef_ocr.cpp`

### Build Steps

```powershell
# 1. Clone your fork
git clone https://github.com/TheHilichurl/Reef.git
cd Reef

# 2. Download the standalone portable IDE runtime into ide-runtime/ (first time only)
powershell -ExecutionPolicy Bypass -File scripts\install_ide_runtime.ps1

# 3. (Optional) Download offline Whisper-Small INT8 ONNX models into STT/models/whisper-small/
powershell -ExecutionPolicy Bypass -File scripts\install_stt_models.ps1

# 4. Run full Rust + extension test suite & automated UX Matrix (0 API cost)
powershell -ExecutionPolicy Bypass -File scripts\verify_workspace.ps1
node scripts\qa_ux_matrix.mjs --skip-rust

# 5. Build release binaries (target/release/reef.exe & target/release/reef-ide.exe)
cargo build --release -p desktop-app

# 6. Launch Reef IDE locally
.\Launch-Reef.cmd
```

### Build Installer / Portable Package

```powershell
# Build both dist/Reef-1.5.5-win64.zip and 1-click dist/Reef-Setup-1.5.5-x64.exe
powershell -ExecutionPolicy Bypass -File scripts\package_release.ps1 -Version 1.5.5 -BuildInstaller
```

## Security & Privacy

- Tracked configuration files under `config/*.default.*` contain zero secrets and zero machine-specific paths. Local edits in `config/system.toml`, `config/providers.toml`, `config/mcp_servers.json`, and `config/rules.md` are gitignored.
- API keys entered in **Reef Settings -> API Keys** (or via `reef auth add --stdin`) are encrypted per Windows user via Windows DPAPI at `%APPDATA%\Reef\vault.dpapi`.
