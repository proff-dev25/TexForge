'use strict';

const crypto = require('node:crypto');
const OT = require('../core/ot');
const { colorFor } = require('./auth');

const HISTORY_LIMIT = 1000;
const FLUSH_DELAY_MS = 800;

/** In-memory, server-authoritative text documents with OT. One Doc per open file. */
class DocStore {
  constructor(projects) {
    this.projects = projects;
    this.docs = new Map();
    this.loading = new Map();
  }

  key(pid, rel) { return `${pid}\u0000${rel}`; }

  async open(pid, rel) {
    const key = this.key(pid, rel);
    const existing = this.docs.get(key);
    if (existing) return existing;
    if (this.loading.has(key)) return this.loading.get(key);
    const promise = (async () => {
      const buf = await this.projects.readFile(pid, rel);
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch {
        throw Object.assign(new Error('This file is not UTF-8 text and cannot be edited live.'), { code: 'BINARY' });
      }
      const normalized = text.replace(/\r\n?/g, '\n'); // editors normalise line endings; offsets must agree
      const doc = { pid, path: rel, text: normalized, version: 0, history: [], clients: new Set(), dirty: normalized !== text, timer: null };
      this.docs.set(key, doc);
      if (doc.dirty) this.schedule(doc);
      return doc;
    })();
    this.loading.set(key, promise);
    try { return await promise; } finally { this.loading.delete(key); }
  }

  textIfOpen(pid, rel) {
    const doc = this.docs.get(this.key(pid, rel));
    return doc ? doc.text : null;
  }

  schedule(doc) {
    doc.dirty = true;
    if (doc.timer) return;
    doc.timer = setTimeout(() => { doc.timer = null; this.persist(doc); }, FLUSH_DELAY_MS);
    doc.timer.unref();
  }

  async persist(doc) {
    if (!doc.dirty) return;
    doc.dirty = false;
    try {
      await this.projects.writeFile(doc.pid, doc.path, Buffer.from(doc.text, 'utf8'), { silent: true });
    } catch (err) {
      doc.dirty = true;
      console.error(`Could not save ${doc.path}: ${err.message}`);
    }
  }

  /** Apply an op from a client based on baseVersion. Returns { op, version } after transformation. */
  receive(doc, baseVersion, op) {
    const offset = doc.version - doc.history.length;
    if (!Number.isInteger(baseVersion) || baseVersion > doc.version || baseVersion < offset) {
      throw Object.assign(new Error('Out of sync'), { resync: true });
    }
    let transformed = op;
    for (const h of doc.history.slice(baseVersion - offset)) transformed = OT.transformX(transformed, h)[0];
    try {
      doc.text = OT.apply(doc.text, transformed);
    } catch {
      throw Object.assign(new Error('Out of sync'), { resync: true });
    }
    doc.history.push(transformed);
    if (doc.history.length > HISTORY_LIMIT) doc.history.splice(0, doc.history.length - HISTORY_LIMIT);
    doc.version += 1;
    this.schedule(doc);
    return { op: transformed, version: doc.version };
  }

  broadcast(doc, message, except) {
    const json = JSON.stringify(message);
    for (const c of doc.clients) if (c !== except) c.sendRaw(json);
  }

  /** Replace the whole text through the OT pipeline (HTTP uploads, CLI push, VS Code save of a closed doc). */
  async replaceText(pid, rel, newText, exceptConn = null) {
    const doc = await this.open(pid, rel);
    const target = newText.replace(/\r\n?/g, '\n');
    const op = OT.diffToOp(doc.text, target);
    if (!op.length) return doc.version;
    doc.text = OT.apply(doc.text, op);
    doc.history.push(op);
    if (doc.history.length > HISTORY_LIMIT) doc.history.splice(0, doc.history.length - HISTORY_LIMIT);
    doc.version += 1;
    this.schedule(doc);
    this.broadcast(doc, { t: 'op', path: rel, version: doc.version, op, conn: null }, exceptConn);
    return doc.version;
  }

  detach(conn) {
    for (const rel of conn.openDocs) {
      const doc = this.docs.get(this.key(conn.projectId, rel));
      if (doc) { doc.clients.delete(conn); this.maybeUnload(doc); }
    }
    conn.openDocs.clear();
  }

  async maybeUnload(doc) {
    if (doc.clients.size > 0) return;
    if (doc.timer) { clearTimeout(doc.timer); doc.timer = null; }
    await this.persist(doc);
    if (doc.clients.size === 0 && !doc.dirty) this.docs.delete(this.key(doc.pid, doc.path));
  }

  async flushProject(pid) {
    for (const doc of this.docs.values()) {
      if (doc.pid !== pid) continue;
      if (doc.timer) { clearTimeout(doc.timer); doc.timer = null; }
      await this.persist(doc);
    }
  }

  async flushAll() {
    for (const doc of this.docs.values()) {
      if (doc.timer) { clearTimeout(doc.timer); doc.timer = null; }
      await this.persist(doc);
    }
  }

  /** The file is gone or moved: tell clients and forget the document. */
  drop(pid, rel) {
    const key = this.key(pid, rel);
    const doc = this.docs.get(key);
    if (!doc) return;
    if (doc.timer) { clearTimeout(doc.timer); doc.timer = null; }
    doc.dirty = false;
    this.broadcast(doc, { t: 'doc-closed', path: rel }, null);
    for (const c of doc.clients) c.openDocs.delete(rel);
    this.docs.delete(key);
  }

  async rename(pid, from) {
    const doc = this.docs.get(this.key(pid, from));
    if (doc) { await this.persist(doc); this.drop(pid, from); }
  }

  dropProject(pid) {
    for (const doc of [...this.docs.values()]) if (doc.pid === pid) this.drop(pid, doc.path);
  }
}

