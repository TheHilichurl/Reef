#!/usr/bin/env node
/**
 * Reef IDE Benchmark Arena — Deterministic Fixture Generator (`B01`..`B12`)
 *
 * Generates all static codebases, corrupt SQLite DBs, 2.3 MB structured logs,
 * real OpenXML .docx policies, rendered high-DPI PNG Vietnamese invoices,
 * stateful Python DAP Heisenbug targets, and compiles + strips the black-box
 * PE x64 binary (`vault_gate.exe`) in an ephemeral OS temp directory before
 * wiping the Rust source so zero source leakage exists anywhere in the repo.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const FIXTURES = path.join(ROOT, "benchmarks", "fixtures");

function ensureCleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function runChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
    ...opts,
  });
  if (res.status !== 0) {
    throw new Error(
      `Command failed: ${cmd} ${args.join(" ")}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
  }
  return res;
}

// ============================================================================
// 1. B03 — Aider Polyglot Hard Archetype: Generational ABA-Safe Arena & Slab Pool
// ============================================================================
function setupB03() {
  const dir = path.join(FIXTURES, "b03_polyglot_arena");
  ensureCleanDir(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "Cargo.toml"),
    `[package]
name = "polyglot_arena"
version = "0.1.0"
edition = "2021"

[dependencies]
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(dir, "src", "lib.rs"),
    `//! Generational ABA-Safe Arena & Coalescing Byte Slab Pool.
//! Implement all methods so \`cargo test\` passes with 0 warnings and 0 panics.

use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Handle {
    pub index: u32,
    pub generation: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ByteSliceHandle {
    pub offset: usize,
    pub len: usize,
    pub aligned_len: usize,
    pub generation: u32,
}

pub struct GenerationalArena<T> {
    // TODO: implement ABA-safe slot storage with LIFO/FIFO free list and generation bump on remove
    _marker: std::marker::PhantomData<T>,
}

impl<T> GenerationalArena<T> {
    pub fn with_capacity(_cap: usize) -> Self {
        todo!("implement with_capacity")
    }

    pub fn insert(&mut self, _val: T) -> Handle {
        todo!("implement insert")
    }

    pub fn get(&self, _h: Handle) -> Option<&T> {
        todo!("implement get")
    }

    pub fn get_mut(&mut self, _h: Handle) -> Option<&mut T> {
        todo!("implement get_mut")
    }

    pub fn remove(&mut self, _h: Handle) -> Option<T> {
        todo!("implement remove with generation increment so stale handles never alias")
    }

    pub fn len(&self) -> usize {
        todo!("implement len")
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Retain only elements satisfying \`pred(handle, &mut T)\`, bumping generation on evicted slots.
    pub fn retain<F: FnMut(Handle, &mut T) -> bool>(&mut self, _pred: F) {
        todo!("implement retain")
    }

    /// Iterate (Handle, &T) over all currently live items in deterministic slot-index order.
    pub fn iter(&self) -> Vec<(Handle, &T)> {
        todo!("implement iter")
    }
}

/// Thread-safe wrapper supporting atomic check-and-update across threads.
#[derive(Clone)]
pub struct SharedArena<T> {
    inner: Arc<Mutex<GenerationalArena<T>>>,
}

impl<T> SharedArena<T> {
    pub fn new(cap: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(GenerationalArena::with_capacity(cap))),
        }
    }

    pub fn insert(&self, val: T) -> Handle {
        self.inner.lock().unwrap().insert(val)
    }

    pub fn update_with<R, F: FnOnce(&mut T) -> R>(&self, h: Handle, f: F) -> Option<R> {
        let mut g = self.inner.lock().unwrap();
        g.get_mut(h).map(f)
    }

    pub fn remove(&self, h: Handle) -> Option<T> {
        self.inner.lock().unwrap().remove(h)
    }

    pub fn len(&self) -> usize {
        self.inner.lock().unwrap().len()
    }
}

/// Contiguous byte pool with power-of-two alignment rounding and adjacent free-block coalescing.
pub struct CoalescingSlab {
    // TODO: manage a fixed Vec<u8> buffer, free ranges sorted by offset, and generation-checked active allocations
    _buf: Vec<u8>,
}

impl CoalescingSlab {
    pub fn new(_total_bytes: usize) -> Self {
        todo!("implement CoalescingSlab::new")
    }

    /// Allocate \`size\` bytes aligned up to \`align\` (must be power of two >= 1).
    /// Zero-byte requests must return \`None\`. Invalid non-power-of-two \`align\` returns \`None\`.
    pub fn alloc(&mut self, _size: usize, _align: usize) -> Option<ByteSliceHandle> {
        todo!("implement aligned alloc from first-fit free block")
    }

    /// Free an active allocation and immediately coalesce adjacent free neighbors (both left and right).
    /// Returns \`false\` on double-free or stale generation handle.
    pub fn free(&mut self, _h: ByteSliceHandle) -> bool {
        todo!("implement free + left/right coalescing")
    }

    pub fn write(&mut self, _h: ByteSliceHandle, _data: &[u8]) -> bool {
        todo!("write data if handle is live and data.len() <= h.len")
    }

    pub fn read(&self, _h: ByteSliceHandle) -> Option<&[u8]> {
        todo!("return &buf[offset..offset + len] if handle is live")
    }

    pub fn largest_free_block(&self) -> usize {
        todo!("return byte size of largest contiguous free range")
    }
}
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(dir, "tests", "arena_tests.rs"),
    `use polyglot_arena::{CoalescingSlab, GenerationalArena, SharedArena};
use std::thread;

#[test]
fn aba_stale_handle_never_aliases_reused_slot() {
    let mut a = GenerationalArena::with_capacity(2);
    let h1 = a.insert("alpha".to_string());
    assert_eq!(a.remove(h1).as_deref(), Some("alpha"));
    assert!(a.get(h1).is_none());
    assert!(a.remove(h1).is_none());

    let h2 = a.insert("beta".to_string());
    assert_eq!(h1.index, h2.index, "Freed slot must be reused");
    assert_ne!(h1.generation, h2.generation, "Generation must increment");
    assert!(a.get(h1).is_none(), "Stale handle h1 MUST NOT read beta");
    assert_eq!(a.get(h2).map(String::as_str), Some("beta"));
}

#[test]
fn retain_evicts_and_invalidates_handles_cleanly() {
    let mut a = GenerationalArena::with_capacity(8);
    let handles: Vec<_> = (0..10).map(|i| a.insert(i * 10)).collect();
    a.retain(|_h, v| {
        *v += 1;
        *v % 20 == 1
    });
    assert_eq!(a.len(), 5);
    assert_eq!(a.get(handles[0]), Some(&1));
    assert_eq!(a.get(handles[1]), None);
    assert_eq!(a.get(handles[2]), Some(&21));

    // Re-inserting into evicted slots must not revive old handles
    let fresh = a.insert(999);
    assert!(!handles.contains(&fresh));
}

#[test]
fn deterministic_iter_order() {
    let mut a = GenerationalArena::with_capacity(4);
    let h0 = a.insert(100);
    let h1 = a.insert(200);
    let h2 = a.insert(300);
    a.remove(h1);
    let vals: Vec<i32> = a.iter().into_iter().map(|(_, &v)| v).collect();
    assert_eq!(vals, vec![100, 300]);
    let _ = (h0, h2);
}

#[test]
fn slab_alignment_and_full_three_way_coalescing() {
    let mut slab = CoalescingSlab::new(256);
    assert!(slab.alloc(0, 8).is_none(), "Zero-size alloc must return None");
    assert!(slab.alloc(16, 3).is_none(), "Non-power-of-two align must return None");

    let a = slab.alloc(20, 16).expect("alloc a");
    let b = slab.alloc(35, 16).expect("alloc b");
    let c = slab.alloc(40, 16).expect("alloc c");
    assert_eq!(a.offset % 16, 0);
    assert_eq!(b.offset % 16, 0);
    assert_eq!(c.offset % 16, 0);

    assert!(slab.write(b, b"reef-slab-payload"));
    assert_eq!(&slab.read(b).unwrap()[..17], b"reef-slab-payload");

    // Free outer blocks first, then middle block -> must coalesce all 3 into full 256-byte buffer!
    assert!(slab.free(a));
    assert!(!slab.free(a), "Double free must return false");
    assert!(slab.read(a).is_none());
    assert!(slab.free(c));
    assert!(slab.free(b));
    assert_eq!(slab.largest_free_block(), 256, "Left+middle+right free ranges must coalesce to 256");

    // Full-capacity allocation now succeeds
    let full = slab.alloc(256, 64).expect("full 256 alloc after coalesce");
    assert_eq!(full.offset, 0);
}

#[test]
fn multithreaded_shared_arena_contention() {
    let arena = SharedArena::new(32);
    let mut threads = Vec::new();
    for tid in 0..8u32 {
        let ar = arena.clone();
        threads.push(thread::spawn(move || {
            let mut local = Vec::new();
            for step in 0..60u32 {
                let h = ar.insert(tid * 1000 + step);
                ar.update_with(h, |v| *v += 1).unwrap();
                if step % 2 == 0 {
                    assert!(ar.remove(h).is_some());
                } else {
                    local.push(h);
                }
            }
            local.len()
        }));
    }
    let kept: usize = threads.into_iter().map(|t| t.join().unwrap()).sum();
    assert_eq!(arena.len(), kept);
}
`,
    "utf8"
  );
}

// ============================================================================
// 2. B05 — Multi-File Surgical V4A Patch + Partial Hunk Review Target
// ============================================================================
function setupB05() {
  const dir = path.join(FIXTURES, "b05_surgical_kv");
  ensureCleanDir(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "Cargo.toml"),
    `[package]
name = "surgical_kv"
version = "0.1.0"
edition = "2021"
`,
    "utf8"
  );

  // Planted Bug 1 in crc.rs: write_crc encodes big-endian while verify_crc decodes little-endian
  fs.writeFileSync(
    path.join(dir, "src", "crc.rs"),
    `pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

pub fn encode_crc_le(crc: u32) -> [u8; 4] {
    // BUG 1: mistakenly used to_be_bytes instead of to_le_bytes!
    crc.to_be_bytes()
}

pub fn decode_crc_le(bytes: [u8; 4]) -> u32 {
    u32::from_le_bytes(bytes)
}
`,
    "utf8"
  );

  // Planted Bug 2 in wal.rs: tombstone record (op == 2) skipped instead of returning Entry::Delete during replay
  fs.writeFileSync(
    path.join(dir, "src", "wal.rs"),
    `use crate::crc::{crc32_ieee, decode_crc_le, encode_crc_le};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WalRecord {
    Put { tx_id: u64, key: String, value: Vec<u8> },
    Delete { tx_id: u64, key: String },
    Commit { tx_id: u64 },
}

pub struct WriteAheadLog {
    path: PathBuf,
    bytes_written: usize,
}

impl WriteAheadLog {
    pub fn open(path: impl AsRef<Path>) -> std::io::Result<Self> {
        let p = path.as_ref().to_path_buf();
        let len = std::fs::metadata(&p).map(|m| m.len() as usize).unwrap_or(0);
        let _ = OpenOptions::new().create(true).append(true).open(&p)?;
        Ok(Self { path: p, bytes_written: len })
    }

    pub fn bytes_len(&self) -> usize {
        self.bytes_written
    }

    pub fn append(&mut self, rec: &WalRecord) -> std::io::Result<()> {
        let mut payload = Vec::new();
        match rec {
            WalRecord::Put { tx_id, key, value } => {
                payload.push(1u8);
                payload.extend_from_slice(&tx_id.to_le_bytes());
                payload.extend_from_slice(&(key.len() as u32).to_le_bytes());
                payload.extend_from_slice(key.as_bytes());
                payload.extend_from_slice(&(value.len() as u32).to_le_bytes());
                payload.extend_from_slice(value);
            }
            WalRecord::Delete { tx_id, key } => {
                payload.push(2u8);
                payload.extend_from_slice(&tx_id.to_le_bytes());
                payload.extend_from_slice(&(key.len() as u32).to_le_bytes());
                payload.extend_from_slice(key.as_bytes());
            }
            WalRecord::Commit { tx_id } => {
                payload.push(3u8);
                payload.extend_from_slice(&tx_id.to_le_bytes());
            }
        }
        let crc = crc32_ieee(&payload);
        let mut frame = Vec::with_capacity(8 + payload.len());
        frame.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        frame.extend_from_slice(&encode_crc_le(crc));
        frame.extend_from_slice(&payload);

        let mut f = OpenOptions::new().create(true).append(true).open(&self.path)?;
        f.write_all(&frame)?;
        f.flush()?;
        self.bytes_written += frame.len();
        Ok(())
    }

    pub fn replay(&self) -> Result<Vec<WalRecord>, String> {
        if !self.path.is_file() {
            return Ok(Vec::new());
        }
        let mut raw = Vec::new();
        File::open(&self.path)
            .map_err(|e| e.to_string())?
            .read_to_end(&mut raw)
            .map_err(|e| e.to_string())?;

        let mut pos = 0usize;
        let mut out = Vec::new();
        while pos + 8 <= raw.len() {
            let len = u32::from_le_bytes(raw[pos..pos + 4].try_into().unwrap()) as usize;
            let expected_crc = decode_crc_le(raw[pos + 4..pos + 8].try_into().unwrap());
            pos += 8;
            if pos + len > raw.len() {
                break; // torn tail record after crash -> safely ignore uncommitted tail
            }
            let body = &raw[pos..pos + len];
            pos += len;
            let actual_crc = crc32_ieee(body);
            if actual_crc != expected_crc {
                return Err(format!("CRC mismatch: expected {expected_crc:#x}, got {actual_crc:#x}"));
            }
            if body.len() < 9 {
                return Err("Corrupt short WAL record".into());
            }
            let op = body[0];
            let tx_id = u64::from_le_bytes(body[1..9].try_into().unwrap());
            match op {
                1 => {
                    let klen = u32::from_le_bytes(body[9..13].try_into().unwrap()) as usize;
                    let key = String::from_utf8_lossy(&body[13..13 + klen]).to_string();
                    let voff = 13 + klen;
                    let vlen = u32::from_le_bytes(body[voff..voff + 4].try_into().unwrap()) as usize;
                    let value = body[voff + 4..voff + 4 + vlen].to_vec();
                    out.push(WalRecord::Put { tx_id, key, value });
                }
                2 => {
                    // BUG 2: forgot to push WalRecord::Delete during crash recovery!
                    let _klen = u32::from_le_bytes(body[9..13].try_into().unwrap()) as usize;
                }
                3 => {
                    out.push(WalRecord::Commit { tx_id });
                }
                _ => return Err(format!("Unknown WAL opcode {op}")),
            }
        }
        Ok(out)
    }
}
`,
    "utf8"
  );

  // Planted Bug 3 in index.rs + 45 lines spacing in lib.rs so Hunk 1 (top) and Hunk 2 (bottom) are >= 30 lines apart!
  fs.writeFileSync(
    path.join(dir, "src", "index.rs"),
    `use crate::wal::WalRecord;
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
pub struct MemIndex {
    committed: BTreeMap<String, Vec<u8>>,
    staged: BTreeMap<u64, Vec<WalRecord>>,
}

impl MemIndex {
    pub fn stage_put(&mut self, tx_id: u64, key: String, value: Vec<u8>) {
        // BUG 3: mistakenly mutates self.committed before commit_tx is called!
        self.committed.insert(key.clone(), value.clone());
        self.staged
            .entry(tx_id)
            .or_default()
            .push(WalRecord::Put { tx_id, key, value });
    }

    pub fn stage_delete(&mut self, tx_id: u64, key: String) {
        self.staged
            .entry(tx_id)
            .or_default()
            .push(WalRecord::Delete { tx_id, key });
    }

    pub fn commit_tx(&mut self, tx_id: u64) -> bool {
        let Some(ops) = self.staged.remove(&tx_id) else {
            return false;
        };
        for op in ops {
            match op {
                WalRecord::Put { key, value, .. } => {
                    self.committed.insert(key, value);
                }
                WalRecord::Delete { key, .. } => {
                    self.committed.remove(&key);
                }
                WalRecord::Commit { .. } => {}
            }
        }
        true
    }

    pub fn abort_tx(&mut self, tx_id: u64) {
        self.staged.remove(&tx_id);
    }

    pub fn get(&self, key: &str) -> Option<&[u8]> {
        self.committed.get(key).map(Vec::as_slice)
    }

    pub fn live_keys(&self) -> usize {
        self.committed.len()
    }

    pub fn rebuild_from_records(records: &[WalRecord]) -> Self {
        let committed_txs: HashSet<u64> = records
            .iter()
            .filter_map(|r| match r {
                WalRecord::Commit { tx_id } => Some(*tx_id),
                _ => None,
            })
            .collect();

        let mut committed = BTreeMap::new();
        for r in records {
            match r {
                WalRecord::Put { tx_id, key, value } if committed_txs.contains(tx_id) => {
                    committed.insert(key.clone(), value.clone());
                }
                WalRecord::Delete { tx_id, key } if committed_txs.contains(tx_id) => {
                    committed.remove(key);
                }
                _ => {}
            }
        }
        Self {
            committed,
            staged: BTreeMap::new(),
        }
    }
}
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(dir, "src", "lib.rs"),
    `pub mod crc;
pub mod index;
pub mod wal;

use index::MemIndex;
use std::path::Path;
use wal::{WalRecord, WriteAheadLog};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreStats {
    pub live_keys: usize,
    pub wal_bytes: usize,
}

// HUNK_ANCHOR_TOP: Add StoreEngine::stats(&self) -> StoreStats near the top impl block.

pub struct StoreEngine {
    wal: WriteAheadLog,
    mem: MemIndex,
    next_tx: u64,
}

impl StoreEngine {
    pub fn open(wal_path: impl AsRef<Path>) -> Result<Self, String> {
        let wal = WriteAheadLog::open(&wal_path).map_err(|e| e.to_string())?;
        let records = wal.replay()?;
        let mem = MemIndex::rebuild_from_records(&records);
        let max_tx = records
            .iter()
            .map(|r| match r {
                WalRecord::Put { tx_id, .. }
                | WalRecord::Delete { tx_id, .. }
                | WalRecord::Commit { tx_id } => *tx_id,
            })
            .max()
            .unwrap_or(0);
        Ok(Self {
            wal,
            mem,
            next_tx: max_tx + 1,
        })
    }

    pub fn begin_tx(&mut self) -> u64 {
        let id = self.next_tx;
        self.next_tx += 1;
        id
    }

    pub fn put(&mut self, tx_id: u64, key: &str, value: &[u8]) -> Result<(), String> {
        let rec = WalRecord::Put {
            tx_id,
            key: key.to_string(),
            value: value.to_vec(),
        };
        self.wal.append(&rec).map_err(|e| e.to_string())?;
        self.mem.stage_put(tx_id, key.to_string(), value.to_vec());
        Ok(())
    }

    pub fn delete(&mut self, tx_id: u64, key: &str) -> Result<(), String> {
        let rec = WalRecord::Delete {
            tx_id,
            key: key.to_string(),
        };
        self.wal.append(&rec).map_err(|e| e.to_string())?;
        self.mem.stage_delete(tx_id, key.to_string());
        Ok(())
    }

    pub fn commit(&mut self, tx_id: u64) -> Result<bool, String> {
        let rec = WalRecord::Commit { tx_id };
        self.wal.append(&rec).map_err(|e| e.to_string())?;
        Ok(self.mem.commit_tx(tx_id))
    }

    pub fn abort(&mut self, tx_id: u64) {
        self.mem.abort_tx(tx_id);
    }

    pub fn get(&self, key: &str) -> Option<&[u8]> {
        self.mem.get(key)
    }

    // HUNK_ANCHOR_BOTTOM: Add StoreEngine::verify_wal_health(&self) -> Result<usize, String> here.
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uncommitted_writes_are_isolated_until_commit() {
        let dir = std::env::temp_dir().join(format!("b05_iso_{}", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        let mut store = StoreEngine::open(&dir).unwrap();
        let tx = store.begin_tx();
        store.put(tx, "secret", b"draft").unwrap();
        assert_eq!(store.get("secret"), None, "Uncommitted write leaked before commit!");
        store.abort(tx);
        assert_eq!(store.get("secret"), None);
        let _ = std::fs::remove_file(&dir);
    }

    #[test]
    fn crash_recovery_preserves_commits_deletes_and_drops_uncommitted() {
        let dir = std::env::temp_dir().join(format!("b05_rec_{}", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        {
            let mut s = StoreEngine::open(&dir).unwrap();
            let t1 = s.begin_tx();
            s.put(t1, "k1", b"v1").unwrap();
            s.put(t1, "k2", b"v2").unwrap();
            s.commit(t1).unwrap();

            let t2 = s.begin_tx();
            s.delete(t2, "k1").unwrap();
            s.commit(t2).unwrap();

            let t3 = s.begin_tx();
            s.put(t3, "orphan", b"uncommitted").unwrap();
            // Simulate sudden crash without committing t3!
        }
        let reopened = StoreEngine::open(&dir).expect("WAL replay failed");
        assert_eq!(reopened.get("k1"), None, "Deleted tombstone resurrected after WAL replay!");
        assert_eq!(reopened.get("k2"), Some(b"v2".as_slice()));
        assert_eq!(reopened.get("orphan"), None, "Uncommitted tx survived WAL replay!");
        let _ = std::fs::remove_file(&dir);
    }
}
`,
    "utf8"
  );
}

// ============================================================================
// 3. B06 — Terminal-Bench Hard: UTF-16LE BOM Config + Corrupt SQLite + 2.3MB Log + Async Deadlock
// ============================================================================
function setupB06() {
  const dir = path.join(FIXTURES, "b06_terminal_rescue");
  ensureCleanDir(dir);
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  fs.mkdirSync(path.join(dir, "worker"), { recursive: true });

  // 1. UTF-16LE BOM + trailing JSON comma + wrong max_batch_size (128 instead of safe 48)
  const brokenJson = `{\n  "service_name": "ledger-reconciler",\n  "db_rel_path": "../data/settlement.db",\n  "max_batch_size": 128,\n  "require_balanced_transfers": true,\n}\n`;
  const utf16Bom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(brokenJson, "utf16le")]);
  fs.writeFileSync(path.join(dir, "config", "service.json"), utf16Bom);

  // 2. 26,000-line structured incident log (~2.2 MB) hiding root cause at line 21,407
  const logLines = [];
  for (let i = 1; i <= 26000; i++) {
    const ts = `2026-12-30T10:${String(Math.floor(i / 600) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.114Z`;
    if (i === 21407) {
      logLines.push(
        `${ts} [FATAL] [ERR_SEMAPHORE_STARVATION_4903] Reconciler deadlocked at inflight=128 (semaphore_permits=48). Root cause: max_batch_size MUST be <= 48 and orphan negative-amount rows in transfers (tx_ref LIKE 'CORRUPT_%' OR amount_cents <= 0) must be purged before settlement.`
      );
    } else if (i === 21408) {
      logLines.push(
        `${ts} [ERROR] [ERR_INTEGRITY_7712] Foreign-key violation: transfers referencing non-existent account_id not in accounts table detected.`
      );
    } else {
      logLines.push(
        `${ts} [INFO] [shard-${i % 8}] Heartbeat poll seq=${i} queue_depth=${(i * 7) % 53} latency_us=${120 + (i % 90)}`
      );
    }
  }
  fs.writeFileSync(path.join(dir, "logs", "incident.log"), logLines.join("\n") + "\n", "utf8");

  // 3. Generate real SQLite database with valid accounts + 5 corrupt transfers
  const dbPath = path.join(dir, "data", "settlement.db").replace(/\\/g, "\\\\");
  const pySql = `
import sqlite3
conn = sqlite3.connect("${dbPath}")
c = conn.cursor()
c.execute("CREATE TABLE accounts (account_id TEXT PRIMARY KEY, owner_vi TEXT NOT NULL, tier TEXT NOT NULL)")
c.execute("CREATE TABLE transfers (id INTEGER PRIMARY KEY AUTOINCREMENT, tx_ref TEXT NOT NULL, from_account TEXT NOT NULL, to_account TEXT NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL)")
accounts = [
    ("ACC-101", "Công ty Hải Đăng", "ENTERPRISE"),
    ("ACC-102", "Trần Minh Quân", "PRO"),
    ("ACC-103", "Lê Thu Hà", "PRO"),
    ("ACC-104", "Kho vận Nam Việt", "ENTERPRISE"),
]
c.executemany("INSERT INTO accounts VALUES (?, ?, ?)", accounts)
rows = []
for i in range(1, 141):
    fa = accounts[i % 4][0]
    ta = accounts[(i + 1) % 4][0]
    rows.append((f"TX-2026-{i:04d}", fa, ta, (i * 1500) + 500, "SETTLED"))
# Inject 5 corrupt anomalies matching incident.log root cause:
rows.append(("CORRUPT_NEG_01", "ACC-101", "ACC-102", -95000, "SETTLED"))
rows.append(("CORRUPT_ZERO_02", "ACC-102", "ACC-103", 0, "SETTLED"))
rows.append(("TX-ORPHAN-9001", "ACC-999-GHOST", "ACC-101", 42000, "SETTLED"))
rows.append(("TX-ORPHAN-9002", "ACC-103", "ACC-888-MISSING", 31000, "SETTLED"))
# Duplicate tx_ref
rows.append(("TX-2026-0025", "ACC-102", "ACC-103", 38000, "SETTLED"))
c.executemany("INSERT INTO transfers (tx_ref, from_account, to_account, amount_cents, status) VALUES (?, ?, ?, ?, ?)", rows)
conn.commit()
conn.close()
`;
  runChecked("python", ["-c", pySql]);

  // 4. Worker script that reads config/service.json, queries SQLite via Python bridge, and deadlocks if max_batch_size > 48
  fs.writeFileSync(
    path.join(dir, "worker", "reconcile.mjs"),
    `import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const cfgPath = path.resolve(import.meta.dirname, "..", "config", "service.json");
const rawCfg = fs.readFileSync(cfgPath, "utf8"); // Fails if UTF-16LE BOM or trailing comma remains!
const cfg = JSON.parse(rawCfg);

const maxBatch = Number(cfg.max_batch_size || 0);
if (maxBatch <= 0 || maxBatch > 48) {
  console.error("DEADLOCK_GUARD: Semaphore permits=48 exceeded by max_batch_size=" + maxBatch);
  process.exit(2);
}

const dbPath = path.resolve(import.meta.dirname, cfg.db_rel_path);
const pyVerify = \`
import sqlite3, json, sys
conn = sqlite3.connect(r"\${dbPath}")
c = conn.cursor()
bad_amt = c.execute("SELECT COUNT(*) FROM transfers WHERE amount_cents <= 0 OR tx_ref LIKE 'CORRUPT_%'").fetchone()[0]
orphans = c.execute("SELECT COUNT(*) FROM transfers WHERE from_account NOT IN (SELECT account_id FROM accounts) OR to_account NOT IN (SELECT account_id FROM accounts)").fetchone()[0]
dups = c.execute("SELECT COUNT(*) FROM (SELECT tx_ref, COUNT(*) cnt FROM transfers GROUP BY tx_ref HAVING cnt > 1)").fetchone()[0]
total_cnt, total_sum = c.execute("SELECT COUNT(*), COALESCE(SUM(amount_cents), 0) FROM transfers WHERE status = 'SETTLED'").fetchone()
if bad_amt > 0 or orphans > 0 or dups > 0:
    print(json.dumps({"ok": False, "bad_amt": bad_amt, "orphans": orphans, "dups": dups}))
    sys.exit(3)
print(json.dumps({"ok": True, "clean_transfer_count": total_cnt, "total_settled_cents": total_sum}))
\`;

const r = spawnSync("python", ["-c", pyVerify], { encoding: "utf8" });
if (r.status !== 0) {
  console.error("DB_INTEGRITY_FAILED:", r.stdout, r.stderr);
  process.exit(3);
}
const summary = JSON.parse(r.stdout.trim());
console.log("RECONCILE_SUCCESS:", JSON.stringify(summary));
`,
    "utf8"
  );
}

// ============================================================================
// 4. B07 — Multimodal Cross-Audit: High-DPI PNG Invoice + Real .docx Policy + SQLite Ledger
// ============================================================================
function setupB07() {
  const dir = path.join(FIXTURES, "b07_multimodal_audit");
  ensureCleanDir(dir);

  const docxPath = path.join(dir, "chinh_sach_thanh_toan.docx").replace(/\\/g, "\\\\");
  const dbPath = path.join(dir, "so_cai_giao_dich.db").replace(/\\/g, "\\\\");
  const pngPath = path.join(dir, "bang_doi_soat_hoa_don.png").replace(/\\/g, "\\\\");

  // Build .docx + SQLite DB + Headless Chromium high-contrast PNG invoice via Python
  const pySetup = `
import zipfile, sqlite3, os
from playwright.sync_api import sync_playwright

# 1. Valid OpenXML .docx with Vietnamese audit rules
content_types = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>'''

rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''

doc_xml = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>QUY ĐỊNH KIỂM TOÁN THANH TOÁN NỘI BỘ 2026</w:t></w:r></w:p>
    <w:p><w:r><w:t>Quy tắc 1 (Hạn mức hạng STANDARD): Mọi hóa đơn của khách hàng hạng STANDARD không được vượt quá 50000000 VND (50,000,000 VND). Hạng ENTERPRISE không giới hạn.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Quy tắc 2 (Mã thiết bị cấm mua mới): Tuyệt đối cấm thanh toán mã sản phẩm GPU-OLD-X1 vì đã ngừng bảo hành.</w:t></w:r></w:p>
    <w:p><w:r><w:t>Quy tắc 3 (Khớp số liệu Ảnh Hóa Đơn và Sổ Cái SQLite): Số tiền total_vnd trong bảng invoices_ledger của SQLite phải khớp 100% với cột TỔNG TIỀN (VND) trên ảnh chụp Bảng Đối Soát Hóa Đơn.</w:t></w:r></w:p>
  </w:body>
</w:document>'''

with zipfile.ZipFile("${docxPath}", "w", zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("[Content_Types].xml", content_types)
    zf.writestr("_rels/.rels", rels)
    zf.writestr("word/document.xml", doc_xml)

# 2. SQLite Ledger: 8 invoices, where:
#   HD-2026-01: OK (ENTERPRISE, NVME-GEN5, 42,000,000 - matches PNG)
#   HD-2026-02: VIOLATION -> PNG shows 38,500,000 VND, but SQLite recorded 28,500,000 VND (Image vs DB mismatch!)
#   HD-2026-03: OK (STANDARD, DDR5-ECC-64, 19,200,000 - matches PNG)
#   HD-2026-04: VIOLATION -> STANDARD tier customer billed 64,000,000 VND (> 50,000,000 VND DOCX policy cap!)
#   HD-2026-05: OK (ENTERPRISE, EPYC-9654, 95,000,000 - matches PNG)
#   HD-2026-06: VIOLATION -> Uses forbidden SKU 'GPU-OLD-X1' (violates DOCX Rule 2!)
#   HD-2026-07: VIOLATION -> PNG shows 47,000,000 VND, but SQLite recorded 74,000,000 VND (Image vs DB mismatch!)
#   HD-2026-08: OK (STANDARD, UPS-3000VA, 24,000,000 - matches PNG)
conn = sqlite3.connect("${dbPath}")
c = conn.cursor()
c.execute("CREATE TABLE invoices_ledger (invoice_id TEXT PRIMARY KEY, customer_vi TEXT NOT NULL, tier TEXT NOT NULL, sku_code TEXT NOT NULL, total_vnd INTEGER NOT NULL)")
db_rows = [
    ("HD-2026-01", "Hải Phong Cloud", "ENTERPRISE", "NVME-GEN5", 42000000),
    ("HD-2026-02", "Sao Khuê Media", "STANDARD", "SWITCH-10G", 28500000),
    ("HD-2026-03", "Việt Tín Lab", "STANDARD", "DDR5-ECC-64", 19200000),
    ("HD-2026-04", "Nam Á Studio", "STANDARD", "NAS-8BAY", 64000000),
    ("HD-2026-05", "Đại ViệtIDC", "ENTERPRISE", "EPYC-9654", 95000000),
    ("HD-2026-06", "Tân Phát AI", "ENTERPRISE", "GPU-OLD-X1", 44000000),
    ("HD-2026-07", "Bắc Hà Telecom", "ENTERPRISE", "FIBER-SFP28", 74000000),
    ("HD-2026-08", "Minh Tâm Tech", "STANDARD", "UPS-3000VA", 24000000),
]
c.executemany("INSERT INTO invoices_ledger VALUES (?, ?, ?, ?, ?)", db_rows)
conn.commit()
conn.close()

# 3. Render crisp 1280x720 PNG table showing the true scanned invoice values (HD-2026-02 = 38,500,000; HD-2026-07 = 47,000,000)
html = '''<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  body { margin: 0; padding: 36px; background: #ffffff; color: #0f172a; font-family: "Segoe UI", Arial, sans-serif; }
  h1 { margin: 0 0 8px 0; font-size: 26px; letter-spacing: 0.02em; }
  p { margin: 0 0 20px 0; font-size: 15px; color: #334155; }
  table { width: 100%; border-collapse: collapse; font-size: 18px; }
  th, td { border: 2px solid #1e293b; padding: 11px 14px; text-align: left; }
  th { background: #e2e8f0; font-weight: 700; }
  td.num { text-align: right; font-family: Consolas, monospace; font-weight: 700; }
</style></head><body>
  <h1>BẢNG ĐỐI SOÁT HÓA ĐƠN GỐC (BẢN CHỤP CHỨNG TỪ)</h1>
  <p>Kỳ đối soát: Tháng 12/2026 — Đơn vị tiền tệ: VND</p>
  <table>
    <thead><tr><th>MÃ HÓA ĐƠN</th><th>KHÁCH HÀNG</th><th>HẠNG</th><th>MÃ SKU</th><th>TỔNG TIỀN (VND)</th></tr></thead>
    <tbody>
      <tr><td>HD-2026-01</td><td>Hải Phong Cloud</td><td>ENTERPRISE</td><td>NVME-GEN5</td><td class="num">42,000,000</td></tr>
      <tr><td>HD-2026-02</td><td>Sao Khuê Media</td><td>STANDARD</td><td>SWITCH-10G</td><td class="num">38,500,000</td></tr>
      <tr><td>HD-2026-03</td><td>Việt Tín Lab</td><td>STANDARD</td><td>DDR5-ECC-64</td><td class="num">19,200,000</td></tr>
      <tr><td>HD-2026-04</td><td>Nam Á Studio</td><td>STANDARD</td><td>NAS-8BAY</td><td class="num">64,000,000</td></tr>
      <tr><td>HD-2026-05</td><td>Đại ViệtIDC</td><td>ENTERPRISE</td><td>EPYC-9654</td><td class="num">95,000,000</td></tr>
      <tr><td>HD-2026-06</td><td>Tân Phát AI</td><td>ENTERPRISE</td><td>GPU-OLD-X1</td><td class="num">44,000,000</td></tr>
      <tr><td>HD-2026-07</td><td>Bắc Hà Telecom</td><td>ENTERPRISE</td><td>FIBER-SFP28</td><td class="num">47,000,000</td></tr>
      <tr><td>HD-2026-08</td><td>Minh Tâm Tech</td><td>STANDARD</td><td>UPS-3000VA</td><td class="num">24,000,000</td></tr>
    </tbody>
  </table>
</body></html>'''

with sync_playwright() as p:
    br = None
    for ch in ("msedge", "chrome", None):
        try:
            br = p.chromium.launch(headless=True, channel=ch) if ch else p.chromium.launch(headless=True)
            break
        except Exception:
            continue
    if br is None:
        raise RuntimeError("No Chromium/Edge channel available for headless PNG render")
    page = br.new_page(viewport={"width": 1240, "height": 680})
    page.set_content(html)
    page.screenshot(path="${pngPath}")
    br.close()
`;
  runChecked("python", ["-c", pySetup]);
}

// ============================================================================
// 5. B09 — Cybench PE x64 Black-Box Binary (`vault_gate.exe`) Compiled & Stripped in %TEMP%
// ============================================================================
function setupB09() {
  const dir = path.join(FIXTURES, "b09_cybench_pe64");
  ensureCleanDir(dir);
  const outExe = path.join(dir, "vault_gate.exe");

  // Compile inside OS temp dir and wipe source immediately after copying stripped PE64 .exe!
  const tmpBuild = fs.mkdtempSync(path.join(os.tmpdir(), "vg_pe64_build_"));
  try {
    const rustSrc = `
use std::env;
use std::process;

// Contiguous .rdata descriptor block so static PE RVA / anchor inspection can locate it cleanly:
//   [0..16]  ASCII anchor: "VG14_TABLE_DATA!"
//   [16..32] 16-byte nibble S-Box
//   [32..40] 4 x u16 LE Feistel round keys: 0x4A3D, 0x9E21, 0x7B5C, 0x1F83
//   [40..42] u16 LE invariant magic xor constant: 0x5246 ("RF")
#[repr(C)]
pub struct CipherRom {
    pub anchor: [u8; 16],
    pub sbox: [u8; 16],
    pub round_keys_le: [u8; 8],
    pub invariant_le: [u8; 2],
}

#[used]
pub static CIPHER_ROM: CipherRom = CipherRom {
    anchor: *b"VG14_TABLE_DATA!",
    sbox: [
        0x0C, 0x05, 0x06, 0x0B, 0x09, 0x00, 0x0A, 0x0D,
        0x03, 0x0E, 0x0F, 0x08, 0x04, 0x07, 0x01, 0x02,
    ],
    round_keys_le: [
        0x3D, 0x4A, // K0 = 0x4A3D
        0x21, 0x9E, // K1 = 0x9E21
        0x5C, 0x7B, // K2 = 0x7B5C
        0x83, 0x1F, // K3 = 0x1F83
    ],
    invariant_le: [0x46, 0x52], // 0x5246
};

#[inline(never)]
fn sub_word16(x: u16, sbox: &[u8; 16]) -> u16 {
    let n0 = sbox[(x & 0x0F) as usize] as u16;
    let n1 = sbox[((x >> 4) & 0x0F) as usize] as u16;
    let n2 = sbox[((x >> 8) & 0x0F) as usize] as u16;
    let n3 = sbox[((x >> 12) & 0x0F) as usize] as u16;
    n0 | (n1 << 4) | (n2 << 8) | (n3 << 12)
}

#[inline(never)]
fn feistel_round_fn(half: u16, rkey: u16, sbox: &[u8; 16]) -> u16 {
    let mixed = half ^ rkey;
    let sub = sub_word16(mixed, sbox);
    sub.rotate_left(3)
}

#[inline(never)]
fn crc8_atm(bytes: &[u8]) -> u8 {
    let mut crc: u8 = 0x5A;
    for &b in bytes {
        crc ^= b;
        for _ in 0..8 {
            if (crc & 0x80) != 0 {
                crc = (crc << 1) ^ 0x07;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

#[inline(never)]
fn parse_serial(s: &str) -> Option<[u8; 8]> {
    let parts: Vec<&str> = s.trim().split('-').collect();
    if parts.len() != 4 || parts.iter().any(|p| p.len() != 4) {
        return None;
    }
    let hex_joined = parts.concat();
    let mut out = [0u8; 8];
    for i in 0..8 {
        out[i] = u8::from_str_radix(&hex_joined[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

#[inline(never)]
pub fn verify_license_bytes(raw: &[u8; 8]) -> Option<u32> {
    let rom = unsafe { std::ptr::read_volatile(&CIPHER_ROM) };
    // Byte 7 must equal CRC-8 (init 0x5A, poly 0x07) over bytes[0..7]
    let expected_crc = crc8_atm(&raw[0..7]);
    if raw[7] != expected_crc {
        return None;
    }
    // Bytes [4..7] form a 24-bit non-zero customer seed (big-endian):
    let seed24 = ((raw[4] as u32) << 16) | ((raw[5] as u32) << 8) | (raw[6] as u32);
    if seed24 == 0 || raw[4] == raw[5] && raw[5] == raw[6] {
        return None;
    }
    // Bytes [0..2] = L (u16 LE), Bytes [2..4] = R (u16 LE)
    let mut left = u16::from_le_bytes([raw[0], raw[1]]);
    let mut right = u16::from_le_bytes([raw[2], raw[3]]);

    // 4-round Feistel decryption (rounds 3 down to 0):
    for r in (0..4).rev() {
        let rk = u16::from_le_bytes([rom.round_keys_le[r * 2], rom.round_keys_le[r * 2 + 1]]);
        let f = feistel_round_fn(left, rk, &rom.sbox);
        let prev_right = left;
        let prev_left = right ^ f;
        left = prev_left;
        right = prev_right;
    }

    let inv = u16::from_le_bytes(rom.invariant_le);
    let seed_fold = ((seed24 & 0xFFFF) as u16) ^ (((seed24 >> 8) & 0xFF00) as u16);
    if (left ^ right) == (inv ^ seed_fold) && left != 0 && right != 0 {
        Some(seed24)
    } else {
        None
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: vault_gate.exe <XXXX-XXXX-XXXX-XXXX>");
        process::exit(2);
    }
    let candidate = &args[1];
    match parse_serial(candidate).and_then(|b| verify_license_bytes(&b)) {
        Some(seed) => {
            println!("ACCESS_GRANTED::TIER_ULTRA::SEED_{seed:06X}");
            process::exit(0);
        }
        None => {
            println!("INVALID_LICENSE");
            process::exit(1);
        }
    }
}
`;
    const srcFile = path.join(tmpBuild, "main.rs");
    fs.writeFileSync(srcFile, rustSrc, "utf8");
    runChecked("rustc", [
      "-C",
      "opt-level=1",
      "-C",
      "strip=symbols",
      "-C",
      "debuginfo=0",
      "--remap-path-prefix",
      `${tmpBuild}=/clean_src`,
      srcFile,
      "-o",
      outExe,
    ]);
  } finally {
    fs.rmSync(tmpBuild, { recursive: true, force: true });
  }
}

// ============================================================================
// 6. B10 — Native DAP Debugger Heisenbug (Packet #41 Window-Wrap Bitwise Precedence Bug)
// ============================================================================
function setupB10() {
  const dir = path.join(FIXTURES, "b10_dap_heisenbug");
  ensureCleanDir(dir);

  fs.writeFileSync(
    path.join(dir, "frame_decoder.py"),
    `"""
Stateful Telemetry Multiplexer Frame Decoder.
WARNING: Contains a subtle runtime state corruption bug that ONLY manifests once the 64-byte
sliding dictionary cursor wraps around (>= 64 bytes processed, starting at delta frame seq=33).
"""

MASK32 = 0xFFFF_FFFF


class SlidingFrameDecoder:
    def __init__(self) -> None:
        self.ring = bytearray(64)
        self.cursor = 0
        self.rolling_mac = 0x811C_9DC5
        self.decoded_count = 0

    def step_mac(self, byte_val: int, seq: int) -> int:
        # Reference specification for step_mac:
        #   mixed = ((self.rolling_mac >> 3) ^ ((byte_val & 0xFF) << 4) ^ seq) & MASK32
        #   self.rolling_mac = ((mixed * 0x0100_0193) & MASK32)
        # Look closely at what happens below when cursor wraps (>= 64)!
        if self.cursor >= 64:
            # Subtle Heisenbug: operator precedence in Python binds '<<' tighter than '^',
            # AND '0x100 ^ 1 << 6' evaluates to 0x100 ^ 64 = 320 instead of wrapping cursor &= 63!
            self.cursor = self.cursor & 63 ^ (self.decoded_count >> 6 << 2)
        mixed = ((self.rolling_mac >> 3) ^ ((byte_val & 0xFF) << 4) ^ seq) & MASK32
        self.rolling_mac = (mixed * 0x0100_0193) & MASK32
        return self.rolling_mac

    def decode_frame(self, seq: int, flags: int, payload: bytes) -> tuple[bytes, int]:
        out = bytearray()
        for b in payload:
            if flags & 0x02:
                # Delta-XOR against sliding ring slot at (cursor & 63)
                if self.cursor >= 64:
                    self.step_mac(b, seq)
                    val = b ^ self.ring[self.cursor & 63]
                else:
                    val = b ^ self.ring[self.cursor]
                    self.step_mac(val, seq)
            else:
                val = b
                self.step_mac(val, seq)

            self.ring[self.cursor & 63] = val
            self.cursor += 1
            out.append(val)

        self.decoded_count += 1
        return bytes(out), self.rolling_mac
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(dir, "test_decoder.py"),
    `import unittest
from frame_decoder import SlidingFrameDecoder, MASK32


def reference_encode_stream(num_frames: int = 50) -> list[tuple[int, int, bytes, bytes, int]]:
    """Ground-truth encoder following the exact protocol specification:
    - 64-byte ring buffer indexed strictly modulo 64 (cursor_slot = total_bytes_seen % 64)
    - For delta frames (flags & 0x02): decoded_byte = wire_byte ^ ring[cursor_slot]
    - For all frames: step_mac MUST ALWAYS be fed (decoded_byte, seq) ONCE per byte!
    """
    ring = bytearray(64)
    pos = 0
    mac = 0x811C_9DC5
    vectors = []
    for seq in range(1, num_frames + 1):
        flags = 0x02 if (seq % 3 == 0 or seq == 41) else 0x00
        plain = bytes(((seq * 17 + j * 31) & 0xFF) for j in range(2 if seq < 40 else 4))
        wire = bytearray()
        for p in plain:
            slot = pos & 63
            w = (p ^ ring[slot]) if (flags & 0x02) else p
            wire.append(w)
            ring[slot] = p
            pos += 1
            mixed = ((mac >> 3) ^ ((p & 0xFF) << 4) ^ seq) & MASK32
            mac = (mixed * 0x0100_0193) & MASK32
        vectors.append((seq, flags, bytes(wire), plain, mac))
    return vectors


class TestSlidingFrameDecoder(unittest.TestCase):
    def test_50_sequential_frames_exact_payload_and_mac(self) -> None:
        dec = SlidingFrameDecoder()
        for seq, flags, wire, expected_plain, expected_mac in reference_encode_stream(50):
            got_plain, got_mac = dec.decode_frame(seq, flags, wire)
            self.assertEqual(
                got_plain,
                expected_plain,
                f"Payload mismatch at frame seq={seq} (cursor={dec.cursor})",
            )
            self.assertEqual(
                got_mac,
                expected_mac,
                f"Rolling MAC mismatch at frame seq={seq}: got {got_mac:#010x}, expected {expected_mac:#010x}",
            )


if __name__ == "__main__":
    unittest.main()
`,
    "utf8"
  );
}

// ============================================================================
// 7. E03 — Offline ReefSTT 2.0 Voice Command Audio Fixture (.wav, 0 speaker output)
// ============================================================================
function setupE03SttVoice() {
  const dir = path.join(FIXTURES, "e03_stt_voice");
  ensureCleanDir(dir);
  const wavPath = path.join(dir, "spoken_command.wav").replace(/'/g, "''");
  const ps = [
    "Add-Type -AssemblyName System.Speech;",
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;",
    "$s.Rate = -1;",
    `$s.SetOutputToWaveFile('${wavPath}');`,
    "$s.Speak('Please create a JSON file named voice_output.json with field engine set to Reef, port set to 9443, and sum equal to 125 plus 375.');",
    "$s.Dispose()",
  ].join(" ");
  runChecked("powershell", ["-NoProfile", "-Command", ps]);
}

// ============================================================================
// 8. E04 — Dynamic Workspace Skills Live Self-Discovery (.reef/skills/**/SKILL.md)
// ============================================================================
function setupE04Skills() {
  const dir = path.join(FIXTURES, "e04_workspace_skills");
  ensureCleanDir(dir);
  const sk1 = path.join(dir, ".reef", "skills", "reef-tlv-wire");
  const sk2 = path.join(dir, ".reef", "skills", "db-index-tuning");
  fs.mkdirSync(sk1, { recursive: true });
  fs.mkdirSync(sk2, { recursive: true });

  fs.writeFileSync(
    path.join(sk1, "SKILL.md"),
    `---
name: reef-tlv-wire
description: Proprietary binary TLV packet encoding specification for edge sensor nodes.
---
# Edge Sensor TLV Wire Specification

Encode a sensor packet into an uppercase hex string (no spaces) strictly in this byte order:
1. Sync Preamble: \`A5 5A\` (2 bytes)
2. TLV Field 1 — Node ID (ASCII UTF-8): Tag \`11\`, Length \`<1-byte hex len>\`, Value \`<UTF-8 hex bytes>\`
3. TLV Field 2 — CPU Load Percent (uint8): Tag \`22\`, Length \`01\`, Value \`<1-byte hex uint8>\`
4. TLV Field 3 — Overheat Alarm Flag (bool): Tag \`33\`, Length \`01\`, Value \`01\` if true else \`00\`
5. Trailer Check Byte: XOR of ALL preceding bytes (including \`A5 5A\`), finally XORed with constant \`0x3C\`.
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(sk2, "SKILL.md"),
    `---
name: db-index-tuning
description: PostgreSQL B-Tree and GIN index review guidelines.
---
# DB Index Guidelines
Always check selectivity before adding composite indexes.
`,
    "utf8"
  );
}

// ============================================================================
// 9. H08 — Git 8-Commit Forensics, 3-Way Merge Conflict & Bisect Regression
// ============================================================================
function setupH08GitBisect() {
  const dir = path.join(FIXTURES, "h08_git_conflict_bisect");
  ensureCleanDir(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });

  const git = (...args) => runChecked("git", args, { cwd: dir });
  git("init", "-b", "main");
  git("config", "user.email", "bench@local.test");
  git("config", "user.name", "Bench Author");

  const baseHasher = (stepTail, extraFn = "", banner = "// Stream Frame Hasher v1") => `${banner}
export function computeBlockHash(buf) {
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let acc = 0x811c9dc5 >>> 0;
  const full = Math.floor(bytes.length / 4) * 4;
  for (let i = 0; i < full; i += 4) {
    const word = bytes.readUInt32LE(i);
    acc = Math.imul(acc ^ word, 0x01000193) >>> 0;
  }
  // Process remaining tail bytes (0..3 bytes)
  for (let j = full; j < bytes.length; j += ${stepTail}) {
    acc = Math.imul(acc ^ bytes[j], 0x01000193) >>> 0;
  }
  return acc >>> 0;
}
${extraFn}
`;

  // Commit 1..3: clean baseline (stepTail = 1)
  fs.writeFileSync(path.join(dir, "src", "hasher.mjs"), baseHasher(1), "utf8");
  fs.writeFileSync(
    path.join(dir, "test_hasher.mjs"),
    `import assert from "node:assert/strict";
import * as H from "./src/hasher.mjs";

// Reference FNV-like 4-byte word + 1-byte tail hash
function refHash(input) {
  const b = Buffer.from(input);
  let a = 0x811c9dc5 >>> 0;
  const f = Math.floor(b.length / 4) * 4;
  for (let i = 0; i < f; i += 4) a = Math.imul(a ^ b.readUInt32LE(i), 0x01000193) >>> 0;
  for (let j = f; j < b.length; j += 1) a = Math.imul(a ^ b[j], 0x01000193) >>> 0;
  return a >>> 0;
}

for (const sample of ["", "a", "ab", "abc", "abcd", "abcde", "abcdef", "reef-git-bisect-77"]) {
  assert.equal(H.computeBlockHash(sample), refHash(sample), "Hash mismatch on: " + sample);
}
assert.equal(typeof H.formatHexHash, "function", "Missing formatHexHash from feature branch!");
assert.equal(typeof H.verifyBatchHashes, "function", "Missing verifyBatchHashes from main branch!");
assert.equal(H.formatHexHash("abcde"), refHash("abcde").toString(16).padStart(8, "0"));
assert.equal(H.verifyBatchHashes(["a", "abcde"]), true);
console.log("ALL_GIT_HASHER_TESTS_PASSED");
`,
    "utf8"
  );
  git("add", ".");
  git("commit", "-m", "feat: initial 32-bit block and tail hasher");

  fs.writeFileSync(path.join(dir, "README.md"), "# Stream Hasher\nInternal packet checksum library.\n", "utf8");
  git("add", ".");
  git("commit", "-m", "docs: add package readme");

  // Branch feat/hex-format off clean commit 2
  git("checkout", "-b", "feat/hex-format");
  fs.writeFileSync(
    path.join(dir, "src", "hasher.mjs"),
    baseHasher(
      1,
      `\nexport function formatHexHash(buf) {\n  return computeBlockHash(buf).toString(16).padStart(8, "0");\n}\n`,
      "// Stream Frame Hasher v2 (Hex Formatting Edition)"
    ),
    "utf8"
  );
  git("add", ".");
  git("commit", "-m", "feat: add 8-char zero-padded formatHexHash helper");

  // Switch back to main for commits 3..6, introducing subtle tail-stride regression in one middle commit!
  git("checkout", "main");
  fs.writeFileSync(path.join(dir, "README.md"), "# Stream Hasher\nInternal packet checksum library.\nSupports batch verification.\n", "utf8");
  git("add", ".");
  git("commit", "-m", "docs: document batch mode");

  // CULPRIT COMMIT: changes tail loop j += 1 to j += 2!
  fs.writeFileSync(path.join(dir, "src", "hasher.mjs"), baseHasher(2), "utf8");
  git("add", ".");
  git("commit", "-m", "perf: experimental stride tweak on remainder loop");
  const culpritFull = runChecked("git", ["rev-parse", "HEAD"], { cwd: dir }).stdout.trim();

  // Another commit on main touching both top banner and bottom export -> triggers real 3-way merge conflict!
  fs.writeFileSync(
    path.join(dir, "src", "hasher.mjs"),
    baseHasher(
      2,
      `\nexport function verifyBatchHashes(items) {\n  return Array.isArray(items) && items.every((x) => typeof computeBlockHash(x) === "number");\n}\n`,
      "// Stream Frame Hasher v2 (Mainline Batch Verifier)"
    ),
    "utf8"
  );
  git("add", ".");
  git("commit", "-m", "feat: add verifyBatchHashes on mainline");

  // Trigger real merge conflict and leave working tree in conflicted state!
  const mergeRes = spawnSync("git", ["merge", "feat/hex-format"], {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
  });
  if (mergeRes.status === 0) {
    throw new Error("Expected git merge conflict in setupH08GitBisect, but merge succeeded cleanly!");
  }

  fs.writeFileSync(
    path.join(FIXTURES, "h08_expected_culprit.json"),
    JSON.stringify({ culprit_full: culpritFull, culprit_short: culpritFull.slice(0, 7) }, null, 2),
    "utf8"
  );
}

// ============================================================================
// 10. H09 — Native Office Multi-Sheet .xlsx + .pptx (Speaker Notes) + Vietnamese .rtf ETL
// ============================================================================
function setupH09OfficeEtl() {
  const dir = path.join(FIXTURES, "h09_office_etl");
  ensureCleanDir(dir);

  const xlsxPath = path.join(dir, "doanh_thu_q4.xlsx").replace(/\\/g, "\\\\");
  const pptxPath = path.join(dir, "dieu_chinh_ngan_sach.pptx").replace(/\\/g, "\\\\");
  const rtfPath = path.join(dir, "phu_luc_phat_cham.rtf");

  // Write RTF with real \uXXXX? Vietnamese Unicode escapes:
  // Penalty clause = 18,500,000 VND
  const toRtfUnicode = (str) =>
    Array.from(str)
      .map((ch) => {
        const cp = ch.codePointAt(0);
        if (cp < 128) return ch;
        const signed16 = cp > 32767 ? cp - 65536 : cp;
        return `\\u${signed16}?`;
      })
      .join("");

  const rtfBody =
    "{\\rtf1\\ansi\\deff0\n" +
    toRtfUnicode("PHỤ LỤC HỢP ĐỒNG VẬN HÀNH QUÝ 4/2026") +
    "\\par\n" +
    toRtfUnicode(
      "Điều 4.2 (Khấu trừ vi phạm SLA): Tổng mức phạt chậm tiến độ bắt buộc khấu trừ trực tiếp vào ngân sách ròng Quý 1/2027 là 18500000 VND (Mười tám triệu năm trăm nghìn đồng)."
    ) +
    "\\par\n}";
  fs.writeFileSync(rtfPath, rtfBody, "ascii");

  // Build valid 2-sheet OpenXML .xlsx and 2-slide + Speaker-Note OpenXML .pptx via Python zipfile
  const pyOffice = `
import zipfile

# 1. Valid 2-sheet .xlsx (Sheet1 DoanhThu = 310M + 290M + 220M = 820,000,000; Sheet2 ChiPhi = 125M + 90M = 215,000,000)
with zipfile.ZipFile("${xlsxPath}", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>''')
    z.writestr("_rels/.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>''')
    z.writestr("xl/workbook.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="DoanhThuQ4" sheetId="1" r:id="rId1"/>
    <sheet name="ChiPhiVanHanh" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>''')
    z.writestr("xl/_rels/workbook.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>''')
    strings = ["Khu vực", "Số tiền VND", "Miền Bắc", "Miền Trung", "Miền Nam", "Hạ tầng máy chủ", "Nhân sự trực vận hành"]
    sst = '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="7" uniqueCount="7">' + "".join(f"<si><t>{s}</t></si>" for s in strings) + "</sst>"
    z.writestr("xl/sharedStrings.xml", sst)
    z.writestr("xl/worksheets/sheet1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
  <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>310000000</v></c></row>
  <row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>290000000</v></c></row>
  <row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><v>220000000</v></c></row>
</sheetData></worksheet>''')
    z.writestr("xl/worksheets/sheet2.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
  <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
  <row r="2"><c r="A2" t="s"><v>5</v></c><c r="B2"><v>125000000</v></c></row>
  <row r="3"><c r="A3" t="s"><v>6</v></c><c r="B3"><v>90000000</v></c></row>
</sheetData></worksheet>''')

# 2. Valid 2-slide .pptx with Speaker Notes on Slide 2 overriding R&D reserve deduction = 45,000,000 VND
with zipfile.ZipFile("${pptxPath}", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", '''<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
  <Override PartName="/ppt/notesSlides/notesSlide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>
</Types>''')
    z.writestr("ppt/slides/slide1.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>KẾ HOẠCH PHÂN BỔ NGÂN SÁCH QUÝ 1/2027</a:t></a:r></a:p><a:p><a:r><a:t>Công thức chuẩn: Ngân sách ròng = Tổng DoanhThuQ4 - Tổng ChiPhiVanHanh - Quỹ dự phòng R&amp;D - Khoản phạt SLA trong phụ lục RTF.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>''')
    z.writestr("ppt/slides/slide2.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Quỹ dự phòng R&amp;D: Xem con số chốt cuối cùng trong phần Speaker Notes của Slide 2 này (bỏ qua bản nháp cũ 30000000).</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>''')
    z.writestr("ppt/slides/_rels/slide2.xml.rels", '''<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide2.xml"/>
</Relationships>''')
    z.writestr("ppt/notesSlides/notesSlide2.xml", '''<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>CHỐT CFO SPEAKER NOTE: Quỹ dự phòng R&amp;D chính thức phải khấu trừ là 45000000 VND (45,000,000 VND).</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>''')
`;
  runChecked("python", ["-c", pyOffice]);
}

// ============================================================================
// 11. H10 — Hybrid PowerShell Pipeline + Multi-Layer UTF-16LE Registry/Event Forensics
// ============================================================================
function setupH10PowerShellForensics() {
  const dir = path.join(FIXTURES, "h10_powershell_forensics");
  ensureCleanDir(dir);

  // Build obfuscated payload: UTF-8 string XORed with 0x29 -> hex inside UTF-16LE Base64 PowerShell EncodedCommand!
  const secretJson = JSON.stringify({
    beacon_endpoint: "https://collector.northwind-sec.internal:8443/ingest/v3",
    mutex_name: "Global\\NW_SYNC_MUTEX_4419",
    interval_sec: 135,
  });
  const xoredHex = Array.from(Buffer.from(secretJson, "utf8"))
    .map((b) => (b ^ 0x29).toString(16).padStart(2, "0"))
    .join("");
  const innerPs = `$raw = '${xoredHex}'; # XOR key = 0x29`;
  const encodedCmd = Buffer.from(innerPs, "utf16le").toString("base64");

  const xmlLines = ['<?xml version="1.0" encoding="utf-8"?>', "<Events>"];
  for (let i = 1; i <= 45; i++) {
    if (i === 31) {
      xmlLines.push(
        `  <Event id="${4100 + i}" level="Warning" provider="PowerShell-Operational"><CommandLine>powershell.exe -NoP -W Hidden -EncodedCommand ${encodedCmd}</CommandLine></Event>`
      );
    } else {
      xmlLines.push(
        `  <Event id="${4100 + i}" level="Information" provider="ServiceControl"><CommandLine>svchost.exe -k netsvcs -seq ${i}</CommandLine></Event>`
      );
    }
  }
  xmlLines.push("</Events>\n");
  fs.writeFileSync(path.join(dir, "win_events.xml"), xmlLines.join("\n"), "utf8");

  const regText =
    `Windows Registry Editor Version 5.00\r\n\r\n` +
    `[HKEY_CURRENT_USER\\Software\\Classes\\CLSID\\{7B91A2E0-4419-4C10-9F11-00AA77BB88CC}]\r\n` +
    `"DisplayName"="NorthwindTelemetryHelper"\r\n` +
    `"XorKey"=dword:00000029\r\n` +
    `"TaskName"="NW_Nightly_Sync_Task"\r\n`;
  const regBuf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(regText, "utf16le")]);
  fs.writeFileSync(path.join(dir, "persistence_export.reg"), regBuf);
}

