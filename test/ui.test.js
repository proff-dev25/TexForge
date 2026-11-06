'use strict';

// Drives public/app.js against a real TexForge server using a small fake browser (DOM, fetch with cookies,
// WebSocket and a minimal CodeMirror). It catches wiring mistakes in the UI without needing a real browser.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createServer } = require('../src/server');
const OT = require('../src/core/ot');

const hasWebSocket = typeof WebSocket !== 'undefined';

function makeEl(id) {
  const e = {
    id, children: [], listeners: {}, dataset: {}, style: {}, hidden: false, value: '', textContent: '', className: '', open: false, childElementCount: 0,
    classList: { toggle() {}, add() {}, remove() {} },
    append(...c) { this.children.push(...c); this.childElementCount = this.children.length; },
    appendChild(c) { this.children.push(c); this.childElementCount = this.children.length; return c; },
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
    removeAttribute() {}, setAttribute() {}, click() {}, remove() {}, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; }, closest() { return makeEl('x'); },
    getBoundingClientRect() { return { bottom: 0, left: 0 }; },
    get firstChild() { return this.children[0] || makeEl('c'); },
    get options() { return this.children; },
    fire(type, ev = {}) { (this.listeners[type] || []).forEach((f) => f({ target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...ev })); },
  };
  Object.defineProperty(e, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; if (v === '') { this.children = []; this.childElementCount = 0; } } });
  return e;
}

function makeDoc(text) {
  const doc = { text, handlers: [], marks: [] };
  doc.getValue = () => doc.text;
  doc.on = (t, f) => { if (t === 'change') doc.handlers.push(f); };
  doc.posFromIndex = (i) => { const before = doc.text.slice(0, i).split('\n'); return { line: before.length - 1, ch: before[before.length - 1].length }; };
  doc.indexFromPos = (p) => { const lines = doc.text.split('\n'); let n = 0; for (let l = 0; l < p.line; l += 1) n += lines[l].length + 1; return n + p.ch; };
  doc.replaceRange = (insert, from, to, origin) => {
    const a = doc.indexFromPos(from); const b = doc.indexFromPos(to || from);
    const removed = doc.text.slice(a, b);
    doc.text = doc.text.slice(0, a) + insert + doc.text.slice(b);
    doc.handlers.forEach((h) => h(doc, { from, to: to || from, text: insert.split('\n'), removed: removed.split('\n'), origin }));
  };
  doc.setBookmark = () => ({ clear() {} });
  doc.getCursor = () => ({ line: 0, ch: 0 });
  return doc;
}

async function bootBrowser(base) {
  const els = new Proxy({}, { get(t, k) { if (typeof k !== 'string') return undefined; return t[k] || (t[k] = makeEl(k)); } });
  const jar = {};
  const windowHandlers = {};
  const authButtons = [Object.assign(makeEl('tabLogin'), { dataset: { auth: 'login' } }), Object.assign(makeEl('registerTab'), { dataset: { auth: 'register' } })];
  els.registerTab = authButtons[1];
  const head = { appendChild(node) { setTimeout(() => node.onerror && node.onerror(), 0); } };
  const document = {
    getElementById: (id) => els[id],
    createElement: (t) => makeEl(t), querySelectorAll: (sel) => (sel === '[data-auth]' ? authButtons : []), addEventListener() {}, head, body: Object.assign(makeEl('body'), { classList: { add() {}, remove() {} } }),
  };
  const host = base.replace('http://', '');
  const fakeFetch = async (url, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (Object.keys(jar).length) headers.Cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(base + url, { ...opts, headers });
    const set = res.headers.get('set-cookie');
    if (set) { const [kv] = set.split(';'); const [k, v] = kv.split('='); if (v) jar[k] = v; else delete jar[k]; }
    return res;
  };
  let editorRef = null;
  const CodeMirror = Object.assign((hostEl, opts) => {
    let current = makeDoc('');
    const ed = { opts, on() {}, swapDoc: (d) => { current = d; }, getDoc: () => current, setOption() {}, refresh() {}, focus() {}, setCursor() {}, operation: (fn) => fn(), fake: false };
    editorRef = ed;
    return ed;
  }, { Doc: (text) => makeDoc(text) });
  let hashValue = '';
  const location = { protocol: 'http:', host, origin: base, get hash() { return hashValue; }, set hash(v) { hashValue = v ? (v.startsWith('#') ? v : `#${v}`) : ''; setTimeout(() => (windowHandlers.hashchange || []).forEach((f) => f()), 0); } };
  const sandbox = {
    window: { TexForgeOT: OT, CodeMirror, matchMedia: () => ({ matches: false }), addEventListener(t, f) { (windowHandlers[t] = windowHandlers[t] || []).push(f); } },
    document, location, fetch: fakeFetch, WebSocket: class extends WebSocket { constructor(u) { super(u, { headers: Object.keys(jar).length ? { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } : {} }); } },
    localStorage: { getItem() { return ''; }, setItem() {} }, navigator: {}, TextDecoder, TextEncoder, btoa, atob, Blob, URL, setTimeout, clearTimeout, console,
    confirm: () => true, prompt: () => 'x', Uint8Array, Date, Promise, Map, Set, Array, JSON, Math, String, Number, RegExp, Error, Object,
  };
  sandbox.window.window = sandbox.window;
  sandbox.window.location = location;
  Object.assign(sandbox, { CodeMirror });
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), sandbox);
  return { els, location, sandbox, editor: () => editorRef, jar };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return; await wait(25); } throw new Error('condition not met'); }