/** Tracks WebSocket connections per project and routes realtime messages. */
class Hub {
  constructor({ auth, projects, docs, config }) {
    this.auth = auth;
    this.projects = projects;
    this.docs = docs;
    this.config = config;
    this.rooms = new Map(); // pid -> Set<conn>
    this.heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const c of room) {
          if (!c.ws.alive) { c.ws.terminate(); continue; }
          c.ws.alive = false;
          c.ws.ping();
        }
      }
    }, 30000);
    this.heartbeat.unref();
  }

  stop() { clearInterval(this.heartbeat); for (const room of this.rooms.values()) for (const c of room) c.ws.close(1001, 'server shutting down'); }

  broadcastProject(pid, message, except = null) {
    const room = this.rooms.get(pid);
    if (!room) return;
    const json = JSON.stringify(message);
    for (const c of room) if (c !== except) c.sendRaw(json);
  }

  usersOf(pid) {
    return [...(this.rooms.get(pid) || [])].map((c) => ({ conn: c.id, user: this.auth.publicUser(c.user), role: c.role, presence: c.presence }));
  }

  /** Called once per upgraded socket. `cookieUser` is set when the browser sent a valid session cookie. */
  attach(ws, cookieUser) {
    const conn = {
      id: crypto.randomBytes(6).toString('hex'),
      ws, user: cookieUser || null, projectId: null, role: null, openDocs: new Set(), presence: null,
      send: (obj) => ws.send(JSON.stringify(obj)),
      sendRaw: (json) => ws.send(json),
    };
    const fail = (message) => conn.send({ t: 'error', message });

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return fail('Invalid JSON'); }
      try {
        await this.handle(conn, msg);
      } catch (err) {
        console.error('ws handler error', err);
        fail('Internal error');
      }
    });
    ws.on('close', () => this.leave(conn));
    conn.send({ t: 'hello', authenticated: Boolean(conn.user) });
  }

  leave(conn) {
    this.docs.detach(conn);
    if (conn.projectId) {
      const room = this.rooms.get(conn.projectId);
      if (room) {
        room.delete(conn);
        if (!room.size) this.rooms.delete(conn.projectId);
      }
      this.broadcastProject(conn.projectId, { t: 'user-left', conn: conn.id });
    }
  }

  async handle(conn, msg) {
    const fail = (message) => conn.send({ t: 'error', message, ref: msg.t });
    if (msg.t === 'ping') return conn.send({ t: 'pong' });

    if (msg.t === 'auth') {
      const user = this.config.auth === 'off' ? this.auth.localUser : this.auth.userForToken(String(msg.token || ''));
      if (!user) { conn.send({ t: 'auth-failed' }); return conn.ws.close(4401, 'unauthorized'); }
      conn.user = user;
      return conn.send({ t: 'hello', authenticated: true, user: this.auth.publicUser(user) });
    }
    if (!conn.user) return fail('Not authenticated');

    if (msg.t === 'join') {
      if (conn.projectId) return fail('Already joined');
      const pid = String(msg.project || '');
      const role = this.projects.roleOf(pid, conn.user.id);
      if (!role) return fail('Project not found');
      conn.projectId = pid;
      conn.role = role;
      if (!this.rooms.has(pid)) this.rooms.set(pid, new Set());
      const others = this.usersOf(pid);
      this.rooms.get(pid).add(conn);
      conn.send({ t: 'joined', project: pid, role, conn: conn.id, user: this.auth.publicUser(conn.user), users: others });
      this.broadcastProject(pid, { t: 'user-joined', conn: conn.id, user: this.auth.publicUser(conn.user), role }, conn);
      return undefined;
    }
    if (!conn.projectId) return fail('Join a project first');

    if (msg.t === 'open') {
      const rel = String(msg.path || '');
      let doc;
      try { doc = await this.docs.open(conn.projectId, rel); } catch (err) {
        return conn.send({ t: 'open-failed', path: rel, message: err.code === 'BINARY' ? err.message : 'File not found' });
      }
      doc.clients.add(conn);
      conn.openDocs.add(rel);
      return conn.send({ t: 'doc', path: rel, version: doc.version, text: doc.text });
    }
    if (msg.t === 'close') {
      const rel = String(msg.path || '');
      const doc = this.docs.docs.get(this.docs.key(conn.projectId, rel));
      conn.openDocs.delete(rel);
      if (doc) { doc.clients.delete(conn); this.docs.maybeUnload(doc); }
      return undefined;
    }
    if (msg.t === 'op') {
      if (conn.role === 'viewer') return fail('You have view-only access to this project.');
      const rel = String(msg.path || '');
      if (!conn.openDocs.has(rel)) return fail('Document is not open');
      const doc = await this.docs.open(conn.projectId, rel);
      const OT = require('../core/ot');
      if (!OT.isValidOp(msg.op)) return fail('Invalid operation');
      let result;
      try {
        result = this.docs.receive(doc, msg.version, msg.op);
      } catch (err) {
        if (err.resync) return conn.send({ t: 'resync', path: rel, version: doc.version, text: doc.text });
        throw err;
      }
      conn.send({ t: 'ack', path: rel, version: result.version });
      this.docs.broadcast(doc, { t: 'op', path: rel, version: result.version, op: result.op, conn: conn.id }, conn);
      return undefined;
    }
    if (msg.t === 'presence') {
      conn.presence = { path: String(msg.path || ''), anchor: msg.anchor | 0, head: msg.head | 0 };
      return this.broadcastProject(conn.projectId, { t: 'presence', conn: conn.id, user: this.auth.publicUser(conn.user), ...conn.presence }, conn);
    }
    return fail('Unknown message type');
  }
}

module.exports = { DocStore, Hub, colorFor };
