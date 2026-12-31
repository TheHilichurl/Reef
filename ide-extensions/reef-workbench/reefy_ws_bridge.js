/**
 * Reefy Local RFC-6455 WebSocket Bridge (Zero External Dependencies)
 * Connects Reef Extension Host (`extension.js`) <-> Native Electron Workbench Stage (`reefy-stage.mjs`)
 * over `ws://127.0.0.1:<ephemeral_port>/?token=<hex>`, 100% compliant with VSCodium default CSP.
 */
const http = require("node:http");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsTextFrame(text) {
  const payload = Buffer.from(String(text || ""), "utf8");
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text opcode
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  return Buffer.concat([header, payload]);
}

function encodeWsControlFrame(opcode, payloadBuf = Buffer.alloc(0)) {
  const len = Math.min(125, payloadBuf.length);
  const header = Buffer.alloc(2);
  header[0] = 0x80 | (opcode & 0x0f);
  header[1] = len;
  return Buffer.concat([header, payloadBuf.subarray(0, len)]);
}

function isPidAlive(pid) {
  const n = Number(pid || 0);
  if (!n || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === "EPERM");
  }
}

class ReefyWsBridge {
  constructor(opts = {}) {
    this.bridgeFilePath = opts.bridgeFilePath || "";
    this.bridgesRegistryPath =
      opts.bridgesRegistryPath ||
      (this.bridgeFilePath ? path.join(path.dirname(this.bridgeFilePath), "reefy-bridges.json") : "");
    this.windowId = opts.windowId || `win_${process.pid}_${crypto.randomBytes(4).toString("hex")}`;
    this.workspacePath = String(opts.workspacePath || "");
    this.workspaceName = String(opts.workspaceName || "");
    this.onMessage = typeof opts.onMessage === "function" ? opts.onMessage : () => {};
    this.onClientCountChange =
      typeof opts.onClientCountChange === "function" ? opts.onClientCountChange : () => {};
    this.getInitialSnapshot =
      typeof opts.getInitialSnapshot === "function" ? opts.getInitialSnapshot : () => ({});
    this.token = crypto.randomBytes(16).toString("hex");
    this.server = null;
    this.port = 0;
    this.clients = new Set();
    this._closed = false;
  }

  get connectedCount() {
    return this.clients.size;
  }