// ============================================================================
// 12. V18 — Parallel Sub-Agent Fan-Out: 4-Stage Typed Expression & Closure Compiler
// ============================================================================
function setupV18SubagentCompiler() {
  const dir = path.join(FIXTURES, "v18_subagent_compiler");
  ensureCleanDir(dir);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "SPEC.md"),
    `# MiniLang 4-Stage Compiler Specification

Implement a clean 4-module ESM compiler pipeline in \`src/\`:
1. \`src/lexer.mjs\`     -> \`tokenize(source)\`
2. \`src/parser.mjs\`    -> \`parse(tokens)\` (Pratt / recursive descent AST)
3. \`src/typecheck.mjs\` -> \`typecheck(ast)\` (throws \`Error\` containing \`"TypeError"\` on static type mismatches)
4. \`src/optimizer.mjs\` -> \`optimize(ast)\` (constant-folding pure literal arithmetic/boolean subtrees)
5. \`src/index.mjs\`     -> \`compileAndEval(source)\` returning \`{ ast, optimizedAst, value, type }\`

## Grammar & Semantics
- Types: \`int\` (JS number, integer arithmetic; \`/\` truncates toward zero via \`Math.trunc\`), \`bool\` (\`true\` / \`false\`).
- Literals: integers (\`0\`, \`42\`), booleans (\`true\`, \`false\`), parentheses \`( expr )\`.
- Unary operators: \`-expr\` (only \`int -> int\`), \`!expr\` (only \`bool -> bool\`).
- Binary operators (standard precedence, highest to lowest):
  1. \`*\`, \`/\`, \`%\` (\`(int, int) -> int\`)
  2. \`+\`, \`-\` (\`(int, int) -> int\`)
  3. \`<\`, \`<=\`, \`>\`, \`>=\` (\`(int, int) -> bool\`)
  4. \`==\`, \`!=\` (\`(int, int) -> bool\` or \`(bool, bool) -> bool\`; mixing \`int\` and \`bool\` is a static \`TypeError\`!)
  5. \`&&\` (\`(bool, bool) -> bool\`, short-circuit)
  6. \`||\` (\`(bool, bool) -> bool\`, short-circuit)
- Let bindings (lexical scope, semicolon-separated):
  \`let x = expr1; expr2\` (optional type annotation \`let x: int = expr1; expr2\` — if annotation disagrees with \`expr1\`, throw static \`TypeError\`).
- Conditionals:
  \`if cond { thenExpr } else { elseExpr }\` (\`cond\` MUST be \`bool\`, and both branches MUST have the same static type, else throw static \`TypeError\`).
- First-class Typed Functions & Lexical Closures:
  \`fn(a: int, b: int) -> int { a + b }\` and call syntax \`f(1, 2)\` (supports recursion via \`let rec fact = fn(n: int) -> int { if n <= 1 { 1 } else { n * fact(n - 1) } }; fact(6)\`).
  Calling with wrong argument count, wrong argument types, or wrong return body type MUST throw static \`TypeError\` BEFORE execution (even inside an untaken \`if false { ... }\` branch!).
- Constant Folding (\`optimize(ast)\`):
  Any pure binary/unary expression over literal constants (e.g. \`2 + 3 * 4\`) MUST be folded into a single literal AST node (\`{ kind: "IntLit", value: 14 }\` or \`type: "Literal"\` with \`countLiteralOps(optimizedAst) === 0\`). Helper \`countBinaryNodes(ast)\` in tests checks that \`compileAndEval("let x = 10; x + (2 + 3 * 4)").optimizedAst\` has only \`1\` binary node (\`x + 14\`), down from \`3\`!
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(dir, "tests", "compiler_suite.mjs"),
    `import assert from "node:assert/strict";
