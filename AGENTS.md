# Reef Engineering & Architecture Guide (`AGENTS.md`)

Single Source of Truth for developing and maintaining **Reef IDE (`v1.5.2`)** — a 100% standalone, local-first Windows native AI IDE and pure-Rust agent daemon.

## Core Invariants
1. **100% Standalone, Zero Context Censorship & Zero Secret Leaks:** Source code, sessions, incremental indexes, and skills live locally under `<workspace>/.reef/` and `%APPDATA%\Reef\` (`~/.reef/` on Unix). API keys are encrypted exclusively in Windows DPAPI (`%APPDATA%\Reef\vault.dpapi`) and masked via `mask_registered_runtime_secrets`; technical tool/MCP/DAP outputs returned to the LLM are never filtered with `[REDACTED]`.
2. **Scoped, Reversible File Edits & Interactive Visual Hunk Review:** Every write/patch/delete runs through `harness-core`'s atomic `FileLockManager`, normalizes in-workspace absolute paths to clean relative paths, snapshots pre-edit backups to `<workspace>/agent-workspace/backups/`, and supports per-hunk & per-file **Keep / Discard** review directly inside the Center Editor (`inline_review.js`).
3. **Cache-First Prefix Stability (`>= 95%`), Compaction v3 & End-to-End Language Parity:** Never mutate Layer 0 (including End-to-End User Prompt Language Parity), Layer 1, or the 17 Core Tools mid-session. Tier-1 batches tool-output evaporation + aged reasoning/image sweeps; Tier-2 `Compaction v3` uses Cache-Forked Full-Context Compaction (with Dual-Window fallback), a Hybrid Deterministic + Semantic Ledger, and silent chat UX.
4. **Zero-Token Local Codebase Index & External MCP Turbo Bridge:** `code_index.rs` builds a `0`-API-token incremental SymbolSpan + CamelCase/snake_case BM25 + Import/Caller Graph at `<workspace>/.reef/index/` (`< 10 ms` warm). Specialized external toolchains (including Reverse Engineering servers) plug in via `mcp_client.rs` with BM25 + Top-8 Inline Typed Signatures, parallel `mcp_call_batch`, Auto-Schema-On-Error, auto-reconnect, and Lossless Disk Spill.
5. **Hybrid Win32 Fast-Paths + 100% PowerShell + Bundled SQLite:** Keeps `run_cmd` / `run_script(lang="powershell")` 100% intact while accelerating `process_list`, `process_inspect`, `system_info`, `port_list` / `net_connections` (`< 3 ms`, RAII `ScopedHandle`), and bundled `rusqlite` SQL (`query_data(mode="sql")`, `< 2 ms`, zero Python).
6. **Settings-Only Optional Inline Code Suggestions (`FIM`):** Default OFF (`0` tokens), zero keyboard shortcuts, toggled exclusively in `Reef Settings -> General`, 64-entry RAM LRU prefix continuation, no hard blocking cap, with a non-blocking warning at `>= 200,000` tokens/day.
7. **Native Offline Vision, Speech (`ReefOCR` + `ReefSTT 2.0`) & Zero-Bleed Theme Engine:** `OCR/ReefOCR.exe` handles offline Vietnamese/English screen OCR; `ReefSTT 2.0` runs pure Rust DSP + `Whisper-Small` ONNX with full KV-Cache (`O(T)`). Dark chrome surfaces remain neutral obsidian regardless of RGB Coral icon accent.

## Verification Gate
Before committing changes, run:
```powershell
powershell -ExecutionPolicy Bypass -File scripts\verify_workspace.ps1
```