  start() {
    if (this.server || this._closed) return Promise.resolve(this.port);
    return new Promise((resolve) => {
      const srv = http.createServer((_req, res) => {
        res.writeHead(426, { "Content-Type": "text/plain" });
        res.end("WebSocket upgrade required");
      });
      srv.on("upgrade", (req, socket) => {
        try {
          const u = new URL(req.url || "/", "http://127.0.0.1");
          if (u.searchParams.get("token") !== this.token) {
            socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
            socket.destroy();
            return;
          }
          const key = req.headers["sec-websocket-key"];
          if (!key) {
            socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
            socket.destroy();
            return;
          }
          const accept = crypto
            .createHash("sha1")
            .update(String(key) + WS_GUID)
            .digest("base64");
          socket.write(
            "HTTP/1.1 101 Switching Protocols\r\n" +
              "Upgrade: websocket\r\n" +
              "Connection: Upgrade\r\n" +
              `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
          );
          this._attachSocket(socket);
        } catch {
          try { socket.destroy(); } catch {}
        }
      });
      srv.on("error", () => resolve(0));
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        this.port = addr && typeof addr === "object" ? addr.port : 0;
        this.server = srv;
        this._writeBridgeFile();
        resolve(this.port);
      });
    });
  }

  updateWorkspace(workspacePath, workspaceName) {
    this.workspacePath = String(workspacePath || "");
    this.workspaceName = String(workspaceName || "");
    if (this.port && !this._closed) {
      this._writeBridgeFile();
    }
  }

  _writeBridgeFile() {
    if (!this.bridgeFilePath || !this.port) return;
    const now = Date.now();
    const myEntry = {
      windowId: this.windowId,
      port: this.port,
      token: this.token,
      pid: process.pid,
      workspacePath: this.workspacePath,
      workspaceName: this.workspaceName,
      ts: now,
    };
    try {
      fs.mkdirSync(path.dirname(this.bridgeFilePath), { recursive: true });
      // 1. Update multi-window registry atomically & prune dead PIDs / stale entries
      if (this.bridgesRegistryPath) {
        let entries = {};
        try {
          if (fs.existsSync(this.bridgesRegistryPath)) {
            const parsed = JSON.parse(fs.readFileSync(this.bridgesRegistryPath, "utf8"));
            if (parsed && parsed.entries && typeof parsed.entries === "object") {
              for (const [k, v] of Object.entries(parsed.entries)) {
                if (!v || !(Number(v.port) > 0) || !v.token) continue;
                if (v.ts && now - Number(v.ts) > 12 * 3600 * 1000) continue;
                if (v.pid && !isPidAlive(v.pid)) continue;
                entries[k] = v;
              }
            }
          }
        } catch {}
        entries[this.windowId] = myEntry;
        const tmp = `${this.bridgesRegistryPath}.${process.pid}.${now}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ entries, updatedAt: now }, null, 2), "utf8");
        try {
          fs.renameSync(tmp, this.bridgesRegistryPath);
        } catch {
          fs.writeFileSync(this.bridgesRegistryPath, JSON.stringify({ entries, updatedAt: now }, null, 2), "utf8");
          try { fs.unlinkSync(tmp); } catch {}
        }
      }
      // 2. Keep legacy single-window fallback file updated
      fs.writeFileSync(this.bridgeFilePath, JSON.stringify(myEntry), "utf8");
    } catch {}
  }

  _removeFromRegistry() {
    if (!this.bridgesRegistryPath) return;
    try {
      if (!fs.existsSync(this.bridgesRegistryPath)) return;
      const now = Date.now();
      const parsed = JSON.parse(fs.readFileSync(this.bridgesRegistryPath, "utf8"));
      const entries = parsed && parsed.entries && typeof parsed.entries === "object" ? { ...parsed.entries } : {};
      delete entries[this.windowId];
      for (const [k, v] of Object.entries(entries)) {
        if (!v || (v.pid && !isPidAlive(v.pid)) || (v.ts && now - Number(v.ts) > 12 * 3600 * 1000)) {
          delete entries[k];
        }
      }
      const tmp = `${this.bridgesRegistryPath}.${process.pid}.${now}.rm.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ entries, updatedAt: now }, null, 2), "utf8");
      try {
        fs.renameSync(tmp, this.bridgesRegistryPath);
      } catch {
        fs.writeFileSync(this.bridgesRegistryPath, JSON.stringify({ entries, updatedAt: now }, null, 2), "utf8");
        try { fs.unlinkSync(tmp); } catch {}
      }
    } catch {}
  }

  _attachSocket(socket) {
    this.clients.add(socket);
    this.onClientCountChange(this.clients.size);

    // Send full initial state immediately upon handshake
    try {
      const snap = this.getInitialSnapshot();
      socket.write(encodeWsTextFrame(JSON.stringify({ type: "snapshot", ...snap })));
    } catch {}

    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const b0 = buf[0];
        const b1 = buf[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buf.length < 4) break;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) break;
          payloadLen = buf.readUInt32BE(6);
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + payloadLen) break;
        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        const raw = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
        buf = buf.subarray(offset + maskLen + payloadLen);

        if (mask) {
          for (let i = 0; i < raw.length; i++) raw[i] ^= mask[i & 3];
        }
        if (opcode === 0x08) {
          try { socket.end(encodeWsControlFrame(0x08)); } catch {}
          break;
        } else if (opcode === 0x09) {
          try { socket.write(encodeWsControlFrame(0x0a, raw)); } catch {}
        } else if (opcode === 0x01) {
          try {
            const msg = JSON.parse(raw.toString("utf8"));
            this.onMessage(msg, socket);
          } catch {}
        }
      }
    });

    const cleanup = () => {
      if (this.clients.delete(socket)) {
        this.onClientCountChange(this.clients.size);
      }
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  broadcast(payload) {
    if (!this.clients.size) return;
    const frame = encodeWsTextFrame(JSON.stringify(payload));
    for (const sock of Array.from(this.clients)) {
      try {
        if (!sock.destroyed) sock.write(frame);
        else this.clients.delete(sock);
      } catch {
        this.clients.delete(sock);
      }
    }
  }

  dispose() {
    this._closed = true;
    this._removeFromRegistry();
    for (const sock of Array.from(this.clients)) {
      try { sock.destroy(); } catch {}
    }
    this.clients.clear();
    if (this.server) {
      try { this.server.close(); } catch {}
      this.server = null;
    }
  }
}

module.exports = { ReefyWsBridge, encodeWsTextFrame };