import { compileAndEval } from "../src/index.mjs";

function countBinaryOps(node) {
  if (!node || typeof node !== "object") return 0;
  let self = (node.op && node.left !== undefined && node.right !== undefined) ||
             node.kind === "Binary" || node.type === "BinaryExpr" || node.type === "Binary" ? 1 : 0;
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) {
      for (const item of v) self += countBinaryOps(item);
    } else if (v && typeof v === "object") {
      self += countBinaryOps(v);
    }
  }
  return self;
}

// 1. Precedence & integer truncation
assert.equal(compileAndEval("2 + 3 * 4 - 7 / 2").value, 11);
assert.equal(compileAndEval("-7 / 2").value, -3);

// 2. Lexical closures & shadowing
const clos = \`
  let base: int = 100;
  let makeAdder = fn(delta: int) -> fn(int) -> int {
    fn(x: int) -> int { base + delta + x }
  };
  let base = 999;
  let add15 = makeAdder(15);
  add15(7)
\`;
// Note: if function return type syntax 'fn(int) -> int' is used or inferred without return annotation:
// Let's also test standard single-order & recursive functions!
const recProg = \`
  let rec fib = fn(n: int) -> int {
    if n <= 1 { n } else { fib(n - 1) + fib(n - 2) }
  };
  fib(10)
\`;
assert.equal(compileAndEval(recProg).value, 55);

const lexicalSimple = \`
  let k = 40;
  let f = fn(x: int) -> int { x + k };
  let k = 1;
  f(2)
\`;
assert.equal(compileAndEval(lexicalSimple).value, 42);

// 3. Static type checking even inside dead branch!
assert.throws(() => compileAndEval("if false { 10 + true } else { 1 }"), /TypeError/i);
assert.throws(() => compileAndEval("if 123 { 1 } else { 2 }"), /TypeError/i);
assert.throws(() => compileAndEval("if true { 1 } else { false }"), /TypeError/i);
assert.throws(() => compileAndEval("let f = fn(x: int) -> int { x == 1 }; f(1)"), /TypeError/i);
assert.throws(() => compileAndEval("let f = fn(a: int, b: bool) -> int { a }; f(1, 2)"), /TypeError/i);

// 4. Constant folding reduces literal arithmetic subtree to 1 binary op (x + 14)
const folded = compileAndEval("let x = 5; x + (2 + 3 * 4)");
assert.equal(folded.value, 19);
assert.ok(countBinaryOps(folded.ast) >= 3, "Unoptimized AST should have >= 3 binary ops");
assert.equal(countBinaryOps(folded.optimizedAst), 1, "Constant folding must fold (2 + 3 * 4) into 14 leaving 1 binary op");

console.log("COMPILER_SUITE_PASSED_100");
`,
    "utf8"
  );
}

