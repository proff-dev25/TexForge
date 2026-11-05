'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createServer } = require('../src/server');

const hasLatexmk = spawnSync('latexmk', ['-v']).status === 0;
const DOC = '\\documentclass{article}\n\\begin{document}\nHello TexForge\n\\end{document}\n';

async function withServer(overrides, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-srv-'));
  const app = createServer({ port: 0, host: '127.0.0.1', workDir: path.join(tmp, 'jobs'), homeDir: path.join(tmp, 'home'), rateLimitPerMin: 1000, ...overrides });
  const addr = await app.start();
  const base = `http://127.0.0.1:${addr.port}`;
  try { await fn(base); } finally { await app.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

const post = (base, body, headers = {}) => fetch(`${base}/api/compile`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('server: health, config, templates and static UI', async () => {
  await withServer({}, async (base) => {
    assert.strictEqual((await (await fetch(`${base}/api/health`)).json()).ok, true);
    const cfg = await (await fetch(`${base}/api/config`)).json();
    assert.deepStrictEqual(cfg.engines, ['pdflatex', 'xelatex', 'lualatex']);
    assert.strictEqual(cfg.shellEscapeAllowed, false);
    const list = await (await fetch(`${base}/api/templates`)).json();
    assert.ok(list.some((t) => t.id === 'article-basic'));
    const tpl = await (await fetch(`${base}/api/templates/article-basic`)).json();
    assert.ok(tpl.files.some((f) => f.path === 'main.tex'));
    assert.strictEqual((await fetch(`${base}/api/templates/nope`)).status, 404);
    const html = await fetch(`${base}/`);
    assert.strictEqual(html.status, 200);
    assert.match(await html.text(), /TexForge/);
    assert.ok(html.headers.get('content-security-policy'));
    assert.strictEqual((await fetch(`${base}/..%2f..%2fpackage.json`)).status, 404);
  });
});

test('server: rejects unsafe projects', async () => {
  await withServer({}, async (base) => {
    assert.strictEqual((await post(base, { files: [{ path: '../x.tex', text: 'x' }] })).status, 400);
    assert.strictEqual((await post(base, { files: [{ path: 'main.tex', text: DOC }, { path: '.latexmkrc', text: 'system("id")' }] })).status, 400);
    assert.strictEqual((await post(base, { files: [] })).status, 400);
    assert.strictEqual((await post(base, { files: [{ path: 'main.tex', text: DOC }], engine: 'evil' })).status, 400);
    assert.strictEqual((await post(base, { files: [{ path: 'main.tex', text: DOC }], main: 'other.tex' })).status, 400);
    const res = await fetch(`${base}/api/compile`, { method: 'POST', body: 'not json' });
    assert.strictEqual(res.status, 400);
  });
});

test('server: token auth', async () => {
  await withServer({ token: 's3cret' }, async (base) => {
    assert.strictEqual((await fetch(`${base}/api/health`)).status, 200);
    assert.strictEqual((await fetch(`${base}/api/config`)).status, 401);
    assert.strictEqual((await fetch(`${base}/api/config`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
    assert.strictEqual((await fetch(`${base}/api/config`, { headers: { Authorization: 'Bearer s3cret' } })).status, 200);
  });
});

test('server: body size limit and rate limit', async () => {
  await withServer({ maxBodyBytes: 1000 }, async (base) => {
    const res = await post(base, { files: [{ path: 'main.tex', text: 'x'.repeat(5000) }] }).catch((e) => e);
    assert.ok(res instanceof Error || res.status === 413);
  });
  await withServer({ rateLimitPerMin: 2 }, async (base) => {
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await post(base, { files: [] })).status);
    assert.ok(statuses.includes(429), `expected a 429 in ${statuses}`);
  });
});

test('server: compiles a project and serves the PDF', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base) => {
    const res = await post(base, { files: [{ path: 'main.tex', text: DOC }] });
    const data = await res.json();
    assert.strictEqual(data.ok, true, JSON.stringify(data.diagnostics));
    assert.strictEqual(data.main, 'main.tex');
    assert.strictEqual(data.engine, 'pdflatex');
    const pdf = await fetch(`${base}${data.pdfUrl}`);
    assert.strictEqual(pdf.headers.get('content-type'), 'application/pdf');
    assert.strictEqual(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
    assert.strictEqual((await fetch(`${base}/api/jobs/${'0'.repeat(32)}/pdf`)).status, 404);
  });
});

test('server: reports LaTeX errors with file, line and hint', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base) => {
    const bad = '\\documentclass{article}\n\\begin{document}\n\\oops\n\\end{document}\n';
    const data = await (await post(base, { files: [{ path: 'main.tex', text: bad }] })).json();
    assert.strictEqual(data.ok, false);
    const err = data.diagnostics.find((d) => d.severity === 'error');
    assert.strictEqual(err.file, 'main.tex');
    assert.strictEqual(err.line, 3);
    assert.ok(err.hint);
  });
});

test('server: sub-directory main files and multi-file projects work', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base) => {
    const files = [
      { path: 'thesis/main.tex', text: '\\documentclass{article}\n\\begin{document}\n\\input{part}\n\\end{document}\n' },
      { path: 'thesis/part.tex', text: 'Part one.\n' },
    ];
    const data = await (await post(base, { files })).json();
    assert.strictEqual(data.main, 'thesis/main.tex');
    assert.strictEqual(data.ok, true, JSON.stringify(data.diagnostics));
  });
});

test('server: shell-escape is ignored unless the operator allows it', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base) => {
    const data = await (await post(base, { files: [{ path: 'main.tex', text: DOC }], shellEscape: true })).json();
    assert.strictEqual(data.shellEscape, false);
  });
});

test('server: write18 and absolute \\input do not escape the sandbox', { skip: !hasLatexmk }, async () => {
  await withServer({}, async (base) => {
    const marker = path.join(os.tmpdir(), `tf-pwn-${process.pid}`);
    const evil = `\\documentclass{article}\n\\begin{document}\n\\immediate\\write18{touch ${marker}}\n\\input{/etc/passwd}\n\\end{document}\n`;
    const data = await (await post(base, { files: [{ path: 'main.tex', text: evil }] })).json();
    assert.ok(!fs.existsSync(marker), 'write18 command must not run');
    assert.ok(!/root:/.test(data.log), 'must not read /etc/passwd');
  });
});
