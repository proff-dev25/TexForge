'use strict';

const test = require('node:test');
const assert = require('node:assert');
const core = require('../src/core');

test('sanitizeRelativePath accepts normal paths and rejects unsafe ones', () => {
  assert.strictEqual(core.sanitizeRelativePath('main.tex'), 'main.tex');
  assert.strictEqual(core.sanitizeRelativePath('chapters\\intro.tex'), 'chapters/intro.tex');
  assert.strictEqual(core.sanitizeRelativePath('./a//b.tex'), 'a/b.tex');
  for (const bad of ['../x.tex', '/etc/passwd', 'C:\\x.tex', 'a/../../x', '', '.', 'dir/', 'a\0b']) {
    assert.throws(() => core.sanitizeRelativePath(bad), undefined, `should reject ${JSON.stringify(bad)}`);
  }
});

test('latexmkrc files are forbidden in validated projects', () => {
  assert.throws(() => core.validateEntries([{ path: 'main.tex', text: 'x' }, { path: 'sub/.latexmkrc', text: 'x' }]), /not allowed/);
  assert.throws(() => core.validateEntries([{ path: 'LatexmkRC', text: 'x' }]), /not allowed/);
});

test('validateEntries enforces limits and duplicates', () => {
  assert.throws(() => core.validateEntries([]), /non-empty/);
  assert.throws(() => core.validateEntries([{ path: 'a.tex', text: '1' }, { path: 'A.tex', text: '2' }]), /Duplicate/);
  assert.throws(() => core.validateEntries([{ path: 'a.tex', text: 'x'.repeat(20) }], { maxFileBytes: 10 }), /too large/);
  assert.throws(() => core.validateEntries([{ path: 'a.tex' }]), /neither text nor base64/);
});

test('detectMainFile prefers a real root document', () => {
  const files = [
    { path: 'chapters/one.tex', text: '\\chapter{One}' },
    { path: 'main.tex', text: '\\documentclass{article}\n\\begin{document}\\input{chapters/one}\\end{document}' },
    { path: 'old/backup.tex', text: '\\documentclass{article}\\begin{document}x\\end{document}' },
  ];
  assert.strictEqual(core.detectMainFile(files), 'main.tex');
  assert.strictEqual(core.detectMainFile([{ path: 'paper.tex', text: '\\documentclass{article}' }, { path: 'x/y.tex', text: '\\documentclass{article}' }]), 'paper.tex');
  assert.strictEqual(core.detectMainFile([{ path: 'a.bib', text: '' }]), null);
});

test('detectMainFile ignores commented documentclass and files with a TEX root', () => {
  const files = [
    { path: 'part.tex', text: '% !TEX root = main.tex\n\\documentclass{article}' },
    { path: 'main.tex', text: '% \\documentclass{book}\n\\documentclass{article}\n\\begin{document}\\end{document}' },
  ];
  assert.strictEqual(core.detectMainFile(files), 'main.tex');
});

test('detectEngine uses magic comments and package heuristics', () => {
  assert.strictEqual(core.detectEngine('\\documentclass{article}'), 'pdflatex');
  assert.strictEqual(core.detectEngine('% !TEX program = lualatex\n\\documentclass{article}'), 'lualatex');
  assert.strictEqual(core.detectEngine('\\usepackage{fontspec}'), 'xelatex');
  assert.strictEqual(core.detectEngine('\\usepackage[Script=Bengali]{fontspec}'), 'xelatex');
  assert.strictEqual(core.detectEngine('% \\usepackage{fontspec}\n\\documentclass{article}'), 'pdflatex');
  assert.strictEqual(core.detectEngine('\\usepackage{luacode}'), 'lualatex');
});