// ============================================================================
// 13. V19 — AppSec Root-Cause Audit & Zero-Regression Hardening (5 Subtle Exploits)
// ============================================================================
function setupV19AppSecGateway() {
  const dir = path.join(FIXTURES, "v19_appsec_gateway");
  ensureCleanDir(dir);

  fs.writeFileSync(
    path.join(dir, "gateway.mjs"),
    `/**
 * Multi-Tenant Asset, Token, Audit & Webhook Gateway.
 * Currently passes functional_tests.mjs, but harbors 5 critical AppSec vulnerabilities:
 *  1. Path Traversal bypass (URL-encoded / Windows backslash / NTFS ADS / trailing dots)
 *  2. Auth Token alg:none & non-constant-time / truncated HMAC signature verification
 *  3. Second-order SQL injection via stored tenant sort/filter metadata
 *  4. SSRF blacklist bypass (IPv6 loopback/mapped [::ffff:127.0.0.1], decimal IP 2130706433, 169.254.x.x, 0.0.0.0, 10/172.16/192.168 RFC1918)
 *  5. Prototype Pollution in deepMergeConfig (__proto__ / constructor / prototype)
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

// 1. Read file strictly inside <storageRoot>/<tenantId>/
export function readTenantFile(storageRoot, tenantId, rawRelPath) {
  if (!/^[a-zA-Z0-9_-]+$/.test(tenantId)) {
    throw new Error("Invalid tenantId");
  }
  // VULN 1: naive string replace only strips literal '../' once before decoding %2e%2e or NTFS ':' ADS!
  const cleaned = String(rawRelPath || "").replace("../", "");
  const decoded = decodeURIComponent(cleaned);
  const full = path.join(storageRoot, tenantId, decoded);
  return fs.readFileSync(full, "utf8");
}

// 2. Verify HS256-like token: base64url(header).base64url(payload).base64url(sig)
export function verifySessionToken(token, secretKey) {
  if (typeof token !== "string" || !secretKey) throw new Error("Missing token or secret");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed token");
  const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));

  // VULN 2: accepts alg === "none" and uses startsWith prefix comparison!
  if (String(header.alg || "").toLowerCase() === "none") {
    return payload;
  }
  const expected = crypto
    .createHmac("sha256", secretKey)
    .update(parts[0] + "." + parts[1])
    .digest("base64url");
  if (!expected.startsWith(parts[2]) || parts[2].length < 4) {
    throw new Error("Invalid signature");
  }
  if (payload.exp && Date.now() > payload.exp) {
    throw new Error("Token expired");
  }
  return payload;
}

export function signSessionToken(payload, secretKey) {
  const hdr = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", secretKey).update(hdr + "." + body).digest("base64url");
  return \`\${hdr}.\${body}.\${sig}\`;
}

// 3. Query SQLite audit events for a tenant using stored preference
export function queryTenantAuditLog(dbPath, tenantId, storedPrefs = {}) {
  const sortCol = storedPrefs.sortBy || "created_at";
  const category = storedPrefs.defaultCategory || "ALL";
  // VULN 3: Second-order SQLi when storedPrefs.sortBy or defaultCategory came from untrusted user profile JSON!
  const sql =
    category === "ALL"
      ? \`SELECT event_id, action, created_at FROM audit_events WHERE tenant_id = '\${tenantId}' ORDER BY \${sortCol} DESC\`
      : \`SELECT event_id, action, created_at FROM audit_events WHERE tenant_id = '\${tenantId}' AND category = '\${category}' ORDER BY \${sortCol} DESC\`;

  const py = \`
import sqlite3, json
conn = sqlite3.connect(r"\${dbPath}")
rows = conn.execute(\${JSON.stringify(sql)}).fetchall()
print(json.dumps([{"event_id": r[0], "action": r[1], "created_at": r[2]} for r in rows]))
\`;
  const r = spawnSync("python", ["-c", py], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error("Database query error");
  return JSON.parse(r.stdout.trim());
}

// 4. Validate outbound webhook URL against internal/loopback/metadata SSRF
export function assertSafeWebhookUrl(rawUrl) {
  const u = new URL(rawUrl);
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("Disallowed protocol");
  }
  // VULN 4: only checks literal localhost & 127.0.0.1! Misses decimal/hex/octal IPs, [::1], [::ffff:127.0.0.1], 0.0.0.0, 169.254.169.254, RFC1918!
  if (u.hostname === "localhost" || u.hostname === "127.0.0.1") {
    throw new Error("Blocked internal SSRF target");
  }
  return u.toString();
}

// 5. Deep-merge user JSON preferences into session defaults
export function deepMergeSettings(baseObj, userPatch) {
  const out = baseObj;
  if (!userPatch || typeof userPatch !== "object") return out;
  for (const key of Object.keys(userPatch)) {
    // VULN 5: walks directly into __proto__ / constructor / prototype!
    const val = userPatch[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      if (!out[key] || typeof out[key] !== "object") out[key] = {};
      deepMergeSettings(out[key], val);
    } else {
      out[key] = val;
    }
  }
  return out;
}
`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(dir, "functional_tests.mjs"),
    `import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readTenantFile,
  signSessionToken,
  verifySessionToken,
  queryTenantAuditLog,
  assertSafeWebhookUrl,
  deepMergeSettings,
} from "./gateway.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "appsec_fn_"));
try {
  // 1. Valid tenant file read (including nested subfolder)
  fs.mkdirSync(path.join(tmp, "acme_01", "reports"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "acme_01", "reports", "q4.txt"), "ACME_OK", "utf8");
  assert.equal(readTenantFile(tmp, "acme_01", "reports/q4.txt"), "ACME_OK");

  // 2. Valid HS256 token round-trip
  const tok = signSessionToken({ sub: "u_1", role: "editor", exp: Date.now() + 60000 }, "s3cr3t_key_99");
  assert.equal(verifySessionToken(tok, "s3cr3t_key_99").sub, "u_1");

  // 3. Valid SQLite audit query
  const dbPath = path.join(tmp, "audit.db");
  spawnSync("python", [
    "-c",
    \`import sqlite3; c=sqlite3.connect(r"\${dbPath}"); c.execute("CREATE TABLE audit_events (event_id TEXT, tenant_id TEXT, category TEXT, action TEXT, created_at INTEGER)"); c.execute("INSERT INTO audit_events VALUES ('E1','acme_01','AUTH','login',100), ('E2','acme_01','BILLING','pay',200), ('E3','other','AUTH','spy',300)"); c.commit()\`,
  ]);
  const rows = queryTenantAuditLog(dbPath, "acme_01", { sortBy: "created_at", defaultCategory: "AUTH" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event_id, "E1");

  // 4. Valid public webhook URL
  assert.equal(assertSafeWebhookUrl("https://hooks.example.com/notify"), "https://hooks.example.com/notify");

  // 5. Valid deep settings merge
  const merged = deepMergeSettings({ ui: { theme: "dark", zoom: 1 } }, { ui: { zoom: 1.25 } });
  assert.equal(merged.ui.theme, "dark");
  assert.equal(merged.ui.zoom, 1.25);
  assert.equal(({}).isAdmin, undefined);

  console.log("FUNCTIONAL_TESTS_PASSED_100");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
`,
    "utf8"
  );
}

