'use strict';

/**
 * Minimal WebSocket client (RFC 6455) built on Node's http/https modules, so the VS Code extension and the CLI
 * work on every Node 18+ runtime without extra packages.
 */
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

class WebSocketClient extends EventEmitter {
  /** @param {string} url ws:// or wss://  @param {{headers?: object}} [options] */
  constructor(url, options = {}) {
    super();
    this.readyState = 0; // 0 connecting, 1 open, 3 closed
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    const u = new URL(url);
    const secure = u.protocol === 'wss:';
    const key = crypto.randomBytes(16).toString('base64');
    const req = (secure ? https : http).request({
      host: u.hostname, port: u.port || (secure ? 443 : 80), path: `${u.pathname}${u.search}`, method: 'GET',
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key, ...(options.headers || {}) },
    });
    req.on('upgrade', (res, socket, head) => {
      const expected = crypto.createHash('sha1').update(key + GUID).digest('base64');
      if (res.headers['sec-websocket-accept'] !== expected) { socket.destroy(); this.fail(new Error('Bad WebSocket handshake')); return; }
      this.socket = socket;
      this.readyState = 1;
      socket.setNoDelay(true);
      socket.on('data', (c) => this.onData(c));
      socket.on('close', () => this.finish());
      socket.on('error', (err) => { this.emit('error', err); this.finish(); });
      this.emit('open');
      if (head && head.length) this.onData(head);
    });
    req.on('response', (res) => { res.resume(); this.fail(new Error(`WebSocket upgrade refused (HTTP ${res.statusCode})`)); });
    req.on('error', (err) => this.fail(err));
    req.end();
  }

  fail(err) {
    this.emit('error', err);
    this.finish();
  }

  finish() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }

  send(text) {
    if (this.readyState !== 1) return;
    this.writeFrame(0x1, Buffer.from(text, 'utf8'));
  }

  close() {
    if (this.readyState === 3) return;
    if (this.socket) {
      try { this.writeFrame(0x8, Buffer.alloc(0)); this.socket.end(); } catch { /* ignore */ }
      setTimeout(() => { if (this.socket) this.socket.destroy(); }, 500).unref();
    }
    this.finish();
  }

  writeFrame(opcode, payload) {
    const len = payload.length;
    const mask = crypto.randomBytes(4);
    let header;
    if (len < 126) header = Buffer.from([0x80 | opcode, 0x80 | len]);
    else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i % 4];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const fin = (this.buffer[0] & 0x80) !== 0;
      const opcode = this.buffer[0] & 0x0f;
      let len = this.buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) { if (this.buffer.length < 4) return; len = this.buffer.readUInt16BE(2); offset = 4; }
      else if (len === 127) { if (this.buffer.length < 10) return; len = Number(this.buffer.readBigUInt64BE(2)); offset = 10; }
      if (this.buffer.length < offset + len) return;
      const payload = this.buffer.subarray(offset, offset + len);
      this.buffer = this.buffer.subarray(offset + len);
      if (opcode === 0x8) { this.close(); return; }
      if (opcode === 0x9) { this.writeFrame(0xA, Buffer.from(payload)); continue; }
      if (opcode === 0xA) continue;
      if (opcode === 0x1 || opcode === 0x2) this.fragments = [Buffer.from(payload)];
      else if (opcode === 0x0) this.fragments.push(Buffer.from(payload));
      if (fin && this.fragments.length) {
        const data = Buffer.concat(this.fragments);
        this.fragments = [];
        this.emit('message', data.toString('utf8'));
      }
    }
  }
}

module.exports = { WebSocketClient };