test('UI: sign up, create a project, edit live and see a collaborator edit', { skip: !hasWebSocket }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ui-'));
  const app = createServer({ port: 0, host: '127.0.0.1', dataDir: path.join(tmp, 'data'), homeDir: path.join(tmp, 'home'), loginAttemptsPerMin: 1000 });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  let b = null;
  try {
    b = await bootBrowser(base);
    await until(() => b.els.authView && b.els.authView.hidden === false && b.els.dashView.hidden === true);

    // create an account through the sign-up form
    b.els.registerTab.fire('click');
    assert.strictEqual(b.els.authSubmit.textContent, 'Create account');
    b.els.authUser.value = 'alice'; b.els.authPass.value = 'password123';
    b.els.authSubmit.fire('click');
    await until(() => b.els.dashView.hidden === false && b.els.authView.hidden === true);
    assert.strictEqual(b.els.userBadge.textContent, 'alice');

    // new project from the dialog
    b.els.newName.value = 'My thesis';
    b.els.newBlank.fire('click');
    await until(() => b.location.hash.startsWith('#/p/'));
    const pid = b.location.hash.slice(4);
    await until(() => b.els.editorView.hidden === false);
    await until(() => b.els.connState.textContent === 'Connected');
    assert.strictEqual(b.els.projectTitle.textContent, 'My thesis');
    assert.strictEqual(b.els.roleBadge.textContent, 'owner');

    // the main file opens as a live document
    await until(() => b.editor() && b.editor().getDoc().getValue().includes('Hello, TexForge!'));
    const doc = b.editor().getDoc();

    // a local edit reaches the server
    doc.replaceRange('% edited by alice\n', { line: 0, ch: 0 }, null, 'input');
    await until(() => (app.docs.textIfOpen(pid, 'main.tex') || '').startsWith('% edited by alice'));
    await until(() => b.els.saveState.textContent === 'all changes saved');

    // a collaborator joins through a share link and edits at the same time
    const bobReg = await (await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'bobby', password: 'password123' }) })).json();
    const aliceToken = await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'alice', password: 'password123' }) })).json();
    const link = await (await fetch(`${base}/api/projects/${pid}/share`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken.token}` }, body: JSON.stringify({ role: 'editor' }) })).json();
    await fetch(`${base}/api/share/join`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobReg.token}` }, body: JSON.stringify({ token: link.token }) });

    const ws = new WebSocket(`ws://${base.replace('http://', '')}/ws`);
    const inbox = [];
    ws.onmessage = (ev) => inbox.push(JSON.parse(ev.data));
    await new Promise((r) => { ws.onopen = r; });
    ws.send(JSON.stringify({ t: 'auth', token: bobReg.token }));
    await until(() => inbox.some((m) => m.t === 'hello' && m.authenticated));
    ws.send(JSON.stringify({ t: 'join', project: pid }));
    await until(() => inbox.some((m) => m.t === 'joined'));
    ws.send(JSON.stringify({ t: 'open', path: 'main.tex' }));
    await until(() => inbox.some((m) => m.t === 'doc'));
    const bobDoc = inbox.find((m) => m.t === 'doc');
    assert.ok(bobDoc.text.startsWith('% edited by alice'));
    await until(() => b.els.presence.children.length >= 1); // alice sees bob arrive
    ws.send(JSON.stringify({ t: 'op', path: 'main.tex', version: bobDoc.version, op: [{ i: 'BOB WAS HERE\n', p: 0 }] }));
    await until(() => doc.getValue().startsWith('BOB WAS HERE'));
    assert.ok(doc.getValue().includes('% edited by alice'));

    // the dashboard lists the project and the tree refresh works after an upload by someone else
    await fetch(`${base}/api/projects/${pid}/file`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobReg.token}` }, body: JSON.stringify({ path: 'extra/notes.tex', text: 'hi' }) });
    await until(() => b.els.fileList.children.length === 2);
    ws.close();
  } finally {
    if (b) { b.location.hash = ''; await wait(300); } // leave the project so the UI stops reconnecting
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