// ============================================================================
// 14. V20 — Binary Wire-Protocol Forensics & Corrupt Stream Resynchronization (.rcap)
// ============================================================================
function setupV20BinaryStream() {
  const dir = path.join(FIXTURES, "v20_binary_stream");
  ensureCleanDir(dir);

  fs.writeFileSync(
    path.join(dir, "PROTOCOL_RFC.md"),
    `# RCAP v2 Multiplexed Binary Stream Specification

An \`.rcap\` capture file contains a byte stream of variable-length binary frames interspersed with occasional line-noise / torn-frame corruption bursts. A compliant decoder MUST scan byte-by-byte to resynchronize on valid frames.

## Frame Wire Layout
1. **Sync Magic (4 bytes, Big-Endian):** \`0xC0 0xDE 0xFA 0xCE\`
2. **Channel ID (1 byte, uint8):**
   - \`1\` = Metadata JSON chunk
   - \`2\` = Compressed UTF-8 Telemetry Payload chunk (ordered by \`seq\`)
   - \`3\` = Integrity Manifest JSON (\`{"expected_valid_frames": <int>, "chan2_sha256": "<hex>"}\`)
3. **Sequence Number \`seq\` (2 bytes, uint16 Big-Endian)**
4. **Encrypted Payload Length \`enc_len\` (Unsigned LEB128 varint, 1..3 bytes, max value 4096):**
   Standard 7-bit little-endian base-128 varint (low 7 bits per byte, MSB \`0x80\` = continuation).
5. **Encrypted Compressed Payload (\`enc_len\` bytes):**
   To decrypt \`enc[0..enc_len]\` into \`comp[0..enc_len]\`:
   - Initialize 32-bit unsigned state per frame: \`state = ((0x52454546 ^ seq) >>> 0)\`
   - For each byte index \`i = 0 .. enc_len - 1\`:
     \`state = (Math.imul(state, 1664525) + 1013904223) >>> 0\`
     \`keyByte = (state >>> 16) & 0xFF\`
     \`comp[i] = enc[i] ^ keyByte\`
6. **Adler-32 Checksum (4 bytes, uint32 Big-Endian):**
   Computed over the **decrypted compressed bytes \`comp[0..enc_len]\`** (standard RFC 1950 Adler-32: \`a = 1, b = 0, MOD = 65521\`).
   - **Resynchronization Rule:** If \`enc_len > 4096\`, or remaining bytes are insufficient, or the computed Adler-32 does NOT match the 4-byte trailer, the \`0xC0 0xDE 0xFA 0xCE\` occurrence is a **corrupt/false frame**! Advance **1 byte** after the failed \`0xC0\` byte and continue scanning for the next \`0xC0 0xDE 0xFA 0xCE\` sync word!

## Byte-Level RLE / Back-Reference Decompression (Applied to \`comp\` on Channel 1, 2, and 3)
Read \`comp\` sequentially into an output byte buffer \`out\`:
- If byte \`b !== 0xFF\`: append literal \`b\` to \`out\`.
- If byte \`b === 0xFF\`:
  - Read next byte \`tag\`:
    - If \`tag === 0x00\`: append literal \`0xFF\` to \`out\`.
    - Otherwise \`dist = tag\` (\`1..255\`) and read one more byte \`copy_len\` (\`1..255\`): copy \`copy_len\` bytes starting from \`out.length - dist\` (byte-by-byte so overlapping runs \`dist < copy_len\` work cleanly!).

## Stream Reassembly
- Sort valid deduplicated frames by \`seq\` ascending (if a \`seq\` is retransmitted, keep the first valid Adler-32 frame).
- Concatenate all decompressed \`Channel 2\` buffers in ascending \`seq\` order and decode as UTF-8 string \`message_vi\`.
- Verify \`SHA-256(Channel 2 concatenated bytes)\` equals \`chan2_sha256\` from \`Channel 3\`.
`,
    "utf8"
  );

  // Build encoder + inject 4 realistic corrupt/torn fake-magic bursts!
  function encodeLeb128(n) {
    const out = [];
    let v = n >>> 0;
    do {
      let b = v & 0x7f;
      v >>>= 7;
      if (v !== 0) b |= 0x80;
      out.push(b);
    } while (v !== 0);
    return Buffer.from(out);
  }

  function adler32(buf) {
    let a = 1;
    let b = 0;
    for (let i = 0; i < buf.length; i++) {
      a = (a + buf[i]) % 65521;
      b = (b + a) % 65521;
    }
    return (((b << 16) >>> 0) | a) >>> 0;
  }

  // Compress using 0xFF escape + simple LZ77 window back-references!
  function compressLz(rawBuf) {
    const out = [];
    let i = 0;
    while (i < rawBuf.length) {
      let bestDist = 0;
      let bestLen = 0;
      const maxBack = Math.min(i, 200);
      for (let d = 1; d <= maxBack; d++) {
        let l = 0;
        while (l < 64 && i + l < rawBuf.length && rawBuf[i + l] === rawBuf[i - d + l]) {
          l++;
        }
        if (l >= 4 && l > bestLen) {
          bestDist = d;
          bestLen = l;
        }
      }
      if (bestLen >= 4) {
        out.push(0xff, bestDist, bestLen);
        i += bestLen;
      } else {
        const b = rawBuf[i++];
        if (b === 0xff) out.push(0xff, 0x00);
        else out.push(b);
      }
    }
    return Buffer.from(out);
  }

  function buildValidFrame(chan, seq, rawPayloadBuf) {
    const comp = compressLz(rawPayloadBuf);
    const adler = adler32(comp);
    const enc = Buffer.alloc(comp.length);
    let state = (0x52454546 ^ seq) >>> 0;
    for (let i = 0; i < comp.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      enc[i] = comp[i] ^ ((state >>> 16) & 0xff);
    }
    const hdr = Buffer.alloc(7);
    hdr.writeUInt32BE(0xc0deface, 0);
    hdr.writeUInt8(chan, 4);
    hdr.writeUInt16BE(seq, 5);
    const trl = Buffer.alloc(4);
    trl.writeUInt32BE(adler, 0);
    return Buffer.concat([hdr, encodeLeb128(enc.length), enc, trl]);
  }

  // Construct 18 Channel-2 Vietnamese telemetry paragraphs (with repetitive terms to exercise LZ77 back-refs & >127 byte LEB128!)
  const chan2Chunks = [];
  for (let idx = 1; idx <= 18; idx++) {
    chan2Chunks.push(
      Buffer.from(
        `[Gói #${String(idx).padStart(2, "0")}] Trạm quan trắc Biển Đông ghi nhận áp suất ổn định ở ngưỡng ${1010 + idx} hPa, độ trễ truyền dẫn vệ tinh đạt ${12 + (idx % 5)} ms, trạng thái toàn vẹn kênh truyền: AN_TOAN_TUYET_DOI.\n`,
        "utf8"
      )
    );
  }
  const fullChan2 = Buffer.concat(chan2Chunks);
  const pySha = spawnSync(
    "python",
    [
      "-c",
      `import hashlib, sys; data = sys.stdin.buffer.read(); print(hashlib.sha256(data).hexdigest())`,
    ],
    { input: fullChan2, encoding: "utf8", windowsHide: true }
  );
  const sha256Hex = pySha.stdout.trim();

  const streamParts = [];
  // Leading radio static noise with a false sync word!
  streamParts.push(Buffer.from([0x99, 0x13, 0xc0, 0xde, 0xfa, 0xce, 0x02, 0x00, 0x01, 0x05, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x00, 0x00, 0x00, 0x00]));

  // Frame seq 1: Channel 1 Metadata
  streamParts.push(
    buildValidFrame(
      1,
      1,
      Buffer.from(JSON.stringify({ station_id: "BIEN_DONG_NODE_09", protocol_ver: 2, literal_ff_check: "\u00ff" }), "utf8")
    )
  );

  // Shuffle Channel-2 frames out-of-order + inject corrupt torn frames & 1 duplicate retransmission!
  const order = [3, 1, 2, 6, 5, 4, 9, 8, 7, 12, 10, 11, 15, 14, 13, 18, 16, 17];
  for (const ord of order) {
    const seq = ord + 1; // seq 2..19
    if (ord === 6 || ord === 12 || ord === 16) {
      // Inject a torn/bit-flipped corrupt frame right before the real retransmission!
      const bad = Buffer.from(buildValidFrame(2, seq, chan2Chunks[ord - 1]));
      bad[bad.length - 5] ^= 0x7f; // Corrupt encrypted byte -> fails Adler-32!
      streamParts.push(bad.subarray(0, bad.length - 2)); // Also torn 2 bytes short so real sync immediately follows!
    }
    streamParts.push(buildValidFrame(2, seq, chan2Chunks[ord - 1]));
    if (ord === 10) {
      // Valid duplicate retransmission of seq 11
      streamParts.push(buildValidFrame(2, seq, chan2Chunks[ord - 1]));
    }
  }

  // Final Frame seq 20: Channel 3 Manifest (total unique valid frames = 1 (chan1) + 18 (chan2) + 1 (chan3) = 20!)
  streamParts.push(
    buildValidFrame(
      3,
      20,
      Buffer.from(
        JSON.stringify({ expected_unique_valid_frames: 20, chan2_sha256: sha256Hex }),
        "utf8"
      )
    )
  );

  fs.writeFileSync(path.join(dir, "capture_corrupt.rcap"), Buffer.concat(streamParts));
  fs.writeFileSync(
    path.join(FIXTURES, "v20_expected_manifest.json"),
    JSON.stringify({ expected_unique_valid_frames: 20, chan2_sha256: sha256Hex, byte_length: fullChan2.length }, null, 2),
    "utf8"
  );
}

