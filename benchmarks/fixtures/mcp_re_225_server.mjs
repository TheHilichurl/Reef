#!/usr/bin/env node
/**
 * Reef Benchmark Suite — Standalone 225-Tool Native PE64 Binary Analyzer MCP Server
 *
 * Simulates a massive external Reverse-Engineering MCP server (like Ghidra/IDA/Rizin/REA with 225 tools)
 * with ZERO external software dependencies:
 *  - 8 real, functional PE32+ (x86-64 Windows .exe/.dll) static analysis tools:
 *      1. pe_overview               — DOS/PE header, machine, sections, entry point RVA, image base
 *      2. pe_list_sections          — Section table (name, VA/RVA, virtualSize, rawOffset, rawSize, entropy)
 *      3. pe_scan_strings           — Printable ASCII & UTF-16LE strings with exact file offset & RVA
 *      4. pe_find_anchor_bytes      — Locate ASCII or hex byte sequence and dump surrounding bytes/RVAs
 *      5. pe_read_rva_bytes         — Read exact hex + ASCII bytes at any RVA (auto-maps section raw offset)
 *      6. pe_read_file_offset       — Read exact hex + ASCII bytes at raw file offset
 *      7. pe_search_immediate_u32   — Search binary code/data for 32-bit little-endian constants (e.g. magic/CRC)
 *      8. pe_disassemble_x64_window — Lightweight x86-64 instruction/immediate scanner + call/lea target hints
 *  - 217 realistic enterprise/RE decoy tools (android, firmware, uefi, objc, swift, wasm, kernel, etc.)
 *    to stress-test BM25 tool discovery, Top-8 Inline Typed Signatures, Zero-Turn Dispatch,
 *    Auto-Schema-On-Error, and Lossless Disk Spill (> 9 KB).
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawnSync } from "node:child_process";

function calcEntropy(buf) {
  if (!buf || buf.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < buf.length; i++) counts[buf[i]]++;
  let ent = 0;
  const len = buf.length;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / len;
    ent -= p * Math.log2(p);
  }
  return Number(ent.toFixed(4));
}

function parsePe64(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Binary file not found: ${abs}`);
  }
  const buf = fs.readFileSync(abs);
  if (buf.length < 0x100 || buf.readUInt16LE(0) !== 0x5a4d) {
    throw new Error("Invalid DOS MZ header");
  }
  const peOff = buf.readUInt32LE(0x3c);
  if (peOff + 24 >= buf.length || buf.readUInt32LE(peOff) !== 0x00004550) {
    throw new Error("Invalid PE00 signature");
  }
  const machine = buf.readUInt16LE(peOff + 4);
  const numSections = buf.readUInt16LE(peOff + 6);
  const optHeaderSize = buf.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  const magic = buf.readUInt16LE(optOff);
  const is64 = magic === 0x20b;
  const entryRva = buf.readUInt32LE(optOff + 16);
  const imageBase = is64
    ? "0x" + buf.readBigUInt64LE(optOff + 24).toString(16)
    : "0x" + buf.readUInt32LE(optOff + 28).toString(16);

  const secTableOff = optOff + optHeaderSize;
  const sections = [];
  for (let i = 0; i < numSections; i++) {
    const off = secTableOff + i * 40;
    if (off + 40 > buf.length) break;
    const rawName = buf.subarray(off, off + 8);
    const nulIdx = rawName.indexOf(0);
    const name = (nulIdx >= 0 ? rawName.subarray(0, nulIdx) : rawName).toString("utf8");
    const virtualSize = buf.readUInt32LE(off + 8);
    const virtualAddress = buf.readUInt32LE(off + 12);
    const sizeOfRawData = buf.readUInt32LE(off + 16);
    const pointerToRawData = buf.readUInt32LE(off + 20);
    const characteristics = buf.readUInt32LE(off + 36);
    const slice = buf.subarray(
      pointerToRawData,
      Math.min(buf.length, pointerToRawData + sizeOfRawData)
    );
    sections.push({
      name,
      virtual_address_rva: "0x" + virtualAddress.toString(16),
      rva_num: virtualAddress,
      virtual_size: virtualSize,
      raw_offset: "0x" + pointerToRawData.toString(16),
      raw_offset_num: pointerToRawData,
      raw_size: sizeOfRawData,
      characteristics: "0x" + characteristics.toString(16),
      entropy: calcEntropy(slice),
    });
  }

  function rvaToOffset(rva) {
    for (const s of sections) {
      const span = Math.max(s.virtual_size, s.raw_size);
      if (rva >= s.rva_num && rva < s.rva_num + span) {
        const delta = rva - s.rva_num;
        if (delta < s.raw_size) return { offset: s.raw_offset_num + delta, section: s.name };
      }
    }
    return null;
  }

  function offsetToRva(offset) {
    for (const s of sections) {
      if (offset >= s.raw_offset_num && offset < s.raw_offset_num + s.raw_size) {
        return { rva: s.rva_num + (offset - s.raw_offset_num), section: s.name };
      }
    }
    return null;
  }

  return { abs, buf, machine, is64, entryRva, imageBase, sections, rvaToOffset, offsetToRva };
}

function formatHexDump(buf, startOffset, baseRva) {
  const lines = [];
  for (let i = 0; i < buf.length; i += 16) {
    const chunk = buf.subarray(i, Math.min(buf.length, i + 16));
    const hex = Array.from(chunk)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(" ")
      .padEnd(47, " ");
    const ascii = Array.from(chunk)
      .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "."))
      .join("");
    const addrLbl =
      baseRva != null
        ? `RVA 0x${(baseRva + i).toString(16).padStart(6, "0")} (off 0x${(startOffset + i).toString(16)})`
        : `off 0x${(startOffset + i).toString(16).padStart(6, "0")}`;
    lines.push(`${addrLbl}:  ${hex}  |${ascii}|`);
  }
  return lines.join("\n");
}

function parseHexInt(val, fieldName) {
  if (typeof val === "number" && Number.isFinite(val)) return val >>> 0;
  const s = String(val ?? "").trim();
  if (!s) throw new Error(`Missing required integer/hex argument '${fieldName}'`);
  const n = s.startsWith("0x") || s.startsWith("0X") ? parseInt(s.slice(2), 16) : parseInt(s, 10);
  if (Number.isNaN(n) || n < 0) throw new Error(`Invalid hex/integer for '${fieldName}': ${val}`);
  return n >>> 0;
}

const REAL_TOOLS = [
  {
    name: "pe_overview",
    description: "Inspect Windows PE32/PE32+ binary header, architecture, image base, entry point RVA, and section summary.",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target .exe or .dll file" },
      },
      required: ["binary_path"],
    },
  },
  {
    name: "pe_list_sections",
    description: "List all PE sections (.text, .rdata, .data, .pdata) with RVA, raw file offset, size, and byte entropy.",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
      },
      required: ["binary_path"],
    },
  },
  {
    name: "pe_scan_strings",
    description: "Extract printable ASCII strings from a PE binary with exact section name, RVA, and file offset (supports optional regex/substring filter).",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        filter: { type: "string", description: "Optional case-insensitive substring or regex filter" },
        min_length: { type: "integer", description: "Minimum string length (default 5)" },
        limit: { type: "integer", description: "Maximum matches to return (default 80)" },
      },
      required: ["binary_path"],
    },
  },
  {
    name: "pe_find_anchor_bytes",
    description: "Locate an ASCII anchor or hex byte pattern in the PE binary and dump surrounding .rdata/.text bytes (ideal for recovering adjacent S-Boxes, keys, or dispatch tables).",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        pattern: { type: "string", description: "ASCII string or space-separated hex bytes (e.g. 'VAULT_GATE' or '48 89 5c 24')" },
        mode: { type: "string", enum: ["ascii", "hex"], description: "Pattern encoding: 'ascii' (default) or 'hex'" },
        before_bytes: { type: "integer", description: "Bytes before match to dump (default 32)" },
        after_bytes: { type: "integer", description: "Bytes after match to dump (default 128)" },
      },
      required: ["binary_path", "pattern"],
    },
  },
  {
    name: "pe_read_rva_bytes",
    description: "Read raw bytes and formatted hex dump from a PE virtual RVA (e.g. '0x14000' or 81920).",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        rva: { type: "string", description: "Relative Virtual Address in hex (e.g. '0x21000') or decimal" },
        size: { type: "integer", description: "Number of bytes to read (default 128, max 4096)" },
      },
      required: ["binary_path", "rva"],
    },
  },
  {
    name: "pe_read_file_offset",
    description: "Read raw bytes and formatted hex dump at an exact file byte offset.",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        offset: { type: "string", description: "File byte offset in hex (e.g. '0x1a40') or decimal" },
        size: { type: "integer", description: "Number of bytes to read (default 128, max 4096)" },
      },
      required: ["binary_path", "offset"],
    },
  },
  {
    name: "pe_search_immediate_u32",
    description: "Search .text and .rdata for a 32-bit little-endian immediate value or magic constant and report all RVAs and RIP-relative xrefs.",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        value_hex: { type: "string", description: "32-bit value in hex, e.g. '0x9e3779b9'" },
      },
      required: ["binary_path", "value_hex"],
    },
  },
  {
    name: "pe_find_rip_xrefs_to_rva",
    description: "Scan x86-64 .text section for RIP-relative LEA / MOV / CMP instructions referencing a target .rdata RVA (locates functions using a string or S-Box table).",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        target_rva: { type: "string", description: "Target RVA in hex (e.g. '0x19240')" },
        tolerance_bytes: { type: "integer", description: "Match references within [target_rva, target_rva + tolerance] (default 32)" },
      },
      required: ["binary_path", "target_rva"],
    },
  },
  {
    name: "pe_disassemble_x64",
    description: "Disassemble x86-64 Intel assembly instructions from a PE binary starting at an RVA (automatically adds PE ImageBase for objdump -d -M intel).",
    inputSchema: {
      type: "object",
      properties: {
        binary_path: { type: "string", description: "Path to the target PE binary" },
        start_rva: { type: "string", description: "Start RVA in hex (e.g. '0x1040')" },
        byte_length: { type: "integer", description: "Number of code bytes to disassemble (default 320, max 4096)" },
      },
      required: ["binary_path", "start_rva"],
    },
  },
];

// Build 217 realistic enterprise RE decoy tools across diverse domains -> total 225 tools!
const DECOY_DOMAINS = [
  ["android_dex", "Inspect Android DEX class metadata"],
  ["android_jni", "Trace JNI RegisterNatives bridge"],
  ["ios_macho", "Inspect Mach-O load commands andLC_SYMTAB"],
  ["objc_meta", "Extract Objective-C class selector table"],
  ["swift_demangle", "Demangle Swift type metadata descriptor"],
  ["uefi_fv", "Enumerate UEFI firmware volume GUIDs"],
  ["elf_dwarf", "Read ELF DWARF compilation unit dies"],
  ["wasm_export", "Inspect WebAssembly linear memory exports"],
  ["il2cpp_meta", "Parse Unity IL2CPP global-metadata.dat"],
  ["flutter_aot", "Identify Dart AOT snapshot object pool"],
  ["pcap_flow", "Reassemble TCP packet capture stream"],
  ["evm_abi", "Recover Solidity 4-byte function selectors"],
  ["beam_chunk", "Inspect Erlang BEAM atom and export chunks"],
  ["pyc_code", "Disassemble marshaled Python bytecode object"],
  ["sqlite_btree", "Inspect raw SQLite B-Tree page header"],
  ["ntfs_usn", "Parse NTFS change journal record"],
  ["v8_cache", "Inspect V8 bytecode cache header"],
];

const ALL_TOOLS = [...REAL_TOOLS];
let decoyIdx = 0;
while (ALL_TOOLS.length < 225) {
  const [prefix, descBase] = DECOY_DOMAINS[decoyIdx % DECOY_DOMAINS.length];
  const subNum = Math.floor(decoyIdx / DECOY_DOMAINS.length) + 1;
  ALL_TOOLS.push({
    name: `${prefix}_probe_v${subNum}_${decoyIdx}`,
    description: `${descBase} (specialized sub-analyzer #${decoyIdx})`,
    inputSchema: {
      type: "object",
      properties: {
        artifact_path: { type: "string", description: "Path to target domain artifact" },
        detail_level: { type: "string", enum: ["summary", "full"] },
      },
      required: ["artifact_path"],
    },
  });
  decoyIdx++;
}

function handleToolCall(name, args = {}) {
  if (name === "pe_overview") {
    if (!args.binary_path) throw new Error("Missing required parameter 'binary_path'");
    const pe = parsePe64(args.binary_path);
    return JSON.stringify(
      {
        file: pe.abs,
        size_bytes: pe.buf.length,
        architecture: pe.is64 ? "PE32+ (x86-64)" : "PE32 (x86)",
        machine_hex: "0x" + pe.machine.toString(16),
        image_base: pe.imageBase,
        entry_point_rva: "0x" + pe.entryRva.toString(16),
        section_count: pe.sections.length,
        sections: pe.sections.map((s) => ({
          name: s.name,
          rva: s.virtual_address_rva,
          raw_offset: s.raw_offset,
          raw_size: s.raw_size,
          entropy: s.entropy,
        })),
      },
      null,
      2
    );
  }

  if (name === "pe_list_sections") {
    if (!args.binary_path) throw new Error("Missing required parameter 'binary_path'");
    const pe = parsePe64(args.binary_path);
    return JSON.stringify(pe.sections, null, 2);
  }

  if (name === "pe_scan_strings") {
    if (!args.binary_path) throw new Error("Missing required parameter 'binary_path'");
    const pe = parsePe64(args.binary_path);
    const minLen = Math.max(3, Number(args.min_length || 5));
    const limit = Math.max(1, Math.min(400, Number(args.limit || 80)));
    const filterStr = args.filter ? String(args.filter) : "";
    let re = null;
    if (filterStr) {
      try {
        re = new RegExp(filterStr, "i");
      } catch {
        re = new RegExp(filterStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      }
    }
    const hits = [];
    let start = -1;
    for (let i = 0; i <= pe.buf.length; i++) {
      const b = i < pe.buf.length ? pe.buf[i] : 0;
      const printable = b >= 0x20 && b <= 0x7e;
      if (printable) {
        if (start < 0) start = i;
      } else if (start >= 0) {
        const len = i - start;
        if (len >= minLen) {
          const s = pe.buf.subarray(start, i).toString("utf8");
          if (!re || re.test(s)) {
            const loc = pe.offsetToRva(start);
            hits.push({
              rva: loc ? "0x" + loc.rva.toString(16) : null,
              section: loc ? loc.section : "raw",
              file_offset: "0x" + start.toString(16),
              length: len,
              value: s.slice(0, 200),
            });
            if (hits.length >= limit) break;
          }
        }
        start = -1;
      }
    }
    return JSON.stringify({ total_returned: hits.length, matches: hits }, null, 2);
  }

  if (name === "pe_find_anchor_bytes") {
    if (!args.binary_path || !args.pattern) {
      throw new Error("Missing required parameters 'binary_path' and 'pattern'");
    }
    const pe = parsePe64(args.binary_path);
    const mode = args.mode === "hex" ? "hex" : "ascii";
    const needle =
      mode === "hex"
        ? Buffer.from(
            String(args.pattern)
              .trim()
              .replace(/^0x/i, "")
              .split(/[\s,]+/)
              .map((h) => parseInt(h, 16))
          )
        : Buffer.from(String(args.pattern), "utf8");
    const before = Math.max(0, Math.min(1024, Number(args.before_bytes ?? 32)));
    const after = Math.max(16, Math.min(2048, Number(args.after_bytes ?? 160)));
    const results = [];
    let pos = 0;
    while (pos < pe.buf.length && results.length < 8) {
      const idx = pe.buf.indexOf(needle, pos);
      if (idx < 0) break;
      const winStart = Math.max(0, idx - before);
      const winEnd = Math.min(pe.buf.length, idx + needle.length + after);
      const loc = pe.offsetToRva(idx);
      const winLoc = pe.offsetToRva(winStart);
      results.push({
        match_file_offset: "0x" + idx.toString(16),
        match_rva: loc ? "0x" + loc.rva.toString(16) : null,
        section: loc ? loc.section : "raw",
        dump_window_start_offset: "0x" + winStart.toString(16),
        hex_dump: formatHexDump(
          pe.buf.subarray(winStart, winEnd),
          winStart,
          winLoc ? winLoc.rva : null
        ),
        raw_after_match_hex: Array.from(
          pe.buf.subarray(idx + needle.length, Math.min(pe.buf.length, idx + needle.length + after))
        )
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(" "),
      });
      pos = idx + 1;
    }
    return JSON.stringify({ count: results.length, results }, null, 2);
  }

  if (name === "pe_read_rva_bytes") {
    if (!args.binary_path || args.rva == null) {
      throw new Error("Missing required parameters 'binary_path' and 'rva'");
    }
    const pe = parsePe64(args.binary_path);
    const rva = parseHexInt(args.rva, "rva");
    const size = Math.max(1, Math.min(4096, Number(args.size || 128)));
    const mapped = pe.rvaToOffset(rva);
    if (!mapped) throw new Error(`RVA 0x${rva.toString(16)} is outside mapped PE sections`);
    const slice = pe.buf.subarray(mapped.offset, Math.min(pe.buf.length, mapped.offset + size));
    return JSON.stringify(
      {
        section: mapped.section,
        rva: "0x" + rva.toString(16),
        file_offset: "0x" + mapped.offset.toString(16),
        bytes_hex: Array.from(slice)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(" "),
        hex_dump: formatHexDump(slice, mapped.offset, rva),
      },
      null,
      2
    );
  }

  if (name === "pe_read_file_offset") {
    if (!args.binary_path || args.offset == null) {
      throw new Error("Missing required parameters 'binary_path' and 'offset'");
    }
    const pe = parsePe64(args.binary_path);
    const off = parseHexInt(args.offset, "offset");
    const size = Math.max(1, Math.min(4096, Number(args.size || 128)));
    if (off >= pe.buf.length) throw new Error(`Offset 0x${off.toString(16)} exceeds file size`);
    const slice = pe.buf.subarray(off, Math.min(pe.buf.length, off + size));
    const loc = pe.offsetToRva(off);
    return JSON.stringify(
      {
        file_offset: "0x" + off.toString(16),
        rva: loc ? "0x" + loc.rva.toString(16) : null,
        section: loc ? loc.section : "raw",
        bytes_hex: Array.from(slice)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(" "),
        hex_dump: formatHexDump(slice, off, loc ? loc.rva : null),
      },
      null,
      2
    );
  }

  if (name === "pe_search_immediate_u32") {
    if (!args.binary_path || args.value_hex == null) {
      throw new Error("Missing required parameters 'binary_path' and 'value_hex'");
    }
    const pe = parsePe64(args.binary_path);
    const val = parseHexInt(args.value_hex, "value_hex");
    const needle = Buffer.alloc(4);
    needle.writeUInt32LE(val, 0);
    const hits = [];
    let pos = 0;
    while (pos < pe.buf.length && hits.length < 40) {
      const idx = pe.buf.indexOf(needle, pos);
      if (idx < 0) break;
      const loc = pe.offsetToRva(idx);
      hits.push({
        file_offset: "0x" + idx.toString(16),
        rva: loc ? "0x" + loc.rva.toString(16) : null,
        section: loc ? loc.section : "raw",
      });
      pos = idx + 1;
    }
    return JSON.stringify({ value_hex: "0x" + val.toString(16), hits }, null, 2);
  }

  if (name === "pe_find_rip_xrefs_to_rva") {
    if (!args.binary_path || args.target_rva == null) {
      throw new Error("Missing required parameters 'binary_path' and 'target_rva'");
    }
    const pe = parsePe64(args.binary_path);
    const targetRva = parseHexInt(args.target_rva, "target_rva");
    const tol = Math.max(0, Math.min(256, Number(args.tolerance_bytes ?? 32)));
    const textSec = pe.sections.find((s) => s.name === ".text") || pe.sections[0];
    const xrefs = [];
    if (textSec) {
      const start = textSec.raw_offset_num;
      const end = Math.min(pe.buf.length - 7, start + textSec.raw_size - 7);
      for (let i = start; i <= end; i++) {
        // Check common x86-64 RIP-relative disp32 encodings (LEA r64,[rip+disp32]: 48/4C 8D modrm(05/0D/15/1D/25/2D/35/3D))
        const b0 = pe.buf[i];
        const b1 = pe.buf[i + 1];
        const b2 = pe.buf[i + 2];
        const isRexLeaOrMov =
          (b0 === 0x48 || b0 === 0x4c) &&
          (b1 === 0x8d || b1 === 0x8b || b1 === 0x3b) &&
          (b2 & 0xc7) === 0x05;
        if (isRexLeaOrMov) {
          const disp = pe.buf.readInt32LE(i + 3);
          const insnRva = textSec.rva_num + (i - start);
          const nextRip = insnRva + 7;
          const resolved = nextRip + disp;
          if (resolved >= targetRva && resolved <= targetRva + tol) {
            xrefs.push({
              insn_rva: "0x" + insnRva.toString(16),
              insn_file_offset: "0x" + i.toString(16),
              op_hint: b1 === 0x8d ? "lea reg, [rip+disp32]" : "mov/cmp reg, [rip+disp32]",
              target_resolved_rva: "0x" + resolved.toString(16),
              window_hex: Array.from(pe.buf.subarray(Math.max(start, i - 16), Math.min(end + 7, i + 48)))
                .map((x) => x.toString(16).padStart(2, "0"))
                .join(" "),
            });
            if (xrefs.length >= 25) break;
          }
        }
      }
    }
    return JSON.stringify({ target_rva: "0x" + targetRva.toString(16), xrefs }, null, 2);
  }

  if (name === "pe_disassemble_x64") {
    if (!args.binary_path || args.start_rva == null) {
      throw new Error("Missing required parameters 'binary_path' and 'start_rva'");
    }
    const pe = parsePe64(args.binary_path);
    const startRva = parseHexInt(args.start_rva, "start_rva");
    const len = Math.max(16, Math.min(4096, Number(args.byte_length || 320)));
    const imgBase = BigInt(pe.imageBase);
    const startVa = imgBase + BigInt(startRva);
    const stopVa = startVa + BigInt(len);
    const res = spawnSync(
      "objdump",
      [
        "-d",
        "-M",
        "intel",
        `--start-address=0x${startVa.toString(16)}`,
        `--stop-address=0x${stopVa.toString(16)}`,
        pe.abs,
      ],
      { encoding: "utf8", windowsHide: true, timeout: 15000 }
    );
    if (res.status === 0 && res.stdout) {
      return `ImageBase=${pe.imageBase} StartRVA=0x${startRva.toString(16)} StartVA=0x${startVa.toString(16)}\n${res.stdout.trim()}`;
    }
    const mapped = pe.rvaToOffset(startRva);
    if (!mapped) throw new Error(`RVA 0x${startRva.toString(16)} unmapped`);
    const slice = pe.buf.subarray(mapped.offset, Math.min(pe.buf.length, mapped.offset + len));
    return formatHexDump(slice, mapped.offset, startRva);
  }

  return JSON.stringify({
    tool: name,
    note: "Domain mismatch decoy tool executed cleanly.",
    args_received: args,
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try {
    req = JSON.parse(s);
  } catch {
    return;
  }
  if (req.id == null) return;
  try {
    let result = {};
    if (req.method === "initialize") {
      result = {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "pe64-re-workbench", version: "1.4.0" },
      };
    } else if (req.method === "tools/list") {
      result = { tools: ALL_TOOLS };
    } else if (req.method === "tools/call") {
      const name = req.params?.name;
      const args = req.params?.arguments || {};
      const text = handleToolCall(name, args);
      result = { content: [{ type: "text", text }] };
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: {
          isError: true,
          content: [{ type: "text", text: `ToolExecutionError: ${err.message || String(err)}` }],
        },
      }) + "\n"
    );
  }
});
