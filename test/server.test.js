'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createServer } = require('../src/server');
const { Scheduler } = require('../src/server/runner');
const OT = require('../src/core/ot');

const hasLatexmk = spawnSync('latexmk', ['-v']).status === 0;
const hasWebSocket = typeof WebSocket !== 'undefined';
const DOC = '\\documentclass{article}\n\\begin{document}\nHello TexForge\n\\end{document}\n';

async function withServer(overrides, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-srv-'));
  const app = createServer({
    port: 0, host: '127.0.0.1', dataDir: path.join(tmp, 'data'), homeDir: path.join(tmp, 'home'),
    loginAttemptsPerMin: 1000, ...overrides,
  });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  try { await fn(base, app); } finally { await app.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function call(base, method, route, body, token) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* binary or empty */ }
  return { status: res.status, data, res };
}

async function signUp(base, username) {
  const r = await call(base, 'POST', '/api/auth/register', { username, password: 'password123' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  return r.data.token;
}

// ---------------------------------------------------------------- basics
test('server: health, config, templates, static UI and OT script', async () => {
  await withServer({}, async (base) => {
    assert.strictEqual((await call(base, 'GET', '/api/health')).data.ok, true);
    const cfg = (await call(base, 'GET', '/api/config')).data;
    assert.deepStrictEqual(cfg.engines, ['pdflatex', 'xelatex', 'lualatex']);
    assert.strictEqual(cfg.auth, 'on');
    const list = (await call(base, 'GET', '/api/templates')).data;
    assert.ok(list.some((t) => t.id === 'article-basic'));
    assert.strictEqual((await call(base, 'GET', '/api/templates/nope')).status, 404);
    const html = await fetch(`${base}/`);
    assert.strictEqual(html.status, 200);
    assert.match(await html.text(), /TexForge/);
    assert.ok(html.headers.get('content-security-policy'));
    const ot = await fetch(`${base}/ot.js`);
    assert.match(await ot.text(), /TexForgeOT/);
    assert.strictEqual((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 404);
  });
});

// ---------------------------------------------------------------- accounts
test('accounts: first user is admin, login, tokens, closed sign-up', async () => {
  await withServer({ signup: 'open' }, async (base) => {
    assert.strictEqual((await call(base, 'GET', '/api/projects')).status, 401);
    const r1 = await call(base, 'POST', '/api/auth/register', { username: 'alice', password: 'password123' });
    assert.strictEqual(r1.data.user.admin, true);
    assert.match(r1.res.headers.get('set-cookie'), /HttpOnly/);
    assert.strictEqual((await call(base, 'POST', '/api/auth/register', { username: 'alice', password: 'password123' })).status, 409);
    assert.strictEqual((await call(base, 'POST', '/api/auth/register', { username: 'x', password: 'password123' })).status, 400);
    assert.strictEqual((await call(base, 'POST', '/api/auth/register', { username: 'bobby', password: 'short' })).status, 400);
    assert.strictEqual((await call(base, 'POST', '/api/auth/login', { username: 'alice', password: 'wrong-password' })).status, 401);
    const login = await call(base, 'POST', '/api/auth/login', { username: 'ALICE', password: 'password123' });
    assert.strictEqual(login.status, 200);
    assert.strictEqual((await call(base, 'GET', '/api/projects', undefined, login.data.token)).status, 200);
    assert.strictEqual((await call(base, 'GET', '/api/projects', undefined, 'f'.repeat(64))).status, 401);
    await call(base, 'POST', '/api/auth/logout', {}, login.data.token);
    assert.strictEqual((await call(base, 'GET', '/api/projects', undefined, login.data.token)).status, 401);
  });
  await withServer({ signup: 'closed' }, async (base) => {
    assert.strictEqual((await call(base, 'POST', '/api/auth/register', { username: 'first', password: 'password123' })).status, 201);
    assert.strictEqual((await call(base, 'POST', '/api/auth/register', { username: 'second', password: 'password123' })).status, 403);
  });
});

test('accounts: login attempts are throttled', async () => {
  await withServer({ loginAttemptsPerMin: 3 }, async (base) => {
    await signUp(base, 'carol');
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await call(base, 'POST', '/api/auth/login', { username: 'carol', password: 'nope-nope' })).status);
    assert.ok(statuses.includes(429), statuses.join());
  });
});

test('security: cross-site writes and non-JSON bodies are refused', async () => {
  await withServer({}, async (base) => {
    const token = await signUp(base, 'dave');
    const evil = await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, Origin: 'https://evil.example' }, body: '{}' });
    assert.strictEqual(evil.status, 403);
    const form = await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${token}` }, body: 'name=x' });
    assert.strictEqual(form.status, 415);
  });
});

// ---------------------------------------------------------------- projects and sharing
test('projects: create from template, members, roles, share links', async () => {
  await withServer({}, async (base) => {
    const alice = await signUp(base, 'alice');
    const bob = await signUp(base, 'bobby');
    const carol = await signUp(base, 'carol');

    const created = await call(base, 'POST', '/api/projects', { name: 'Paper', template: 'article-basic' }, alice);
    assert.strictEqual(created.status, 201);
    const pid = created.data.id;
    assert.strictEqual(created.data.main, 'main.tex');
    assert.strictEqual(created.data.role, 'owner');

    assert.strictEqual((await call(base, 'GET', `/api/projects/${pid}`, undefined, bob)).status, 404);
    assert.strictEqual((await call(base, 'GET', '/api/projects', undefined, bob)).data.length, 0);

    // viewer
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/members`, { username: 'bobby', role: 'viewer' }, alice)).status, 200);
    const asViewer = await call(base, 'GET', `/api/projects/${pid}`, undefined, bob);
    assert.strictEqual(asViewer.data.role, 'viewer');
    assert.ok(asViewer.data.files.some((f) => f.path === 'main.tex'));
    assert.strictEqual((await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'x.tex', text: 'x' }, bob)).status, 403);
    assert.strictEqual((await call(base, 'DELETE', `/api/projects/${pid}`, undefined, bob)).status, 403);

    // editor via share link
    const link = await call(base, 'POST', `/api/projects/${pid}/share`, { role: 'editor' }, alice);
    const joined = await call(base, 'POST', '/api/share/join', { token: link.data.token }, carol);
    assert.strictEqual(joined.data.role, 'editor');
    assert.strictEqual((await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'notes/n.tex', text: 'hello' }, carol)).status, 200);
    assert.strictEqual((await call(base, 'GET', `/api/projects/${pid}/file?path=notes/n.tex`, undefined, alice)).data.text, 'hello');
    assert.strictEqual((await call(base, 'POST', '/api/share/join', { token: 'f'.repeat(36) }, carol)).status, 404);

    // revoke
    await call(base, 'DELETE', `/api/projects/${pid}/share/${link.data.token}`, undefined, alice);
    assert.strictEqual((await call(base, 'POST', '/api/share/join', { token: link.data.token }, bob)).status, 404);

    // owner only
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/members`, { username: 'carol', role: 'viewer' }, carol)).status, 403);
    assert.strictEqual((await call(base, 'DELETE', `/api/projects/${pid}`, undefined, alice)).status, 200);
    assert.strictEqual((await call(base, 'GET', `/api/projects/${pid}`, undefined, alice)).status, 404);
  });
});

test('files: upload, rename, delete, export and unsafe paths', async () => {
  await withServer({}, async (base) => {
    const t = await signUp(base, 'erin');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'P' }, t)).data.id;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/import`, { files: [{ path: 'img/a.png', base64: png }, { path: 'ch/one.tex', text: 'one' }] }, t)).data.imported, 2);
    assert.strictEqual((await call(base, 'GET', `/api/projects/${pid}/file?path=img/a.png`, undefined, t)).data.base64, png);
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/rename`, { from: 'ch/one.tex', to: 'ch/uno.tex' }, t)).status, 200);
    assert.strictEqual((await call(base, 'GET', `/api/projects/${pid}/file?path=ch/one.tex`, undefined, t)).status, 404);
    const exp = (await call(base, 'GET', `/api/projects/${pid}/export`, undefined, t)).data;
    assert.deepStrictEqual(exp.files.map((f) => f.path).sort(), ['ch/uno.tex', 'img/a.png', 'main.tex']);
    assert.strictEqual((await call(base, 'DELETE', `/api/projects/${pid}/file?path=ch/uno.tex`, undefined, t)).status, 200);
    for (const bad of ['../x.tex', '/etc/passwd', 'a/../../b']) {
      assert.strictEqual((await call(base, 'PUT', `/api/projects/${pid}/file`, { path: bad, text: 'x' }, t)).status, 400, bad);
    }
    // local compiler (no Docker sandbox) refuses latexmkrc because it can execute code
    assert.strictEqual((await call(base, 'PUT', `/api/projects/${pid}/file`, { path: '.latexmkrc', text: 'system("id");' }, t)).status, 400);
  });
});

test('limits are optional: nothing is capped by default, caps apply when configured', async () => {
  await withServer({}, async (base) => {
    const t = await signUp(base, 'frank');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'Big' }, t)).data.id;
    const big = 'x'.repeat(5 * 1024 * 1024);
    assert.strictEqual((await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'big.txt', text: big }, t)).status, 200);
  });
  await withServer({ limits: { maxFiles: 0, maxFileBytes: 1000, maxTotalBytes: 0 } }, async (base) => {
    const t = await signUp(base, 'gina');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'Small' }, t)).data.id;
    assert.strictEqual((await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'big.txt', text: 'x'.repeat(5000) }, t)).status, 400);
  });
});

test('single-user mode: no sign-in needed', async () => {
  await withServer({ auth: 'off' }, async (base) => {
    assert.strictEqual((await call(base, 'GET', '/api/auth/status')).data.user.username, 'local');
    const r = await call(base, 'POST', '/api/projects', { name: 'Mine', template: 'beamer-slides' });
    assert.strictEqual(r.status, 201);
    assert.strictEqual((await call(base, 'GET', '/api/projects')).data.length, 1);
  });
});

// ---------------------------------------------------------------- real-time collaboration
class WsClient {
  constructor(url, token) {
    this.messages = [];
    this.waiters = [];
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => { this.ws.onopen = resolve; this.ws.onerror = () => reject(new Error('ws error')); });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => { if (w.pred(msg)) { w.resolve(msg); return false; } return true; });
    };
    this.token = token;
  }
  send(obj) { this.ws.send(JSON.stringify(obj)); }
  waitFor(pred, ms = 4000) {
    const found = this.messages.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout waiting for message')), ms);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    });
  }
  async start(project) {
    await this.opened;
    this.send({ t: 'auth', token: this.token });
    await this.waitFor((m) => m.t === 'hello' && m.authenticated);
    this.send({ t: 'join', project });
    return this.waitFor((m) => m.t === 'joined');
  }
  close() { this.ws.close(); }
}

test('collab: two users edit one file at the same time and converge; edits are saved', { skip: !hasWebSocket }, async () => {
  await withServer({}, async (base, app) => {
    const alice = await signUp(base, 'alice');
    const bob = await signUp(base, 'bobby');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'Collab', files: [{ path: 'main.tex', text: 'line one\nline two\n' }] }, alice)).data.id;
    await call(base, 'POST', `/api/projects/${pid}/members`, { username: 'bobby', role: 'editor' }, alice);
    const wsUrl = base.replace('http', 'ws') + '/ws';

    const a = new WsClient(wsUrl, alice);
    const b = new WsClient(wsUrl, bob);
    await a.start(pid);
    const joinedB = await b.start(pid);
    assert.strictEqual(joinedB.users.length, 1);
    await a.waitFor((m) => m.t === 'user-joined');

    a.send({ t: 'open', path: 'main.tex' });
    b.send({ t: 'open', path: 'main.tex' });
    const docA = await a.waitFor((m) => m.t === 'doc');
    const docB = await b.waitFor((m) => m.t === 'doc');
    assert.strictEqual(docA.text, 'line one\nline two\n');

    let textA = docA.text;
    let textB = docB.text;
    const clientA = OT.createClient(docA.version, { send: (v, op) => a.send({ t: 'op', path: 'main.tex', version: v, op }), apply: (op) => { textA = OT.apply(textA, op); } });
    const clientB = OT.createClient(docB.version, { send: (v, op) => b.send({ t: 'op', path: 'main.tex', version: v, op }), apply: (op) => { textB = OT.apply(textB, op); } });
    const handle = (client, ref) => (m) => {
      if (m.t === 'ack') client.ack(m.version);
      if (m.t === 'op') client.remote(m.op, m.version);
      void ref;
    };
    a.ws.addEventListener('message', (ev) => handle(clientA)(JSON.parse(ev.data)));
    b.ws.addEventListener('message', (ev) => handle(clientB)(JSON.parse(ev.data)));

    // concurrent edits at the same place
    const opA = [{ i: 'ALICE ', p: 0 }];
    textA = OT.apply(textA, opA); clientA.local(opA);
    const opB = [{ i: 'BOB ', p: 0 }, { i: '!', p: 14 }];
    textB = OT.apply(textB, opB); clientB.local(opB);
    for (let i = 0; i < 100 && (clientA.pending || clientB.pending || textA !== textB); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(textA, textB);
    assert.ok(textA.includes('ALICE') && textA.includes('BOB') && textA.includes('!'));

    // presence reaches the other user
    a.send({ t: 'presence', path: 'main.tex', anchor: 3, head: 3 });
    const pres = await b.waitFor((m) => m.t === 'presence');
    assert.strictEqual(pres.user.username, 'alice');
    assert.ok(pres.user.color);

    // an HTTP write to an open document is merged and broadcast, nothing is lost
    await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'main.tex', text: `${textA}APPENDED\n` }, alice);
    for (let i = 0; i < 100 && !textB.includes('APPENDED'); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(textB.includes('APPENDED') && textA.includes('APPENDED'));

    await app.docs.flushProject(pid);
    const onDisk = fs.readFileSync(path.join(app.projects.filesDir(pid), 'main.tex'), 'utf8');
    assert.strictEqual(onDisk, textA);
    a.close(); b.close();
  });
});

test('collab: viewers cannot edit, strangers cannot join, bad origin is refused', { skip: !hasWebSocket }, async () => {
  await withServer({}, async (base) => {
    const alice = await signUp(base, 'alice');
    const bob = await signUp(base, 'bobby');
    const eve = await signUp(base, 'evelyn');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'P' }, alice)).data.id;
    await call(base, 'POST', `/api/projects/${pid}/members`, { username: 'bobby', role: 'viewer' }, alice);
    const wsUrl = base.replace('http', 'ws') + '/ws';

    const v = new WsClient(wsUrl, bob);
    const joined = await v.start(pid);
    assert.strictEqual(joined.role, 'viewer');
    v.send({ t: 'open', path: 'main.tex' });
    const doc = await v.waitFor((m) => m.t === 'doc');
    v.send({ t: 'op', path: 'main.tex', version: doc.version, op: [{ i: 'x', p: 0 }] });
    assert.match((await v.waitFor((m) => m.t === 'error')).message, /view-only/);
    v.close();

    const stranger = new WsClient(wsUrl, eve);
    await stranger.opened;
    stranger.send({ t: 'auth', token: eve });
    await stranger.waitFor((m) => m.t === 'hello' && m.authenticated);
    stranger.send({ t: 'join', project: pid });
    assert.match((await stranger.waitFor((m) => m.t === 'error')).message, /not found/i);
    stranger.close();

    const anon = new WsClient(wsUrl, 'f'.repeat(64));
    await anon.opened;
    anon.send({ t: 'auth', token: 'f'.repeat(64) });
    await anon.waitFor((m) => m.t === 'auth-failed');

    // browsers from another site cannot hijack a logged-in session
    const res = await fetch(`${base}/ws`, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: 'https://evil.example' } }).catch((e) => e);
    assert.ok(res instanceof Error || res.status !== 101);
  });
});

// ---------------------------------------------------------------- compiling
test('compile: a saved project builds, serves its PDF and reports errors', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base) => {
    const t = await signUp(base, 'hank');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'Doc', files: [{ path: 'main.tex', text: DOC }] }, t)).data.id;
    const ok = await call(base, 'POST', `/api/projects/${pid}/compile`, {}, t);
    assert.strictEqual(ok.data.ok, true, JSON.stringify(ok.data.diagnostics));
    const pdf = await fetch(`${base}${ok.data.pdfUrl}`, { headers: { Authorization: `Bearer ${t}` } });
    assert.strictEqual(pdf.headers.get('content-type'), 'application/pdf');
    assert.strictEqual(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    assert.strictEqual((await fetch(`${base}${ok.data.pdfUrl}`)).status, 401);

    await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'main.tex', text: '\\documentclass{article}\n\\begin{document}\n\\oops\n\\end{document}\n' }, t);
    const bad = await call(base, 'POST', `/api/projects/${pid}/compile`, {}, t);
    assert.strictEqual(bad.data.ok, false);
    const err = bad.data.diagnostics.find((d) => d.severity === 'error');
    assert.strictEqual(err.file, 'main.tex');
    assert.strictEqual(err.line, 3);
    assert.ok(err.hint);
  });
});

test('compile: sub-directories, multi-file projects and stateless compile', { skip: !hasLatexmk }, async () => {
  await withServer({ auth: 'off' }, async (base) => {
    const files = [
      { path: 'thesis/main.tex', text: '\\documentclass{article}\n\\begin{document}\n\\input{part}\n\\end{document}\n' },
      { path: 'thesis/part.tex', text: 'Part one.\n' },
    ];
    const stateless = await call(base, 'POST', '/api/compile', { files });
    assert.strictEqual(stateless.data.ok, true, JSON.stringify(stateless.data.diagnostics));
    assert.strictEqual(stateless.data.main, 'thesis/main.tex');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'T', files })).data.id;
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/compile`, {})).data.ok, true);
  });
});