test('encodeEntry keeps text as text and binaries as base64', () => {
  assert.deepStrictEqual(core.encodeEntry('a.tex', Buffer.from('héllo')), { path: 'a.tex', text: 'héllo' });
  const bin = core.encodeEntry('img.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  assert.strictEqual(bin.base64, Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));
  assert.ok(core.encodeEntry('bad.tex', Buffer.from([0xff, 0xfe, 0xfd])).base64);
});

test('parseLog reads file:line errors with context and hints', () => {
  const log = [
    'This is pdfTeX, Version 3.14',
    '(./main.tex',
    './main.tex:12: Undefined control sequence.',
    'l.12 \\foo',
    '           bar',
    '',
    './main.tex:20: LaTeX Error: File `missing.sty\' not found.',
    '',
    'l.20 \\usepackage{missing}',
  ].join('\n');
  const d = core.parseLog(log);
  assert.strictEqual(d.length, 2);
  assert.strictEqual(d[0].severity, 'error');
  assert.strictEqual(d[0].file, 'main.tex');
  assert.strictEqual(d[0].line, 12);
  assert.strictEqual(d[0].context, '\\foo');
  assert.match(d[0].hint, /typo|usepackage/i);
  assert.match(d[1].hint, /missing\.sty/);
});

test('parseLog maps files relative to the main file directory', () => {
  const d = core.parseLog('./chapter.tex:3: Missing $ inserted.\n', { mainDir: 'thesis' });
  assert.strictEqual(d[0].file, 'thesis/chapter.tex');
});

test('parseLog handles classic "! error" format with l.N lines', () => {
  const log = '(./main.tex\n! Missing $ inserted.\n<inserted text> \n                $\nl.7 a_\n       b\n';
  const d = core.parseLog(log);
  assert.strictEqual(d[0].message, 'Missing $ inserted.');
  assert.strictEqual(d[0].line, 7);
  assert.strictEqual(d[0].file, 'main.tex');
});

test('parseLog collects warnings, boxes and de-duplicates', () => {
  const log = [
    '(./main.tex',
    "LaTeX Warning: Reference `fig:x' on page 1 undefined on input line 15.",
    '',
    "LaTeX Warning: Reference `fig:x' on page 2 undefined on input line 15.",
    '',
    'Package hyperref Warning: Token not allowed in a PDF string (Unicode):',
    '(hyperref)                removing `math shift\' on input line 9.',
    '',
    'Overfull \\hbox (12.3pt too wide) in paragraph at lines 30--31',
    'Missing character: There is no ব in font cmr10!',
    'Missing character: There is no ব in font cmr10!',
  ].join('\n');
  const d = core.parseLog(log);
  const refs = d.filter((x) => /Reference/.test(x.message));
  assert.ok(refs.length >= 1);
  assert.strictEqual(refs[0].line, 15);
  assert.strictEqual(refs[0].file, 'main.tex');
  const box = d.find((x) => x.severity === 'info');
  assert.strictEqual(box.line, 30);
  const missing = d.find((x) => /Missing character/.test(x.message));
  assert.strictEqual(missing.count, 2);
  assert.match(missing.hint, /XeLaTeX|LuaLaTeX/);
  const pkg = d.find((x) => /Token not allowed/.test(x.message));
  assert.strictEqual(pkg.line, 9);
});

test('buildArgs: shell-escape is off and rc files are ignored by default', () => {
  const args = core.buildArgs({ engine: 'xelatex', main: 'a.tex', shellEscape: false, keepGoing: true, allowLatexmkrc: false });
  assert.ok(args.includes('-no-shell-escape'));
  assert.ok(args.includes('-norc'));
  assert.ok(args.includes('-xelatex'));
  assert.ok(args.includes('-file-line-error'));
  assert.strictEqual(args[args.length - 1], 'a.tex');
  assert.throws(() => core.buildArgs({ engine: 'latex-evil', main: 'a.tex' }));
});

test('sandbox environment hides secrets and tightens TeX file access', () => {
  process.env.TEXFORGE_TOKEN = 'super-secret';
  const env = core.buildEnv({ sandbox: true, homeDir: '/tmp/h', extraEnv: {} });
  assert.strictEqual(env.TEXFORGE_TOKEN, undefined);
  assert.strictEqual(env.openin_any, 'p');
  assert.strictEqual(env.openout_any, 'p');
  assert.strictEqual(env.shell_escape, 'f');
  assert.strictEqual(env.HOME, '/tmp/h');
  delete process.env.TEXFORGE_TOKEN;
});

test('built-in templates are valid', async () => {
  const list = await core.listTemplates();
  assert.ok(list.length >= 6);
  for (const t of list) {
    const tpl = await core.readTemplate(t.id);
    assert.ok(tpl.files.some((f) => f.path === t.main), `${t.id}: main file ${t.main} missing`);
    assert.ok(core.ENGINES.includes(t.engine), `${t.id}: bad engine`);
    core.validateEntries(tpl.files);
  }
  assert.strictEqual(await core.readTemplate('../etc'), null);
});
