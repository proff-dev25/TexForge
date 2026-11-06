'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const { createFake } = require('./helpers/fake-vscode');

const hasLatexmk = spawnSync('latexmk', ['-v']).status === 0;

function load(fake) {
  const original = Module._load;
  Module._load = function patched(request, ...rest) { return request === 'vscode' ? fake.vscode : original.call(this, request, ...rest); };
  for (const f of ['../extension/extension.js', '../extension/remote.js']) delete require.cache[require.resolve(f)];
  const ext = require('../extension/extension.js');
  return { ext, restore: () => { Module._load = original; } };
}

test('extension: registers every command', () => {
  const fake = createFake();
  const { ext, restore } = load(fake);
  try {
    ext.activate(fake.context);
    for (const id of ['compile', 'viewPdf', 'newFromTemplate', 'clean', 'showLog', 'doctor', 'setServerToken', 'signIn', 'register', 'signOut', 'openProject', 'shareProject', 'showCollaborators']) {
      assert.ok(fake.state.commands[`texforge.${id}`], `missing command ${id}`);
    }
    assert.ok(fake.state.provider, 'the texforge:// file system provider must be registered');
  } finally { restore(); }
});

test('extension: local compile publishes diagnostics and produces a PDF', { skip: !hasLatexmk }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ext-'));
  fs.writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n\\badcommand\nHello\n\\end{document}\n');
  const fake = createFake();
  fake.vscode.workspace.workspaceFolders = [{ uri: { fsPath: root, scheme: 'file' } }];
  fake.vscode.workspace.getWorkspaceFolder = () => ({ uri: { fsPath: root } });
  const { ext, restore } = load(fake);
  try {
    ext.activate(fake.context);
    await fake.state.commands['texforge.compile']();
    const list = fake.state.diagnostics.get(path.join(root, 'main.tex'));
    assert.ok(list && list.length >= 1, 'expected a diagnostic');
    assert.match(list[0].message, /Undefined control sequence/);
    assert.strictEqual(list[0].range.start.line, 2);

    fs.writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n');
    await fake.state.commands['texforge.compile']();
    assert.strictEqual(fake.state.diagnostics.size, 0);
    assert.ok(fs.existsSync(path.join(root, 'main.pdf')));
  } finally { restore(); }
});
