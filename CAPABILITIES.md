# Reef v1.5.3 Capabilities Matrix

## 1. Coding, Zero-Token Indexing & Interactive Hunk Review
- **Zero-Token Local Incremental Codebase Index (`code_search`, `symbol_search`):** Pure-Rust `SymbolSpan + CamelCase/snake_case BM25 + Import/Caller Graph` persisted incrementally at `<workspace>/.reef/index/` (`0` API tokens, `< 10 ms` warm queries) plus automatic `[Definition Hint]` headers in `grep_search`.
- **Surgical Editing & Post-Patch Delta Confirmation:** Batched `read_file(paths=[...])`, cross-turn mtime dedup cache with selective per-file invalidation, regex `grep_search(queries=[...])`, self-healing V4A `apply_patch` returning `±4`-line verified disk context, atomic `file_write`, and multi-turn `rollback_changes`.
- **Interactive Visual File & Hunk Review (`inline_review.js`):** Clean clickable file chips in chat (no raw file creation dumps); clicking **Review** opens the real created or modified file in the Center Editor with live inline decorations and clickable **Keep Change / Discard Change / Next / Side-by-Side Diff** CodeLens controls per hunk and per file, plus **Keep All / Discard All** on the sticky review bar.
- **Settings-Only Optional Inline Code Suggestions (`FIM` Ghost-Text):** Default **OFF (`0` tokens)**, zero keyboard shortcuts, toggled solely in `Reef Settings -> General`, featuring smart typing filters, `600 ms` debounce, 64-entry RAM LRU prefix continuation, no hard blocking cap, and a non-blocking warning at `>= 200,000` tokens/day.

## 2. External MCP Turbo Bridge & Multi-Agent Orchestration
- **External MCP Hub (`mcp_client.rs`):** Plug in any external `stdio` or Streamable `HTTP/SSE` MCP server (including specialized 200+ tool Reverse Engineering servers, Playwright, GitHub, DB servers) via presets, custom form, or `Import MCP JSON`.
- **2-Turn & Batch MCP Dispatch:** BM25 + Top-8 Inline Typed Signatures in `mcp_search_tools` (no wasted `mcp_describe_tool` round-trip), concurrent `mcp_call` & `mcp_call_batch` (up to 8 parallel calls/turn), Auto-Schema-On-Error self-healing, automatic reconnect, background pre-warming, and Lossless Disk Spill (`> 9 KB` saved intact to `agent-workspace/tool-outputs/mcp_*.txt`).
- **2-Way Multi-Agent Hub & Generative UI:** `define_subagent`, parallel `spawn_worker` (`Inherit` & isolated `git worktree`), 2-way `send_agent_message`, `run_workflow` DAG pipelines, and sandboxed inline HTML/SVG/JS widgets (`render_widget`).

## 3. Hybrid Windows Native Ops, PowerShell & Data Engines
- **Hybrid Win32 Fast-Paths + 100% PowerShell:** Full unrestricted `run_cmd` and `run_script(lang="powershell"|"python"|"node"|"cmd")` alongside `< 3 ms` native Win32 RAII fast-paths for `process_list`, `process_inspect`, `system_info`, and `port_list` / `net_connections` (TCP `LISTEN`/`ESTABLISHED` + UDP with PID & ProcessName).
- **Bundled Rust SQLite Engine (`rusqlite`):** Direct SQL execution (`query_data(mode="sql")`) and instant `read_file` table/DDL/row-count inspection in `< 2 ms` with zero Python dependency; plus JSON path/search, CSV stats/filter, and streaming log filter.
- **Background Browser Agent (Headless):** Persistent Playwright/Chromium/Edge sidecar (`browser_open/snapshot/click/type/scroll/eval/console/screenshot/close`) without hijacking the physical cursor.
- **Windows PC Automation & DAP Debugging:** `desktop_windows`, `ui_tree`, `window_control`, `gui_action`, `clipboard_get/set`, `open_app`, background processes (`bg_start/logs/wait/input/signal/stop`), and interactive multi-language DAP debugger.

## 4. Offline Native Vision, Multimodal Media & Speech (`ReefOCR` + `ReefSTT 2.0`)
- **Offline Screen Capture & OCR:** `OCR/ReefOCR.exe` (AVX2 PP-OCRv6 + Vi/En) for `read_screen(mode="ocr"|"image"|"both")` with inline chat thumbnails and Lightbox zoom.
- **Deep Multimodal Documents, Video & Audio:** Source code, SQL, Office (`DOCX`/`XLSX`/`PPTX`/`RTF`), ZIP/APK/VSIX, visual scanned PDFs (`PyMuPDF`), video keyframes (`OpenCV`), and **100% native Rust `ReefSTT 2.0`** (`symphonia` + DC/AGC/VAD + 31-tap Blackman Sinc resampler + `Whisper-Small` INT8 ONNX with full `O(T)` KV-Cache & DirectML GPU acceleration + live Win32 Mic input).

## 5. Prompt Cache Engine (`>= 95%`), End-to-End Language Parity & Weak-Network Resilience
- **2-Layer Byte-Stable Prompt & Language Parity:** Layer 0 enforces End-to-End User Prompt Language Parity across chat, `ask_user`, `update_plan`, and newly authored `.md`/report files while remaining byte-identical across sessions (`>= 95%` KV Prompt Cache Hit).
- **Silent Compaction v3 & 5-Attempt Weak-Network Recovery:** Automatic `probe_cache` switching (`512K` NativePrefixCache vs `128K` Diet Mode), Cache-Forked Compaction with Hybrid Ledger and zero noisy chat notices, plus `180s` header timeout, `120s` per-chunk SSE stall watchdog, `StreamDelta::RetryReset` mid-stream drop recovery, and `15-minute` sliding Named Pipe idle watchdog.
