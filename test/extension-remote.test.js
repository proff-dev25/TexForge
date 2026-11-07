'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const { createServer } = require('../src/server');
const { WebSocketClient } = require('../src/core/wsclient');
const { createFake } = require('./helpers/fake-vscode');

const hasLatexmk = spawnSync('latexmk', ['-v']).status === 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return; await wait(25); } throw new Error('condition not met'); }

async function post(base, route, body, token) {
  const res = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return res.json();
}

test('VS Code shared project: file system, live editing both ways, presence, permissions, compile', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-vsc-'));
  const app = createServer({ port: 0, host: '127.0.0.1', dataDir: path.join(tmp, 'data'), homeDir: path.join(tmp, 'home'), loginAttemptsPerMin: 1000 });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  const original = Module._load;
  let remoteMgr = null;
  try {
    const alice = (await post(base, '/api/auth/register', { username: 'alice', password: 'password123' })).token;
    const bob = (await post(base, '/api/auth/register', { username: 'bobby', password: 'password123' })).token;
    const viewer = (await post(base, '/api/auth/register', { username: 'viewer', password: 'password123' })).token;
    const doc0 = '\\documentclass{article}\n\\begin{document}\nhello world\n\\end{document}\n';
    const proj = await post(base, '/api/projects', { name: 'Shared', files: [{ path: 'main.tex', text: doc0 }, { path: 'img/logo.png', base64: Buffer.from([1, 2, 3]).toString('base64') }] }, alice);
    const pid = proj.id;
    await post(base, `/api/projects/${pid}/members`, { username: 'bobby', role: 'editor' }, alice);
    await post(base, `/api/projects/${pid}/members`, { username: 'viewer', role: 'viewer' }, alice);

    const fake = createFake({ settings: { serverUrl: base }, secrets: { [`texforge.token:${base}`]: alice } });
    Module._load = function patched(request, ...rest) { return request === 'vscode' ? fake.vscode : original.call(this, request, ...rest); };
    const { RemoteManager } = require('../extension/remote');
    remoteMgr = new RemoteManager(fake.context, { openPdf: async () => {}, log() {} });
    remoteMgr.register(fake.context);
    const fsp = fake.state.provider;
    const uri = (rel) => fake.vscode.Uri.parse(`texforge://${pid}/${rel}`);

    // ---- file system provider
    assert.strictEqual((await fsp.stat(uri(''))).type, 2);
    assert.strictEqual((await fsp.stat(uri('main.tex'))).type, 1);
    assert.strictEqual((await fsp.stat(uri('img'))).type, 2);
    await assert.rejects(() => fsp.stat(uri('nope.tex')), /FileNotFound/);
    assert.deepStrictEqual((await fsp.readDirectory(uri(''))).map(([n]) => n).sort(), ['img', 'main.tex']);
    assert.strictEqual(Buffer.from(await fsp.readFile(uri('main.tex'))).toString(), doc0);
    assert.deepStrictEqual([...await fsp.readFile(uri('img/logo.png'))], [1, 2, 3]);

    // ---- opening a document starts live editing
    const doc = fake.openDocument(uri('main.tex'), doc0);
    const project = remoteMgr.projects.get(pid);
    await until(() => project.sessions.has('main.tex'));
    await until(() => project.joined);

    // typing in VS Code reaches the server
    fake.type(doc, doc0.indexOf('hello'), 'ALICE says ');
    await until(() => (app.docs.textIfOpen(pid, 'main.tex') || '').includes('ALICE says hello world'));

    // a browser/other user (raw websocket) edits at the same time
    const ws = new WebSocketClient(`${base.replace('http', 'ws')}/ws`);
    const inbox = [];
    ws.on('message', (m) => inbox.push(JSON.parse(m)));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ t: 'auth', token: bob }));
    ws.send(JSON.stringify({ t: 'join', project: pid }));
    ws.send(JSON.stringify({ t: 'open', path: 'main.tex' }));
    await until(() => inbox.some((m) => m.t === 'doc'));
    const bobDoc = inbox.find((m) => m.t === 'doc');
    assert.ok(bobDoc.text.includes('ALICE says hello world'));
    ws.send(JSON.stringify({ t: 'op', path: 'main.tex', version: bobDoc.version, op: [{ i: 'BOB: ', p: bobDoc.text.indexOf('hello') }] }));
    await until(() => doc.getText().includes('BOB: hello'));

    // concurrent typing from both sides converges
    const OT = require('../src/core/ot');
    let bobText = OT.apply(bobDoc.text, [{ i: 'BOB: ', p: bobDoc.text.indexOf('hello') }]);
    let bobVersion = bobDoc.version + 1;
    let inflight = false;
    ws.on('message', (m) => {
      const msg = JSON.parse(m);
      if (msg.t === 'ack') { bobVersion = msg.version; inflight = false; }
      if (msg.t === 'op') { bobText = OT.apply(bobText, msg.op); bobVersion = msg.version; }
    });
    // Bob sends one op while Alice types two edits without waiting
    inflight = true;
    ws.send(JSON.stringify({ t: 'op', path: 'main.tex', version: bobVersion, op: [{ i: '[bob-end]', p: bobText.length }] }));
    bobText += '[bob-end]';
    fake.type(doc, 0, '% top\n');
    fake.type(doc, doc.getText().indexOf('world'), 'big ');
    await until(() => !inflight);
    await until(() => (app.docs.textIfOpen(pid, 'main.tex') || '') === doc.getText(), 6000);
    const serverText = app.docs.textIfOpen(pid, 'main.tex');
    assert.strictEqual(doc.getText(), serverText);
    assert.ok(serverText.includes('% top') && serverText.includes('big world') && serverText.includes('[bob-end]') && serverText.includes('BOB: ') && serverText.includes('ALICE says'));

    // deleting text works too
    const at = doc.getText().indexOf('% top\n');
    fake.type(doc, at, '', 6);
    await until(() => !(app.docs.textIfOpen(pid, 'main.tex') || '').includes('% top'));

    // ---- presence from the other user is rendered
    fake.select(doc, 5);
    ws.send(JSON.stringify({ t: 'presence', path: 'main.tex', anchor: 3, head: 8 }));
    await until(() => fake.state.decorations.some((d) => d.opts.length && d.opts[0].renderOptions.after.contentText.includes('bobby')));

    // ---- saving a live document does not overwrite anything
    const before = app.docs.textIfOpen(pid, 'main.tex');
    await fsp.writeFile(uri('main.tex'), Buffer.from('STALE CONTENT'));
    assert.strictEqual(app.docs.textIfOpen(pid, 'main.tex'), before);

    // ---- other file operations
    await fsp.writeFile(uri('chapters/one.tex'), Buffer.from('chapter one'));
    assert.strictEqual((await app.projects.readFile(pid, 'chapters/one.tex')).toString(), 'chapter one');
    await fsp.rename(uri('chapters/one.tex'), uri('chapters/uno.tex'));
    assert.ok(await app.projects.exists(pid, 'chapters/uno.tex'));
    await fsp.delete(uri('chapters/uno.tex'));
    assert.ok(!(await app.projects.exists(pid, 'chapters/uno.tex')));

    // ---- a view-only user cannot write
    const fake2 = createFake({ settings: { serverUrl: base }, secrets: { [`texforge.token:${base}`]: viewer } });
    Module._load = function patched(request, ...rest) { return request === 'vscode' ? fake2.vscode : original.call(this, request, ...rest); };
    delete require.cache[require.resolve('../extension/remote')];
    const mgr2 = new (require('../extension/remote').RemoteManager)(fake2.context, { openPdf: async () => {}, log() {} });
    mgr2.register(fake2.context);
    await assert.rejects(() => fake2.state.provider.writeFile(fake2.vscode.Uri.parse(`texforge://${pid}/x.tex`), Buffer.from('x')), /view-only/);
    assert.strictEqual(Buffer.from(await fake2.state.provider.readFile(fake2.vscode.Uri.parse(`texforge://${pid}/main.tex`))).toString().includes('hello'), true);
    mgr2.projects.forEach((p) => p.dispose());

    // ---- compiling the shared project from VS Code
    if (hasLatexmk) {
      Module._load = function patched(request, ...rest) { return request === 'vscode' ? fake.vscode : original.call(this, request, ...rest); };
      const result = await remoteMgr.compile(project);
      assert.strictEqual(result.hasPdf, true, JSON.stringify(result.diagnostics));
      assert.strictEqual(fs.readFileSync(result.pdfPath).subarray(0, 4).toString(), '%PDF');
    }
    ws.close();
  } finally {
    Module._load = original;
    if (remoteMgr) remoteMgr.projects.forEach((p) => p.dispose());
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('VS Code: upload a folder/zip as a shared project, add files, export, copy, stop, clear cache, built-in PDF preview', async () => {
  const { writeZip, readZip } = require('../src/core/zip');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-vsc2-'));
  const app = createServer({ port: 0, host: '127.0.0.1', dataDir: path.join(tmp, 'data'), homeDir: path.join(tmp, 'home'), loginAttemptsPerMin: 1000 });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  const original = Module._load;
  let mgr = null;
  try {
    const token = (await post(base, '/api/auth/register', { username: 'alice', password: 'password123' })).token;
    const fake = createFake({ settings: { serverUrl: base }, secrets: { [`texforge.token:${base}`]: token } });
    Module._load = function patched(request, ...rest) { return request === 'vscode' ? fake.vscode : original.call(this, request, ...rest); };
    delete require.cache[require.resolve('../extension/remote')];
    const { RemoteManager } = require('../extension/remote');
    mgr = new RemoteManager(fake.context, { openPdf: async () => {}, log() {} });
    mgr.register(fake.context);
    for (const id of ['importToShared', 'importFiles', 'exportProject', 'copyProject', 'stopCompile', 'clearCache']) assert.ok(fake.state.commands[`texforge.${id}`], id);

    // --- upload a local folder (a customised template) as a shared project
    const dir = path.join(tmp, 'my-template');
    fs.mkdirSync(path.join(dir, 'figs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nHello from a custom template\n\\end{document}\n');
    fs.writeFileSync(path.join(dir, 'custom.cls'), '% class');
    fs.writeFileSync(path.join(dir, 'figs', 'a.png'), Buffer.from([137, 80, 78, 71]));
    fake.state.openDialog = [fake.vscode.Uri.file(dir)];
    fake.state.inputs = ['Custom template project'];
    await fake.state.commands['texforge.importToShared']();
    const created = (await (await fetch(`${base}/api/projects`, { headers: { Authorization: `Bearer ${token}` } })).json())[0];
    assert.strictEqual(created.name, 'Custom template project');
    assert.strictEqual(created.main, 'main.tex');
    assert.deepStrictEqual((await app.projects.listFiles(created.id)).map((f) => f.path), ['custom.cls', 'figs/a.png', 'main.tex']);
    const folder = fake.vscode.workspace.workspaceFolders.find((f) => f.uri.scheme === 'texforge');
    assert.strictEqual(folder.uri.authority, created.id, 'the project is opened as a workspace folder');

    // --- a .zip upload (template from a journal)
    const zipPath = path.join(tmp, 'thesis.zip');
    fs.writeFileSync(zipPath, writeZip([{ path: 'thesis/main.tex', data: Buffer.from('\\documentclass{book}') }, { path: 'thesis/refs.bib', data: Buffer.from('@book{a}') }]));
    fake.state.openDialog = [fake.vscode.Uri.file(zipPath)];
    fake.state.inputs = ['From zip'];
    await fake.state.commands['texforge.importToShared']();
    const list = await (await fetch(`${base}/api/projects`, { headers: { Authorization: `Bearer ${token}` } })).json();
    assert.ok(list.find((p) => p.name === 'From zip'));

    // --- add loose files (an image, a PDF figure, a .bib) to the current project
    const pdfAsset = path.join(tmp, 'figure.pdf'); fs.writeFileSync(pdfAsset, '%PDF-1.4 fake');
    const bib = path.join(tmp, 'refs.bib'); fs.writeFileSync(bib, '@book{x}');
    fake.state.openDialog = [fake.vscode.Uri.file(pdfAsset), fake.vscode.Uri.file(bib)];
    await fake.state.commands['texforge.importFiles']();
    assert.deepStrictEqual((await app.projects.listFiles(created.id)).map((f) => f.path).sort(), ['custom.cls', 'figs/a.png', 'figure.pdf', 'main.tex', 'refs.bib']);

    // --- export sources
    const out = path.join(tmp, 'export.zip');
    fake.state.picks = ['Project sources (.zip)'];
    fake.state.saveDialog = fake.vscode.Uri.file(out);
    await fake.state.commands['texforge.exportProject']();
    assert.deepStrictEqual(readZip(fs.readFileSync(out)).map((e) => e.name).sort(), ['custom.cls', 'figs/a.png', 'figure.pdf', 'main.tex', 'refs.bib']);

    // --- copy, clear cache, stop
    fake.state.inputs = ['My own copy'];
    await fake.state.commands['texforge.copyProject']();
    assert.ok((await (await fetch(`${base}/api/projects`, { headers: { Authorization: `Bearer ${token}` } })).json()).find((p) => p.name === 'My own copy'));
    await fake.state.commands['texforge.clearCache']();
    await fake.state.commands['texforge.stopCompile']();

    // --- built-in PDF preview
    if (hasLatexmk && spawnSync('pdftoppm', ['-v']).status !== null) {
      const project = await mgr.project(created.id);
      const result = await mgr.compile(project);
      assert.strictEqual(result.hasPdf, true, JSON.stringify(result.diagnostics));
      assert.strictEqual(await mgr.showPreview(project), true);
      const panel = fake.state.panels[0];
      assert.match(panel.webview.html, /Content-Security-Policy/);
      assert.strictEqual(panel.posted[0].type, 'reset');
      assert.strictEqual(panel.posted[0].count, 1);
      const page = panel.posted.find((m) => m.type === 'page');
      assert.deepStrictEqual([...Buffer.from(page.data, 'base64').subarray(1, 4)], [80, 78, 71]);
      await mgr.showPreview(project); // second compile re-uses the same panel
      assert.strictEqual(fake.state.panels.length, 1);
    }
  } finally {
    Module._load = original;
    if (mgr) mgr.projects.forEach((p) => p.dispose());
    await app.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