test('compile (local mode): shell-escape stays off and the sandbox blocks file reads', { skip: !hasLatexmk }, async () => {
  await withServer({ auth: 'off' }, async (base) => {
    const marker = path.join(os.tmpdir(), `tf-pwn-${process.pid}`);
    const evil = `\\documentclass{article}\n\\begin{document}\n\\immediate\\write18{touch ${marker}}\n\\input{/etc/passwd}\n\\end{document}\n`;
    const data = (await call(base, 'POST', '/api/compile', { files: [{ path: 'main.tex', text: evil }], shellEscape: true })).data;
    assert.ok(!fs.existsSync(marker), 'write18 must not run in local mode');
    assert.ok(!/root:/.test(data.log));
  });
});

test('compile (docker mode): runs in a locked-down container with a per-project mount', { skip: !hasLatexmk }, async () => {
  const logFile = path.join(os.tmpdir(), `fake-docker-${process.pid}.log`);
  process.env.FAKE_DOCKER_LOG = logFile;
  try {
    await withServer({ auth: 'off', compiler: 'docker', dockerBin: path.join(__dirname, 'fixtures', 'fake-docker.js'), allowShellEscape: true, allowLatexmkrc: true, compilerImage: 'texforge-compiler:latest', dockerMemory: '2g', dockerCpus: 1.5 }, async (base, app) => {
      const pid = (await call(base, 'POST', '/api/projects', { name: 'D', files: [{ path: 'main.tex', text: DOC }, { path: 'latexmkrc', text: '# custom config\n' }] })).data.id;
      const res = (await call(base, 'POST', `/api/projects/${pid}/compile`, {})).data;
      assert.strictEqual(res.ok, true, JSON.stringify(res.diagnostics));
      const run = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((a) => a[0] === 'run');
      const flag = (name) => run[run.indexOf(name) + 1];
      assert.strictEqual(flag('--network'), 'none');
      assert.strictEqual(flag('--cap-drop'), 'ALL');
      assert.strictEqual(flag('--security-opt'), 'no-new-privileges');
      assert.ok(run.includes('--read-only'));
      assert.strictEqual(flag('--memory'), '2g');
      assert.strictEqual(flag('--cpus'), '1.5');
      assert.strictEqual(flag('--pids-limit'), '4096');
      assert.strictEqual(flag('-v'), `${app.projects.compileDir(pid)}:/work`);
      assert.ok(run.includes('-shell-escape'), 'shell escape is allowed inside the sandbox');
      assert.ok(!run.includes('-norc'), 'latexmkrc is honoured inside the sandbox');
      assert.ok(!run.some((a) => String(a).includes(app.config.dataDir) && String(a) !== `${app.projects.compileDir(pid)}:/work`), 'only this project is mounted');
    });
  } finally { delete process.env.FAKE_DOCKER_LOG; fs.rmSync(logFile, { force: true }); }
});

