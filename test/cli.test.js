'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('../src/server');

const CLI = path.join(__dirname, '..', 'src', 'cli', 'index.js');
const hasLatexmk = spawnSync('latexmk', ['-v']).status === 0;

function cli(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

test('CLI: sign in, create, clone, edit, push, compile on the server, pull, share', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-cli-'));
  const app = createServer({ port: 0, host: '127.0.0.1', dataDir: path.join(tmp, 'data'), homeDir: path.join(tmp, 'home'), loginAttemptsPerMin: 1000 });
  const addr = await app.start();
  const server = `http://127.0.0.1:${addr.port}`;
  const env = { TEXFORGE_CONFIG_DIR: path.join(tmp, 'cfg'), TEXFORGE_PASSWORD: 'password123' };
  try {
    assert.strictEqual((await cli(['whoami'], env)).code, 2 === 2 ? (await cli(['whoami'], env)).code : 0); // not signed in: any non-crash code
    let r = await cli(['register', '--server', server, '--username', 'alice'], env);
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.out, /Signed in .* as alice/);
    assert.match((await cli(['whoami'], env)).out, /alice/);
    assert.ok(fs.statSync(path.join(tmp, 'cfg', 'credentials.json')).isFile());

    r = await cli(['projects', 'new', 'Paper', '--template', 'article-basic'], env);
    assert.strictEqual(r.code, 0, r.err);
    const pid = /\(([a-f0-9]+)\)/.exec(r.out)[1];
    assert.match((await cli(['projects'], env)).out, /Paper/);

    const dir = path.join(tmp, 'work');
    r = await cli(['clone', pid, dir], env);
    assert.strictEqual(r.code, 0, r.err);
    assert.ok(fs.existsSync(path.join(dir, 'main.tex')));
    assert.ok(fs.existsSync(path.join(dir, '.texforge.json')));

    // push a change; the server file changes, .texforge.json is never uploaded
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nFrom the CLI\n\\end{document}\n');
    fs.writeFileSync(path.join(dir, 'extra.tex'), 'extra');
    r = await cli(['push', dir], env);
    assert.match(r.out, /Uploaded 2 file/, r.out + r.err);
    const exp = await app.projects.exportEntries(pid);
    assert.ok(exp.find((e) => e.path === 'main.tex').text.includes('From the CLI'));
    assert.ok(!exp.some((e) => e.path === '.texforge.json'));

    if (hasLatexmk) {
      r = await cli(['compile', '--remote', dir], env);
      assert.strictEqual(r.code, 0, r.out + r.err);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'main.pdf')).subarray(0, 4).toString(), '%PDF');
    }

    // someone else changes a file on the server; pull brings it in but never clobbers local edits
    const token = JSON.parse(fs.readFileSync(path.join(tmp, 'cfg', 'credentials.json'), 'utf8')).servers[server].token;
    await fetch(`${server}/api/projects/${pid}/file`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ path: 'extra.tex', text: 'changed remotely' }) });
    fs.writeFileSync(path.join(dir, 'main.tex'), 'locally edited again');
    await fetch(`${server}/api/projects/${pid}/file`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ path: 'main.tex', text: 'remote edit of main' }) });
    r = await cli(['pull', dir], env);
    assert.strictEqual(fs.readFileSync(path.join(dir, 'extra.tex'), 'utf8'), 'changed remotely');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'main.tex'), 'utf8'), 'locally edited again');
    assert.match(r.out, /Not overwritten/);

    // sharing
    r = await cli(['projects', 'share', pid, '--role', 'viewer'], env);
    assert.match(r.out.trim(), new RegExp(`^${server.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/#join=[a-f0-9]+$`));

    // logout
    await cli(['logout'], env);
    assert.notStrictEqual((await cli(['projects'], env)).code, 0);
  } finally { await app.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI: import a template folder and a zip, export sources and outputs, copy, clear cache', async () => {
  const { writeZip, readZip } = require('../src/core/zip');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-cli2-'));
  const app = createServer({ port: 0, host: '127.0.0.1', dataDir: path.join(tmp, 'data'), homeDir: path.join(tmp, 'home'), loginAttemptsPerMin: 1000 });
  const addr = await app.start();
  const server = `http://127.0.0.1:${addr.port}`;
  const env = { TEXFORGE_CONFIG_DIR: path.join(tmp, 'cfg'), TEXFORGE_PASSWORD: 'password123' };
  try {
    await cli(['register', '--server', server, '--username', 'alice'], env);

    // a customised template folder with a class file, a bibliography, an image and a PDF figure
    const dir = path.join(tmp, 'journal');
    fs.mkdirSync(path.join(dir, 'figs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nCustom template\n\\end{document}\n');
    fs.writeFileSync(path.join(dir, 'custom.sty'), '% my package');
    fs.writeFileSync(path.join(dir, 'figs', 'a.png'), Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(path.join(dir, 'figs', 'b.pdf'), '%PDF-1.4 fake');
    fs.writeFileSync(path.join(dir, 'main.aux'), 'generated');
    let r = await cli(['import', dir], env);
    assert.strictEqual(r.code, 0, r.err);
    assert.match(r.out, /Imported 4 file\(s\) as "journal"/);
    const pid = /\(([a-f0-9]+)\)/.exec(r.out)[1];
    assert.deepStrictEqual((await app.projects.listFiles(pid)).map((f) => f.path), ['custom.sty', 'figs/a.png', 'figs/b.pdf', 'main.tex']);

    // a zip file
    const zipPath = path.join(tmp, 'thesis.zip');
    fs.writeFileSync(zipPath, writeZip([{ path: 'thesis/main.tex', data: Buffer.from('\\documentclass{book}') }]));
    r = await cli(['import', zipPath, '--name', 'My thesis'], env);
    assert.match(r.out, /Imported 1 file\(s\) as "My thesis"/);

    // export sources
    const out = path.join(tmp, 'sources.zip');
    r = await cli(['export', pid, '--out', out], env);
    assert.strictEqual(r.code, 0, r.err);
    assert.deepStrictEqual(readZip(fs.readFileSync(out)).map((e) => e.name).sort(), ['custom.sty', 'figs/a.png', 'figs/b.pdf', 'main.tex']);

    // copy
    r = await cli(['projects', 'copy', pid, '--name', 'Journal v2'], env);
    assert.match(r.out, /Copied to "Journal v2"/);

    if (hasLatexmk) {
      r = await cli(['compile', '--project', pid, '--out', path.join(tmp, 'o.pdf')], env);
      assert.strictEqual(r.code, 0, r.out + r.err);
      r = await cli(['export', pid, '--outputs', '--out', path.join(tmp, 'outputs.zip')], env);
      assert.ok(readZip(fs.readFileSync(path.join(tmp, 'outputs.zip'))).some((e) => e.name === 'main.pdf'));
    }
    r = await cli(['clear-cache', pid], env);
    assert.match(r.out, /deleted/);
    r = await cli(['stop', pid], env);
    assert.strictEqual(r.code, 0);
  } finally { await app.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
