'use strict';

/**
 * Shared TexForge projects inside VS Code.
 *  - A FileSystemProvider (scheme texforge://<projectId>/) shows a server project as a normal workspace folder.
 *  - Open text files are edited live through the same operational-transformation protocol as the web UI,
 *    so several people can type in the same file at once, from VS Code and from the browser.
 */
const vscode = require('vscode');
const fsNode = require('node:fs');
const fsp = fsNode.promises;
const path = require('node:path');
const core = require('./lib/core');

const OT = core.OT;
const SCHEME = 'texforge';
const cfg = () => vscode.workspace.getConfiguration('texforge');

function diffRange(a, b) {
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) { endA -= 1; endB -= 1; }
  return { start, endA, endB };
}

// ------------------------------------------------------------------ HTTP client with stored token
class ServerClient {
  constructor(context) { this.context = context; }

  base() { return String(cfg().get('serverUrl') || '').trim().replace(/\/+$/, ''); }
  tokenKey() { return `texforge.token:${this.base()}`; }
  async token() { return this.context.secrets.get(this.tokenKey()); }
  async setToken(token) { if (token) await this.context.secrets.store(this.tokenKey(), token); else await this.context.secrets.delete(this.tokenKey()); }

  async request(method, route, body, { raw = false } = {}) {
    const base = this.base();
    if (!base) throw new Error('Set "texforge.serverUrl" (for example http://localhost:3000) or run "TexForge: Sign In".');
    const token = await this.token();
    const headers = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    let res;
    try {
      res = await fetch(`${base}${route}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new Error(`Cannot reach the TexForge server at ${base} (${e.cause && e.cause.code ? e.cause.code : e.message}).`);
    }
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try { msg = (await res.json()).error || msg; } catch { /* not json */ }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    if (raw) return Buffer.from(await res.arrayBuffer());
    return res.json();
  }

  /** Upload a binary body (a .zip) and return the JSON answer. */
  async requestRaw(method, route, buffer) {
    const base = this.base();
    if (!base) throw new Error('Set "texforge.serverUrl" first.');
    const token = await this.token();
    let res;
    try {
      res = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/zip', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: buffer });
    } catch (e) { throw new Error(`Cannot reach the TexForge server at ${base}.`); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `${res.status} ${res.statusText}`), { status: res.status });
    return data;
  }
}

// ------------------------------------------------------------------ one open project
class RemoteProject {
  constructor(manager, id) {
    this.manager = manager;
    this.id = id;
    this.name = id;
    this.role = 'viewer';
    this.files = new Map();
    this.emptyDirs = new Set();
    this.sessions = new Map();
    this.wanted = new Map(); // path -> TextDocument waiting for the server copy
    this.users = new Map();
    this.ws = null;
    this.joined = false;
    this.disposed = false;
    this.retry = 0;
    this.connId = null;
  }

  async load() {
    const d = await this.manager.server.request('GET', `/api/projects/${this.id}`);
    this.name = d.name; this.role = d.role; this.main = d.main; this.engine = d.engine;
    this.files = new Map(d.files.map((f) => [f.path, f]));
  }

  async refresh() {
    const list = await this.manager.server.request('GET', `/api/projects/${this.id}/files`);
    this.files = new Map(list.map((f) => [f.path, f]));
  }

  hasDir(rel) {
    const prefix = `${rel}/`;
    if (this.emptyDirs.has(rel)) return true;
    for (const p of this.files.keys()) if (p.startsWith(prefix)) return true;
    return false;
  }

  liveText(rel) {
    const s = this.sessions.get(rel);
    return s ? s.shadow : null;
  }

  // ---- connection
  async connect() {
    if (this.ws || this.disposed) return;
    const base = this.manager.server.base();
    const token = await this.manager.server.token();
    if (!base) return;
    const ws = new core.WebSocketClient(`${base.replace(/^http/, 'ws')}/ws`);
    this.ws = ws;
    ws.on('open', () => {
      ws.send(JSON.stringify({ t: 'auth', token: token || '' }));
      ws.send(JSON.stringify({ t: 'join', project: this.id }));
    });
    ws.on('message', (m) => { let msg; try { msg = JSON.parse(m); } catch { return; } this.onMessage(msg); });
    ws.on('error', () => { /* handled by close */ });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null; this.joined = false; this.users.clear();
      this.manager.updateStatus();
      if (this.disposed) return;
      this.retry += 1;
      setTimeout(() => this.connect(), Math.min(10000, 500 * (2 ** Math.min(this.retry, 5)))).unref?.();
    });
  }

  send(obj) { if (this.ws && this.joined) this.ws.send(JSON.stringify(obj)); }

  dispose() {
    this.disposed = true;
    if (this.ws) this.ws.close();
    this.sessions.forEach((s) => clearTimeout(s.verifyTimer));
  }

  onMessage(m) {
    switch (m.t) {
      case 'joined':
        this.joined = true; this.retry = 0; this.connId = m.conn; this.role = m.role;
        m.users.forEach((u) => this.users.set(u.conn, u));
        this.sessions.forEach((_s, p) => this.send({ t: 'open', path: p }));
        this.wanted.forEach((_d, p) => this.send({ t: 'open', path: p }));
        this.manager.updateStatus();
        break;
      case 'user-joined': this.users.set(m.conn, { conn: m.conn, user: m.user, role: m.role }); this.manager.updateStatus(); break;
      case 'user-left': this.users.delete(m.conn); this.manager.updateStatus(); this.manager.renderPresence(this); break;
      case 'doc': this.onDoc(m); break;
      case 'open-failed': this.wanted.delete(m.path); break;
      case 'ack': { const s = this.sessions.get(m.path); if (s) s.ot.ack(m.version); break; }
      case 'op': { const s = this.sessions.get(m.path); if (s) s.ot.remote(m.op, m.version); break; }
      case 'resync': { const s = this.sessions.get(m.path); if (s) { s.ot.resync(m.version, m.text); } break; }
      case 'doc-closed': this.sessions.delete(m.path); break;
      case 'presence': {
        const u = this.users.get(m.conn) || { conn: m.conn, user: m.user };
        u.presence = { path: m.path, anchor: m.anchor, head: m.head };
        this.users.set(m.conn, u);
        this.manager.renderPresence(this);
        break;
      }
      case 'tree': this.onTree(m); break;
      case 'project': this.main = m.main; this.engine = m.engine; break;
      case 'project-deleted': vscode.window.showWarningMessage(`TexForge: the project "${this.name}" was deleted by its owner.`); break;
      case 'compiled': this.manager.onCompiled(this, m); break;
      case 'error': vscode.window.showWarningMessage(`TexForge: ${m.message}`); break;
      default: break;
    }
  }

  async onTree(m) {
    await this.refresh().catch(() => {});
    const uri = vscode.Uri.parse(`${SCHEME}://${this.id}/${m.path}`);
    const type = m.event === 'created' ? vscode.FileChangeType.Created : m.event === 'deleted' ? vscode.FileChangeType.Deleted : vscode.FileChangeType.Changed;
    this.manager.fs.fire([{ type, uri }]);
    if (m.event === 'renamed' && m.to) {
      this.manager.fs.fire([{ type: vscode.FileChangeType.Deleted, uri }, { type: vscode.FileChangeType.Created, uri: vscode.Uri.parse(`${SCHEME}://${this.id}/${m.to}`) }]);
    }
  }

  // ---- documents
  attach(doc) {
    const rel = doc.uri.path.replace(/^\/+/, '');
    if (!core.isTextPath(rel) || this.sessions.has(rel)) return;
    this.wanted.set(rel, doc);
    this.connect();
    this.send({ t: 'open', path: rel });
  }

  onDoc(m) {
    const existing = this.sessions.get(m.path);
    if (existing) { existing.ot.reconnect(m.version, m.text); existing.flush(); return; }
    const doc = this.wanted.get(m.path);
    this.wanted.delete(m.path);
    if (!doc || doc.isClosed) return;
    const project = this;
    const s = {
      path: m.path, doc, shadow: m.text, expected: null, flushing: false, dirty: false, verifyTimer: null,
      async flush() {
        if (this.flushing) return;
        this.flushing = true;
        try {
          while (this.dirty || this.doc.getText() !== this.shadow) {
            this.dirty = false;
            if (this.doc.isClosed) return;
            const current = this.doc.getText();
            if (current === this.shadow) break;
            const { start, endA, endB } = diffRange(current, this.shadow);
            const edit = new vscode.WorkspaceEdit();
            const insert = this.shadow.slice(start, endB);
            edit.replace(this.doc.uri, new vscode.Range(this.doc.positionAt(start), this.doc.positionAt(endA)), insert);
            this.expected = { rangeOffset: start, rangeLength: endA - start, text: insert };
            const ok = await vscode.workspace.applyEdit(edit);
            if (!ok) { this.expected = null; break; }
            this.expected = null;
            if (!this.dirty && this.doc.getText() === this.shadow) break;
          }
        } finally { this.flushing = false; }
      },
    };
    s.ot = OT.createSession({
      version: m.version, text: m.text,
      send: (version, op) => project.send({ t: 'op', path: m.path, version, op }),
      getText: () => s.shadow,
      applyRemote: (op) => { s.shadow = OT.apply(s.shadow, op); s.dirty = true; s.flush(); },
    });
    this.sessions.set(m.path, s);
    if (doc.eol === vscode.EndOfLine.CRLF) {
      const fix = new vscode.WorkspaceEdit();
      fix.set(doc.uri, [vscode.TextEdit.setEndOfLine(vscode.EndOfLine.LF)]);
      vscode.workspace.applyEdit(fix);
    }
    if (doc.getText() !== m.text) { s.dirty = true; s.flush(); }
  }

  /** Called for every editor change on a document of this project. */
  onLocalChange(e) {
    const rel = e.document.uri.path.replace(/^\/+/, '');
    const s = this.sessions.get(rel);
    if (!s || !e.contentChanges.length) return;
    if (s.expected && e.contentChanges.length === 1) {
      const c = e.contentChanges[0];
      if (c.rangeOffset === s.expected.rangeOffset && c.rangeLength === s.expected.rangeLength && c.text === s.expected.text) { s.expected = null; return; }
    }
    // VS Code reports all changes of one event against the document before the event; apply from the end backwards.
    const changes = [...e.contentChanges].sort((a, b) => b.rangeOffset - a.rangeOffset);
    const op = [];
    for (const c of changes) {
      const removed = s.shadow.slice(c.rangeOffset, c.rangeOffset + c.rangeLength);
      if (removed) op.push({ d: removed, p: c.rangeOffset });
      if (c.text) op.push({ i: c.text, p: c.rangeOffset });
    }
    try { s.shadow = OT.apply(s.shadow, op); } catch { s.dirty = true; s.flush(); return; }
    s.ot.local(op);
    this.scheduleVerify(s);
  }

  /** Safety net: if the editor ever disagrees with the synchronised text, the synchronised text wins. */
  scheduleVerify(s) {
    clearTimeout(s.verifyTimer);
    s.verifyTimer = setTimeout(() => {
      if (s.ot.pending || s.flushing) { this.scheduleVerify(s); return; }
      if (!s.doc.isClosed && s.doc.getText() !== s.shadow) { s.dirty = true; s.flush(); }
    }, 700);
    if (s.verifyTimer.unref) s.verifyTimer.unref();
  }

  onSelection(e) {
    const rel = e.textEditor.document.uri.path.replace(/^\/+/, '');
    if (!this.sessions.has(rel)) return;
    const sel = e.selections[0];
    this.send({ t: 'presence', path: rel, anchor: e.textEditor.document.offsetAt(sel.anchor), head: e.textEditor.document.offsetAt(sel.active) });
  }
}

// ------------------------------------------------------------------ FileSystemProvider
class TexForgeFS {
  constructor(manager) {
    this.manager = manager;
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeFile = this.emitter.event;
  }

  fire(events) { this.emitter.fire(events); }
  watch() { return new vscode.Disposable(() => {}); }
  rel(uri) { return uri.path.replace(/^\/+/, ''); }

  async stat(uri) {
    const p = await this.manager.project(uri.authority);
    const rel = this.rel(uri);
    // A constant mtime means VS Code never reports "file is newer" conflicts: live editing keeps documents in sync.
    if (rel === '' || p.hasDir(rel)) return { type: vscode.FileType.Directory, ctime: 1, mtime: 1, size: 0 };
    const f = p.files.get(rel);
    if (f) return { type: vscode.FileType.File, ctime: 1, mtime: 1, size: f.size };
    throw vscode.FileSystemError.FileNotFound(uri);
  }

  async readDirectory(uri) {
    const p = await this.manager.project(uri.authority);
    const rel = this.rel(uri);
    const prefix = rel ? `${rel}/` : '';
    const out = new Map();
    for (const file of p.files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      const slash = rest.indexOf('/');
      if (slash === -1) out.set(rest, vscode.FileType.File); else out.set(rest.slice(0, slash), vscode.FileType.Directory);
    }
    for (const d of p.emptyDirs) if (d.startsWith(prefix) && !d.slice(prefix.length).includes('/') && d.length > prefix.length) out.set(d.slice(prefix.length), vscode.FileType.Directory);
    return [...out.entries()];
  }

  async readFile(uri) {
    const p = await this.manager.project(uri.authority);
    const rel = this.rel(uri);
    const live = p.liveText(rel);
    if (live !== null) return Buffer.from(live, 'utf8');
    try {
      const f = await this.manager.server.request('GET', `/api/projects/${p.id}/file?path=${encodeURIComponent(rel)}`);
      return typeof f.text === 'string' ? Buffer.from(f.text, 'utf8') : Buffer.from(f.base64 || '', 'base64');
    } catch (e) {
      if (e.status === 404) throw vscode.FileSystemError.FileNotFound(uri);
      throw e;
    }
  }

  async writeFile(uri, content) {
    const p = await this.manager.project(uri.authority);
    const rel = this.rel(uri);
    if (p.role === 'viewer') throw vscode.FileSystemError.NoPermissions('You have view-only access to this project.');
    if (p.sessions.has(rel)) return; // live editing already keeps the server copy current
    const entry = core.encodeEntry(rel, Buffer.from(content));
    const existed = p.files.has(rel);
    await this.manager.server.request('PUT', `/api/projects/${p.id}/file`, entry);
    p.files.set(rel, { path: rel, size: content.length, text: core.isTextPath(rel) });
    this.fire([{ type: existed ? vscode.FileChangeType.Changed : vscode.FileChangeType.Created, uri }]);
  }

  async delete(uri) {
    const p = await this.manager.project(uri.authority);
    const rel = this.rel(uri);
    const targets = p.files.has(rel) ? [rel] : [...p.files.keys()].filter((f) => f.startsWith(`${rel}/`));
    for (const t of targets) await this.manager.server.request('DELETE', `/api/projects/${p.id}/file?path=${encodeURIComponent(t)}`);
    await p.refresh();
    this.fire([{ type: vscode.FileChangeType.Deleted, uri }]);
  }

  async rename(oldUri, newUri) {
    const p = await this.manager.project(oldUri.authority);
    const from = this.rel(oldUri);
    const to = this.rel(newUri);
    const moves = p.files.has(from) ? [[from, to]] : [...p.files.keys()].filter((f) => f.startsWith(`${from}/`)).map((f) => [f, `${to}/${f.slice(from.length + 1)}`]);
    for (const [a, b] of moves) await this.manager.server.request('POST', `/api/projects/${p.id}/rename`, { from: a, to: b });
    await p.refresh();
    this.fire([{ type: vscode.FileChangeType.Deleted, uri: oldUri }, { type: vscode.FileChangeType.Created, uri: newUri }]);
  }

  async createDirectory(uri) {
    const p = await this.manager.project(uri.authority);
    p.emptyDirs.add(this.rel(uri));
  }
}

// ------------------------------------------------------------------ manager (commands, status, presence)
class RemoteManager {
  constructor(context, hooks) {
    this.context = context;
    this.hooks = hooks; // { openPdf(path, opts), log(line) }
    this.server = new ServerClient(context);
    this.projects = new Map();
    this.fs = new TexForgeFS(this);
    this.decorations = new Map(); // user id -> decoration type
    this.previews = new Map(); // project id -> webview panel
    this.status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49);
    this.status.command = 'texforge.showCollaborators';
  }

  async project(id) {
    let p = this.projects.get(id);
    if (!p) {
      p = new RemoteProject(this, id);
      this.projects.set(id, p);
      try { await p.load(); } catch (e) { this.projects.delete(id); throw e instanceof Error && e.status === 404 ? vscode.FileSystemError.FileNotFound(`${SCHEME}://${id}/`) : e; }
      p.connect();
    }
    return p;
  }

  /** The remote project the user is working in: active editor first, then the first TexForge workspace folder. */
  current() {
    const ed = vscode.window.activeTextEditor;
    if (ed && ed.document.uri.scheme === 'file') return null;
    if (ed && ed.document.uri.scheme === SCHEME) return this.projects.get(ed.document.uri.authority) || null;
    for (const f of vscode.workspace.workspaceFolders || []) if (f.uri.scheme === SCHEME) return this.projects.get(f.uri.authority) || null;
    return null;
  }

  async currentAsync() {
    const ed = vscode.window.activeTextEditor;
    if (ed && ed.document.uri.scheme === 'file') return null; // a local file is open: use the local compile
    let id = ed && ed.document.uri.scheme === SCHEME ? ed.document.uri.authority : null;
    if (!id) { const f = (vscode.workspace.workspaceFolders || []).find((x) => x.uri.scheme === SCHEME); id = f && f.uri.authority; }
    return id ? this.project(id) : null;
  }

  attachAll() {
    for (const doc of vscode.workspace.textDocuments) this.attachDoc(doc);
  }

  async attachDoc(doc) {
    if (doc.uri.scheme !== SCHEME || doc.isClosed) return;
    try { (await this.project(doc.uri.authority)).attach(doc); } catch { /* shown by the file system error */ }
  }

  updateStatus() {
    const p = this.current();
    if (!p) { this.status.hide(); return; }
    const others = new Set([...p.users.values()].map((u) => u.user && u.user.id)).size;
    this.status.text = `$(organization) ${p.joined ? `${p.users.size + 1}` : 'offline'}`;
    this.status.tooltip = p.joined ? `${p.name}: ${others} other ${others === 1 ? 'person' : 'people'} online (click to see)` : `${p.name}: reconnecting...`;
    this.status.show();
    void others;
  }

  decorationFor(user) {
    let d = this.decorations.get(user.id);
    if (!d) {
      d = vscode.window.createTextEditorDecorationType({ borderStyle: 'none none none solid', borderWidth: '0 0 0 2px', borderColor: user.color, backgroundColor: `${user.color}33` });
      this.decorations.set(user.id, d);
    }
    return d;
  }

  renderPresence(project) {
    for (const ed of vscode.window.visibleTextEditors) {
      const uri = ed.document.uri;
      if (uri.scheme !== SCHEME || uri.authority !== project.id) continue;
      const rel = uri.path.replace(/^\/+/, '');
      const byUser = new Map();
      for (const u of project.users.values()) {
        if (!u.user || !u.presence || u.presence.path !== rel) continue;
        const len = ed.document.getText().length;
        const a = ed.document.positionAt(Math.min(u.presence.anchor, len));
        const b = ed.document.positionAt(Math.min(u.presence.head, len));
        const range = new vscode.Range(b, b.isEqual(a) ? b : a);
        const opts = { range: new vscode.Range(a, b), hoverMessage: u.user.username, renderOptions: { after: { contentText: ` ${u.user.username}`, color: u.user.color, fontStyle: 'italic', margin: '0 0 0 4px' } } };
        void range;
        (byUser.get(u.user.id) || byUser.set(u.user.id, { user: u.user, opts: [] }).get(u.user.id)).opts.push(opts);
      }
      for (const [id, type] of this.decorations) if (!byUser.has(id)) ed.setDecorations(type, []);
      for (const { user, opts } of byUser.values()) ed.setDecorations(this.decorationFor(user), opts);
    }
  }

  onCompiled(project, m) {
    if (m.by && this.me && m.by.id === this.me.id) return;
    vscode.window.showInformationMessage(`TexForge: ${m.by ? m.by.username : 'someone'} compiled "${project.name}"${m.ok ? '' : ` (${m.errors} error${m.errors === 1 ? '' : 's'})`}.`, 'View PDF').then(async (c) => {
      if (c === 'View PDF') { try { const r = await this.fetchPdf(project); if (r) this.hooks.openPdf(r, { force: true }); } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); } }
    });
  }

  async fetchPdf(project) {
    const bytes = await this.server.request('GET', `/api/projects/${project.id}/build/pdf`, undefined, { raw: true });
    const dir = path.join(this.context.globalStorageUri.fsPath, project.id);
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'output.pdf');
    await fsp.writeFile(file, bytes);
    return file;
  }

  /** Compile a project on the server. Returns the server result plus a local pdfPath. */
  async compile(project) {
    const result = await this.server.request('POST', `/api/projects/${project.id}/compile`, {});
    if (result.pdfUrl) {
      const bytes = await this.server.request('GET', result.pdfUrl, undefined, { raw: true });
      const dir = path.join(this.context.globalStorageUri.fsPath, project.id);
      await fsp.mkdir(dir, { recursive: true });
      result.pdfPath = path.join(dir, 'output.pdf');
      await fsp.writeFile(result.pdfPath, bytes);
    }
    return result;
  }

  uriFor(project, rel) { return vscode.Uri.parse(`${SCHEME}://${project.id}/${rel}`); }

  // ---- commands
  async authFlow(kind) {
    let base = this.server.base();
    if (!base) {
      base = await vscode.window.showInputBox({ prompt: 'TexForge server URL', value: 'http://localhost:3000', ignoreFocusOut: true });
      if (!base) return false;
      await cfg().update('serverUrl', base.replace(/\/+$/, ''), vscode.ConfigurationTarget.Global);
    }
    const username = await vscode.window.showInputBox({ prompt: kind === 'register' ? 'Choose a username' : 'Username', ignoreFocusOut: true });
    if (!username) return false;
    const password = await vscode.window.showInputBox({ prompt: kind === 'register' ? 'Choose a password (8+ characters)' : 'Password', password: true, ignoreFocusOut: true });
    if (!password) return false;
    try {
      const data = await this.server.request('POST', `/api/auth/${kind}`, { username, password, kind: 'pat', label: 'vscode' });
      await this.server.setToken(data.token);
      this.me = data.user;
      vscode.window.showInformationMessage(`TexForge: signed in as ${data.user.username}.`);
      return true;
    } catch (e) {
      vscode.window.showErrorMessage(`TexForge: ${e.message}`);
      return false;
    }
  }

  async ensureSignedIn() {
    if (this.server.base() && await this.server.token()) {
      try {
        const st = await this.server.request('GET', '/api/auth/status');
        if (st.user) { this.me = st.user; return true; }
      } catch (e) { if (!e.status) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); return false; } }
    }
    const pick = await vscode.window.showQuickPick(['Sign in', 'Create an account'], { placeHolder: 'Sign in to your TexForge server' });
    if (!pick) return false;
    return this.authFlow(pick === 'Sign in' ? 'login' : 'register');
  }

  async signOut() {
    try { await this.server.request('POST', '/api/auth/logout', {}); } catch { /* token may be gone */ }
    await this.server.setToken('');
    this.me = null;
    vscode.window.showInformationMessage('TexForge: signed out.');
  }

  addFolder(id, name) {
    const folders = vscode.workspace.workspaceFolders || [];
    vscode.workspace.updateWorkspaceFolders(folders.length, 0, { uri: vscode.Uri.parse(`${SCHEME}://${id}/`), name: `${name} (TexForge)` });
  }

  async openProject() {
    if (!(await this.ensureSignedIn())) return;
    try {
      const list = await this.server.request('GET', '/api/projects');
      const items = [
        { label: '$(add) New project...', action: 'new' },
        { label: '$(link) Join with a share link...', action: 'join' },
        ...list.map((p) => ({ label: p.name, description: p.role === 'owner' ? 'yours' : `${p.owner ? p.owner.username : ''} (${p.role})`, action: 'open', id: p.id })),
      ];
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Open a TexForge project in this window' });
      if (!pick) return;
      if (pick.action === 'open') return this.addFolder(pick.id, pick.label);
      if (pick.action === 'join') {
        const link = await vscode.window.showInputBox({ prompt: 'Paste the share link', ignoreFocusOut: true });
        const m = link && /([a-f0-9]{20,})\s*$/.exec(link);
        if (!m) return;
        const p = await this.server.request('POST', '/api/share/join', { token: m[1] });
        return this.addFolder(p.id, p.name);
      }
      const name = await vscode.window.showInputBox({ prompt: 'Project name', ignoreFocusOut: true });
      if (!name) return;
      const templates = await this.server.request('GET', '/api/templates');
      const t = await vscode.window.showQuickPick([{ label: 'Blank project', id: '' }, ...templates.map((x) => ({ label: x.name, description: x.engine, detail: x.description, id: x.id }))], { placeHolder: 'Start from' });
      if (!t) return;
      const p = await this.server.request('POST', '/api/projects', { name, template: t.id || undefined });
      this.addFolder(p.id, p.name);
    } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
  }

  async shareProject() {
    const p = await this.currentAsync();
    if (!p) return vscode.window.showInformationMessage('TexForge: open a TexForge project first (TexForge: Open Shared Project).');
    const pick = await vscode.window.showQuickPick(['Invite a person by username', 'Create an edit link', 'Create a view-only link'], { placeHolder: `Share "${p.name}"` });
    if (!pick) return undefined;
    try {
      if (pick.startsWith('Invite')) {
        const username = await vscode.window.showInputBox({ prompt: 'Username to add', ignoreFocusOut: true });
        if (!username) return undefined;
        const role = await vscode.window.showQuickPick(['editor', 'viewer'], { placeHolder: 'Role' });
        if (!role) return undefined;
        await this.server.request('POST', `/api/projects/${p.id}/members`, { username, role });
        return vscode.window.showInformationMessage(`TexForge: ${username} can now ${role === 'editor' ? 'edit' : 'view'} "${p.name}".`);
      }
      const r = await this.server.request('POST', `/api/projects/${p.id}/share`, { role: pick.includes('edit') ? 'editor' : 'viewer' });
      const link = `${this.server.base()}/#join=${r.token}`;
      await vscode.env.clipboard.writeText(link);
      return vscode.window.showInformationMessage(`TexForge: link copied to the clipboard: ${link}`);
    } catch (e) { return vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
  }

  async showCollaborators() {
    const p = await this.currentAsync();
    if (!p) return;
    const names = [...p.users.values()].filter((u) => u.user).map((u) => `${u.user.username}${u.presence ? ` - ${u.presence.path}` : ''}`);
    vscode.window.showQuickPick(names.length ? names : ['Nobody else is online'], { placeHolder: `People in "${p.name}" right now` });
  }

  // ---- built-in PDF preview (page images, no extra extension needed)
  previewHtml(nonce) {
    return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
 body{margin:0;background:var(--vscode-editor-background,#222);color:var(--vscode-foreground,#ddd);font-family:var(--vscode-font-family,sans-serif)}
 #bar{position:sticky;top:0;z-index:1;display:flex;gap:8px;align-items:center;padding:6px 10px;background:var(--vscode-editorWidget-background,#333);border-bottom:1px solid #8884}
 button{background:var(--vscode-button-secondaryBackground,#555);color:var(--vscode-button-secondaryForeground,#fff);border:0;border-radius:3px;padding:3px 10px;cursor:pointer}
 #pages{display:flex;flex-direction:column;align-items:center;gap:12px;padding:12px}
 img{background:#fff;box-shadow:0 1px 6px #0006;max-width:none}
 #msg{padding:20px;text-align:center;opacity:.8}
</style></head><body>
<div id="bar"><button id="out">-</button><button id="in">+</button><button id="fit">Fit width</button><span id="info"></span></div>
<div id="msg">Compile to see the PDF.</div><div id="pages"></div>
<script nonce="${nonce}">
 let zoom = 100; let fit = true;
 const pages = document.getElementById('pages'), info = document.getElementById('info'), msg = document.getElementById('msg');
 function apply(){ document.querySelectorAll('img').forEach(i => { i.style.width = fit ? 'min(100%, 1100px)' : (zoom + '%'); }); }
 document.getElementById('in').onclick = () => { fit = false; zoom = Math.min(400, zoom + 20); apply(); };
 document.getElementById('out').onclick = () => { fit = false; zoom = Math.max(20, zoom - 20); apply(); };
 document.getElementById('fit').onclick = () => { fit = true; apply(); };
 window.addEventListener('message', (e) => {
   const m = e.data;
   if (m.type === 'reset') { pages.textContent = ''; msg.textContent = m.count ? '' : 'The PDF has no pages.'; info.textContent = m.count + ' page(s)'; }
   if (m.type === 'page') { const img = document.createElement('img'); img.src = 'data:image/png;base64,' + m.data; img.alt = 'page ' + m.n; pages.appendChild(img); apply(); }
   if (m.type === 'error') { msg.textContent = m.message; }
 });
</script></body></html>`;
  }

  async showPreview(project, { reveal = true } = {}) {
    let panel = this.previews.get(project.id);
    if (!panel) {
      panel = vscode.window.createWebviewPanel('texforgePdf', `PDF: ${project.name}`, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true }, { enableScripts: true, retainContextWhenHidden: true });
      panel.onDidDispose(() => this.previews.delete(project.id));
      this.previews.set(project.id, panel);
      panel.webview.html = this.previewHtml(require('node:crypto').randomBytes(12).toString('hex'));
    } else if (reveal) panel.reveal(undefined, true);
    try {
      const info = await this.server.request('GET', `/api/projects/${project.id}/build/pages`);
      panel.webview.postMessage({ type: 'reset', count: info.count });
      for (let n = 1; n <= info.count; n += 1) {
        const png = await this.server.request('GET', `/api/projects/${project.id}/build/page/${n}.png`, undefined, { raw: true });
        if (!this.previews.has(project.id)) return false;
        panel.webview.postMessage({ type: 'page', n, data: png.toString('base64') });
      }
      return true;
    } catch (e) {
      panel.webview.postMessage({ type: 'error', message: e.message });
      return false;
    }
  }

  // ---- import, export, copy, maintenance
  async importToShared() {
    if (!(await this.ensureSignedIn())) return;
    const picked = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, canSelectMany: false, filters: { 'ZIP archive': ['zip'] }, openLabel: 'Upload as a shared project' });
    if (!picked || !picked[0]) return;
    try {
      const src = picked[0].fsPath;
      let zip;
      if (fsNode.statSync(src).isDirectory()) {
        const files = await core.collectProjectFiles(src);
        if (!files.length) return vscode.window.showWarningMessage('TexForge: that folder has no files to upload.');
        zip = core.writeZip(files.map((e) => ({ path: e.path, data: core.decodeEntry(e) })));
      } else zip = fsNode.readFileSync(src);
      const name = await vscode.window.showInputBox({ prompt: 'Project name', value: path.basename(src).replace(/\.zip$/i, ''), ignoreFocusOut: true });
      if (!name) return undefined;
      const p = await this.server.requestRaw('POST', `/api/projects/import-zip?name=${encodeURIComponent(name)}`, zip);
      vscode.window.showInformationMessage(`TexForge: uploaded ${p.imported} file(s). Main file: ${p.main || 'none found'}.${p.skipped && p.skipped.length ? ` Skipped: ${p.skipped.join(', ')}` : ''}`);
      this.addFolder(p.id, p.name);
    } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
    return undefined;
  }

  async importFiles() {
    const p = await this.currentAsync();
    if (!p) return vscode.window.showInformationMessage('TexForge: open a shared project first.');
    if (p.role === 'viewer') return vscode.window.showWarningMessage('TexForge: you have view-only access to this project.');
    const picked = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: true, openLabel: 'Add to the project' });
    if (!picked || !picked.length) return undefined;
    let n = 0;
    try {
      for (const u of picked) {
        const bytes = fsNode.readFileSync(u.fsPath);
        if (/\.zip$/i.test(u.fsPath)) { const r = await this.server.requestRaw('POST', `/api/projects/${p.id}/import-zip`, bytes); n += r.imported; continue; }
        await this.server.request('PUT', `/api/projects/${p.id}/file`, core.encodeEntry(path.basename(u.fsPath), bytes));
        n += 1;
      }
      await p.refresh();
      this.fs.fire([{ type: vscode.FileChangeType.Created, uri: vscode.Uri.parse(`${SCHEME}://${p.id}/`) }]);
      vscode.window.showInformationMessage(`TexForge: added ${n} file(s) to "${p.name}".`);
    } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
    return undefined;
  }

  async exportProject() {
    const p = await this.currentAsync();
    if (!p) return vscode.window.showInformationMessage('TexForge: open a shared project first.');
    const pick = await vscode.window.showQuickPick([
      { label: 'Project sources (.zip)', route: `/api/projects/${p.id}/archive.zip`, file: `${p.name}.zip`, ext: 'zip' },
      { label: 'PDF', route: `/api/projects/${p.id}/build/pdf`, file: `${p.name}.pdf`, ext: 'pdf' },
      { label: 'Build files: pdf, log, aux, bbl... (.zip)', route: `/api/projects/${p.id}/build/outputs.zip`, file: `${p.name}-output.zip`, ext: 'zip' },
    ], { placeHolder: `Download from "${p.name}"` });
    if (!pick) return undefined;
    try {
      const target = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(require('node:os').homedir(), pick.file.replace(/[^\w. -]+/g, '_'))), filters: { [pick.ext.toUpperCase()]: [pick.ext] } });
      if (!target) return undefined;
      await fsp.writeFile(target.fsPath, await this.server.request('GET', pick.route, undefined, { raw: true }));
      vscode.window.showInformationMessage(`TexForge: saved ${target.fsPath}`);
    } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
    return undefined;
  }

  async copyProject() {
    const p = await this.currentAsync();
    if (!p) return vscode.window.showInformationMessage('TexForge: open a shared project first.');
    const name = await vscode.window.showInputBox({ prompt: 'Name for your copy', value: `${p.name} (copy)`, ignoreFocusOut: true });
    if (!name) return undefined;
    try {
      const copy = await this.server.request('POST', `/api/projects/${p.id}/copy`, { name });
      this.addFolder(copy.id, copy.name);
    } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
    return undefined;
  }

  async stopCompile() {
    const p = await this.currentAsync();
    if (!p) return undefined;
    try { await this.server.request('POST', `/api/projects/${p.id}/compile/cancel`, {}); vscode.window.showInformationMessage('TexForge: stop requested.'); } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
    return undefined;
  }

  async clearCache() {
    const p = await this.currentAsync();
    if (!p) return undefined;
    try { await this.server.request('POST', `/api/projects/${p.id}/clear-cache`, {}); vscode.window.showInformationMessage('TexForge: server build cache cleared.'); } catch (e) { vscode.window.showErrorMessage(`TexForge: ${e.message}`); }
    return undefined;
  }

  register(context) {
    context.subscriptions.push(
      vscode.workspace.registerFileSystemProvider(SCHEME, this.fs, { isCaseSensitive: true }),
      this.status,
      vscode.workspace.onDidOpenTextDocument((d) => this.attachDoc(d)),
      vscode.workspace.onDidChangeTextDocument((e) => { if (e.document.uri.scheme === SCHEME) { const p = this.projects.get(e.document.uri.authority); if (p) p.onLocalChange(e); } }),
      vscode.window.onDidChangeTextEditorSelection((e) => { const u = e.textEditor.document.uri; if (u.scheme === SCHEME) { const p = this.projects.get(u.authority); if (p) p.onSelection(e); } }),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateStatus()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.projects.forEach((p) => this.renderPresence(p))),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.updateStatus()),
      vscode.commands.registerCommand('texforge.signIn', () => this.authFlow('login')),
      vscode.commands.registerCommand('texforge.register', () => this.authFlow('register')),
      vscode.commands.registerCommand('texforge.signOut', () => this.signOut()),
      vscode.commands.registerCommand('texforge.openProject', () => this.openProject()),
      vscode.commands.registerCommand('texforge.shareProject', () => this.shareProject()),
      vscode.commands.registerCommand('texforge.showCollaborators', () => this.showCollaborators()),
      vscode.commands.registerCommand('texforge.importToShared', () => this.importToShared()),
      vscode.commands.registerCommand('texforge.importFiles', () => this.importFiles()),
      vscode.commands.registerCommand('texforge.exportProject', () => this.exportProject()),
      vscode.commands.registerCommand('texforge.copyProject', () => this.copyProject()),
      vscode.commands.registerCommand('texforge.stopCompile', () => this.stopCompile()),
      vscode.commands.registerCommand('texforge.clearCache', () => this.clearCache()),
      { dispose: () => this.projects.forEach((p) => p.dispose()) },
    );
    this.attachAll();
  }
}

module.exports = { RemoteManager, SCHEME };