test('scheduler: bounded concurrency, one running job per user, fair order', async () => {
  const s = new Scheduler(2, 2);
  const order = [];
  const gates = {};
  const job = (user, name) => s.run(user, () => new Promise((resolve) => { order.push(`start ${name}`); gates[name] = () => { order.push(`end ${name}`); resolve(name); }; }));
  const p1 = job('u1', 'a1');
  const p2 = job('u1', 'a2'); // same user: waits even though a slot is free
  const p3 = job('u2', 'b1');
  await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual(order, ['start a1', 'start b1']);
  gates.a1();
  await p1;
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(order.includes('start a2'));
  gates.a2(); gates.b1();
  await Promise.all([p2, p3]);
  await assert.rejects(async () => {
    const t = new Scheduler(1, 1);
    const hold = t.run('x', () => new Promise(() => {}));
    t.run('x', () => Promise.resolve()).catch(() => {});
    await t.run('x', () => Promise.resolve());
    void hold;
  }, /several compiles waiting/);
});

test('wsclient: the Node WebSocket client (used by VS Code) talks to the server, including large messages', async () => {
  const { WebSocketClient } = require('../src/core/wsclient');
  await withServer({}, async (base) => {
    const token = await signUp(base, 'alice');
    const big = 'x'.repeat(200000); // forces the 64-bit length path in both directions
    const pid = (await call(base, 'POST', '/api/projects', { name: 'W', files: [{ path: 'main.tex', text: big }] }, token)).data.id;
    const ws = new WebSocketClient(base.replace('http', 'ws') + '/ws');
    const inbox = [];
    ws.on('message', (m) => inbox.push(JSON.parse(m)));
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    ws.send(JSON.stringify({ t: 'auth', token }));
    ws.send(JSON.stringify({ t: 'join', project: pid }));
    ws.send(JSON.stringify({ t: 'open', path: 'main.tex' }));
    for (let i = 0; i < 100 && !inbox.some((m) => m.t === 'doc'); i += 1) await new Promise((r) => setTimeout(r, 20));
    const doc = inbox.find((m) => m.t === 'doc');
    assert.strictEqual(doc.text.length, 200000);
    ws.send(JSON.stringify({ t: 'op', path: 'main.tex', version: doc.version, op: [{ i: 'y'.repeat(70000), p: 0 }] }));
    for (let i = 0; i < 100 && !inbox.some((m) => m.t === 'ack'); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.ok(inbox.some((m) => m.t === 'ack'));
    ws.close();
  });
});

// ---------------------------------------------------------------- import / export / copy / stop / previews
const { writeZip, readZip } = require('../src/core/zip');
const hasPdftoppm = spawnSync('pdftoppm', ['-v']).status === 0 || spawnSync('pdftoppm', ['-h']).status !== null;

async function rawPost(base, route, buf, token) {
  const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/zip', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: buf });
  return { status: res.status, data: await res.json() };
}

test('import: a .zip becomes a project (template with class files, images, PDFs) and is detected correctly', async () => {
  await withServer({}, async (base, app) => {
    const t = await signUp(base, 'alice');
    const zip = writeZip([
      { path: 'my-template/paper.tex', data: Buffer.from('% !TEX program = xelatex\n\\documentclass{journal}\n\\usepackage{fontspec}\n\\begin{document}x\\end{document}') },
      { path: 'my-template/journal.cls', data: Buffer.from('\\ProvidesClass{journal}') },
      { path: 'my-template/figs/plot.pdf', data: Buffer.from('%PDF-1.4 fake') },
      { path: 'my-template/figs/photo.png', data: Buffer.from([137, 80, 78, 71]) },
      { path: 'my-template/__MACOSX/._x', data: Buffer.from('junk') },
    ]);
    const r = await rawPost(base, '/api/projects/import-zip?name=Journal%20paper', zip, t);
    assert.strictEqual(r.status, 201, JSON.stringify(r.data));
    assert.strictEqual(r.data.name, 'Journal paper');
    assert.strictEqual(r.data.main, 'paper.tex');
    assert.strictEqual(r.data.engine, 'xelatex');
    assert.strictEqual(r.data.imported, 4);
    const files = (await call(base, 'GET', `/api/projects/${r.data.id}/files`, undefined, t)).data.map((f) => f.path);
    assert.deepStrictEqual(files, ['figs/photo.png', 'figs/plot.pdf', 'journal.cls', 'paper.tex']);

    // adding another zip to an existing project merges files
    const more = await rawPost(base, `/api/projects/${r.data.id}/import-zip`, writeZip([{ path: 'refs.bib', data: Buffer.from('@book{a}') }]), t);
    assert.strictEqual(more.data.imported, 1);
    assert.strictEqual((await call(base, 'GET', `/api/projects/${r.data.id}/file?path=refs.bib`, undefined, t)).data.text, '@book{a}');

    // bad input
    assert.strictEqual((await rawPost(base, '/api/projects/import-zip', Buffer.from('nope'), t)).status, 400);
    assert.strictEqual((await rawPost(base, '/api/projects/import-zip', zip)).status, 401);
    // a viewer cannot import into someone else's project
    const bob = await signUp(base, 'bobby');
    await call(base, 'POST', `/api/projects/${r.data.id}/members`, { username: 'bobby', role: 'viewer' }, t);
    assert.strictEqual((await rawPost(base, `/api/projects/${r.data.id}/import-zip`, zip, bob)).status, 403);
  });
});

test('export: sources as .zip (with live edits) and copy project', async () => {
  await withServer({}, async (base, app) => {
    const t = await signUp(base, 'alice');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'Thesis', files: [{ path: 'main.tex', text: 'v1' }, { path: 'img/a.png', base64: Buffer.from([1, 2, 3]).toString('base64') }] }, t)).data.id;
    // a live (not yet saved) edit must be in the export
    await app.docs.open(pid, 'main.tex');
    await app.docs.replaceText(pid, 'main.tex', 'v2 live');
    const res = await fetch(`${base}/api/projects/${pid}/archive.zip`, { headers: { Authorization: `Bearer ${t}` } });
    assert.strictEqual(res.headers.get('content-type'), 'application/zip');
    assert.match(res.headers.get('content-disposition'), /Thesis\.zip/);
    const entries = readZip(Buffer.from(await res.arrayBuffer()));
    assert.strictEqual(entries.find((e) => e.name === 'main.tex').data.toString(), 'v2 live');
    assert.deepStrictEqual([...entries.find((e) => e.name === 'img/a.png').data], [1, 2, 3]);
    assert.strictEqual((await fetch(`${base}/api/projects/${pid}/archive.zip`)).status, 401);

    // anyone with view access can copy (this is how a shared project becomes someone's own template)
    const bob = await signUp(base, 'bobby');
    await call(base, 'POST', `/api/projects/${pid}/members`, { username: 'bobby', role: 'viewer' }, t);
    const copy = await call(base, 'POST', `/api/projects/${pid}/copy`, { name: 'My copy' }, bob);
    assert.strictEqual(copy.status, 201);
    assert.strictEqual(copy.data.role, 'owner');
    assert.strictEqual((await call(base, 'GET', `/api/projects/${copy.data.id}/file?path=main.tex`, undefined, bob)).data.text, 'v2 live');
    assert.strictEqual((await call(base, 'PUT', `/api/projects/${copy.data.id}/file`, { path: 'main.tex', text: 'changed in copy' }, bob)).status, 200);
    assert.strictEqual((await call(base, 'GET', `/api/projects/${pid}/file?path=main.tex`, undefined, t)).data.text, 'v2 live');
  });
});

