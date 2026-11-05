'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');

const hasLatexmk = spawnSync('latexmk', ['-v']).status === 0;

/** Minimal fake of the parts of the VS Code API that extension.js uses. */
function installFakeVscode(root, settings) {
  const state = { diagnostics: new Map(), opened: [], errors: [], commands: {}, statusTexts: [] };
  const diag = class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } };
  const fake = {
    Uri: { file: (p) => ({ fsPath: p, toString: () => `file://${p}` }) },
    Range: class { constructor(a, b, c, d) { this.start = { line: a, character: b }; this.end = { line: c, character: d }; } },
    Diagnostic: diag,
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    StatusBarAlignment: { Left: 1 },
    ViewColumn: { Beside: -2 },
    window: {
      activeTextEditor: undefined,
      createOutputChannel: () => ({ appendLine() {}, clear() {}, show() {}, dispose() {} }),
      createStatusBarItem: () => ({ show() {}, dispose() {}, set text(v) { state.statusTexts.push(v); } }),
      showWarningMessage: (m) => { state.errors.push(m); },
      showErrorMessage: (m) => { state.errors.push(m); },
      showInformationMessage: async () => undefined,
      setStatusBarMessage() {},
    },
    languages: {
      createDiagnosticCollection: () => ({
        clear: () => state.diagnostics.clear(),
        set: (uri, list) => state.diagnostics.set(uri.fsPath, list),
        dispose() {},
      }),
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: root } }],
      getWorkspaceFolder: () => ({ uri: { fsPath: root } }),
      saveAll: async () => true,
      getConfiguration: () => ({ get: (k) => (k in settings ? settings[k] : ({ mode: 'local', engine: 'auto', mainFile: '', openPdf: 'never', pdfViewer: 'none', timeoutSeconds: 120 })[k]) }),
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    commands: {
      registerCommand: (id, fn) => { state.commands[id] = fn; return { dispose() {} }; },
      executeCommand: async () => undefined,
    },
    env: { openExternal: async (u) => { state.opened.push(u.fsPath); } },
    extensions: { getExtension: () => undefined },
  };
  const original = Module._load;
  Module._load = function patched(request, ...rest) {
    if (request === 'vscode') return fake;
    return original.call(this, request, ...rest);
  };
  return { state, restore: () => { Module._load = original; } };
}

function loadExtension() {
  const file = require.resolve('../extension/extension.js');
  delete require.cache[file];
  return require(file);
}

const context = () => ({ subscriptions: [], secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} } });

test('extension: registers all commands', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ext-'));
  const fake = installFakeVscode(root, {});
  try {
    loadExtension().activate(context());
    for (const id of ['compile', 'viewPdf', 'newFromTemplate', 'clean', 'showLog', 'doctor', 'setServerToken']) {
      assert.ok(fake.state.commands[`texforge.${id}`], `missing command ${id}`);
    }
  } finally { fake.restore(); }
});

test('extension: local compile publishes diagnostics', { skip: !hasLatexmk }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-ext-'));
  fs.writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n\\badcommand\nHello\n\\end{document}\n');
  const fake = installFakeVscode(root, {});
  try {
    loadExtension().activate(context());
    await fake.state.commands['texforge.compile']();
    const list = fake.state.diagnostics.get(path.join(root, 'main.tex'));
    assert.ok(list && list.length >= 1, 'expected a diagnostic');
    assert.match(list[0].message, /Undefined control sequence/);
    assert.strictEqual(list[0].range.start.line, 2);

    fs.writeFileSync(path.join(root, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nHello\n\\end{document}\n');
    await fake.state.commands['texforge.compile']();
    assert.strictEqual(fake.state.diagnostics.size, 0);
    assert.ok(fs.existsSync(path.join(root, 'main.pdf')));
  } finally { fake.restore(); }
});