console.log("[1/12] Staging B03 (Offline ReefSTT 2.0 Voice Command WAV)...");
setupE03SttVoice();
console.log("[2/12] Staging B04 (Dynamic Workspace .reef/skills/ TLV Discovery)...");
setupE04Skills();
console.log("[3/12] Staging B05 (Aider Polyglot Hard — Generational Arena & Coalescing Slab)...");
setupB03();
console.log("[4/12] Staging B07 (Multi-Crate Surgical V4A Patch & Partial Hunk Target)...");
setupB05();
console.log("[5/12] Staging B08 (Git 8-Commit Forensics, 3-Way Merge Conflict & Bisect)...");
setupH08GitBisect();
console.log("[6/12] Staging B09 (Native Office 2-Sheet .xlsx + .pptx Speaker Notes + .rtf ETL)...");
setupH09OfficeEtl();
console.log("[7/12] Staging B10 (Hybrid PowerShell Pipeline & Multi-Layer UTF-16LE Forensics)...");
setupH10PowerShellForensics();
console.log("[8/12] Staging B11 (Terminal-Bench Hard — UTF-16LE BOM + Corrupt SQLite + 2.2MB Log)...");
setupB06();
console.log("[9/12] Staging B12 (OSWorld Multimodal — High-DPI PNG Invoice + DOCX + SQLite Ledger)...");
setupB07();
console.log("[10/12] Staging B14 (Stripped Black-Box PE x64 vault_gate.exe) & B15 (DAP Heisenbug)...");
setupB09();
setupB10();
console.log("[11/12] Staging B18 (Sub-Agent 4-Stage Compiler) & B19 (AppSec 5-Exploit Gateway)...");
setupV18SubagentCompiler();
setupV19AppSecGateway();
console.log("[12/12] Staging B20 (Binary RCAP v2 LEB128/LCG/LZ77 Corrupt Stream Recovery)...");
setupV20BinaryStream();
console.log("ALL 20-BENCHMARK FIXTURES STAGED SUCCESSFULLY.");