test('outputs, clear cache, page previews and stopping a compile', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base, app) => {
    const t = await signUp(base, 'alice');
    const pid = (await call(base, 'POST', '/api/projects', { name: 'Doc', files: [{ path: 'main.tex', text: DOC }] }, t)).data.id;
    assert.strictEqual((await fetch(`${base}/api/projects/${pid}/build/outputs.zip`, { headers: { Authorization: `Bearer ${t}` } })).status, 404);
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/compile`, {}, t)).data.ok, true);

    const out = await fetch(`${base}/api/projects/${pid}/build/outputs.zip`, { headers: { Authorization: `Bearer ${t}` } });
    const names = readZip(Buffer.from(await out.arrayBuffer())).map((e) => e.name).sort();
    assert.ok(names.includes('main.pdf') && names.includes('main.log') && names.includes('main.aux'), names.join());

    if (hasPdftoppm) {
      const pages = await fetch(`${base}/api/projects/${pid}/build/pages`, { headers: { Authorization: `Bearer ${t}` } });
      const info = await pages.json();
      assert.strictEqual(info.count, 1);
      const png = await fetch(`${base}/api/projects/${pid}/build/page/1.png`, { headers: { Authorization: `Bearer ${t}` } });
      assert.strictEqual(png.headers.get('content-type'), 'image/png');
      assert.deepStrictEqual([...Buffer.from(await png.arrayBuffer()).subarray(1, 4)], [80, 78, 71]);
      assert.strictEqual((await fetch(`${base}/api/projects/${pid}/build/page/9.png`, { headers: { Authorization: `Bearer ${t}` } })).status, 404);
    }

    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/clear-cache`, {}, t)).status, 200);
    assert.strictEqual((await fetch(`${base}/api/projects/${pid}/build/pdf`, { headers: { Authorization: `Bearer ${t}` } })).status, 404);
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/compile`, {}, t)).data.ok, true, 'compiles again after clearing the cache');

    // an endless document can be stopped
    await call(base, 'PUT', `/api/projects/${pid}/file`, { path: 'main.tex', text: '\\documentclass{article}\\begin{document}\\def\\a{\\a}\\a\\end{document}' }, t);
    const started = Date.now();
    const pending = call(base, 'POST', `/api/projects/${pid}/compile`, {}, t);
    for (let i = 0; i < 100 && !app.runner.isRunning(pid); i += 1) await new Promise((r) => setTimeout(r, 30));
    assert.ok(app.runner.isRunning(pid));
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/compile`, {}, t)).status, 409, 'a second compile of the same project is refused');
    assert.strictEqual((await call(base, 'POST', `/api/projects/${pid}/compile/cancel`, {}, t)).data.stopped, true);
    const result = (await pending).data;
    assert.strictEqual(result.cancelled, true);
    assert.strictEqual(result.ok, false);
    assert.ok(Date.now() - started < 20000);
    assert.match(result.diagnostics[0].message, /stopped/i);
  });
});
