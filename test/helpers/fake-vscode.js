'use strict';

/** A small fake of the VS Code API with a real text-document model, enough to drive extension/remote.js. */
class Position {
  constructor(line, character) { this.line = line; this.character = character; }
  isEqual(o) { return o.line === this.line && o.character === this.character; }
}
class Range {
  constructor(a, b, c, d) {
    if (a instanceof Position) { this.start = a; this.end = b; } else { this.start = new Position(a, b); this.end = new Position(c, d); }
  }
}
class EventEmitter {
  constructor() { this.listeners = []; this.event = (fn) => { this.listeners.push(fn); return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== fn); } }; }; }
  fire(v) { this.listeners.slice().forEach((l) => l(v)); }
}

function parseUri(s) {
  const m = /^([a-z]+):\/\/([^/]*)(\/.*)?$/.exec(s);
  const uri = { scheme: m[1], authority: m[2], path: m[3] || '/', toString() { return `${this.scheme}://${this.authority}${this.path}`; } };
  uri.fsPath = uri.path;
  return uri;
}

const DEFAULTS = { mode: 'local', engine: 'auto', mainFile: '', openPdf: 'never', pdfViewer: 'none', timeoutSeconds: 120, serverUrl: '' };

function createFake({ settings = {}, secrets = {} } = {}) {
  const state = { openDialog: [], saveDialog: null, inputs: [], picks: [], panels: [], diagnostics: new Map(), opened: [], docs: [], decorations: [], messages: [], statusTexts: [], provider: null, commands: {}, applied: 0 };
  const onOpen = new EventEmitter();
  const onChange = new EventEmitter();
  const onSelection = new EventEmitter();
  const visibleEditors = [];

  class TextDocument {
    constructor(uri, text) { this.uri = uri; this.text = text; this.eol = 1; this.isClosed = false; this.languageId = 'latex'; this.isUntitled = false; this.fileName = uri.path; }
    getText() { return this.text; }
    positionAt(off) { const before = this.text.slice(0, off).split('\n'); return new Position(before.length - 1, before[before.length - 1].length); }
    offsetAt(p) { const lines = this.text.split('\n'); let n = 0; for (let l = 0; l < p.line; l += 1) n += lines[l].length + 1; return n + p.character; }
  }

  class WorkspaceEdit {
    constructor() { this.replaces = []; this.sets = []; }
    replace(uri, range, text) { this.replaces.push({ uri, range, text }); }
    set(uri, edits) { this.sets.push({ uri, edits }); }
  }

  const vscode = {
    Uri: { parse: parseUri, file: (p) => ({ scheme: 'file', authority: '', path: p, fsPath: p, toString: () => `file://${p}` }) },
    Position, Range, EventEmitter, WorkspaceEdit,
    Disposable: class { constructor(fn) { this.dispose = fn; } },
    FileType: { File: 1, Directory: 2 },
    FileChangeType: { Changed: 1, Created: 2, Deleted: 3 },
    FileSystemError: {
      FileNotFound: (u) => Object.assign(new Error(`FileNotFound ${u}`), { code: 'FileNotFound' }),
      NoPermissions: (m) => Object.assign(new Error(m), { code: 'NoPermissions' }),
    },
    EndOfLine: { LF: 1, CRLF: 2 },
    TextEdit: { setEndOfLine: (eol) => ({ eol }) },
    StatusBarAlignment: { Left: 1 },
    ConfigurationTarget: { Global: 1 },
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
    ViewColumn: { Beside: -2 },
    window: {
      activeTextEditor: undefined,
      get visibleTextEditors() { return visibleEditors; },
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {}, set text(v) { state.statusTexts.push(v); } }),
      createTextEditorDecorationType: (o) => ({ options: o, dispose() {} }),
      createOutputChannel: () => ({ appendLine() {}, clear() {}, show() {}, dispose() {} }),
      showInformationMessage: async (m) => { state.messages.push(m); return undefined; },
      showWarningMessage: async (m) => { state.messages.push(m); return undefined; },
      showErrorMessage: async (m) => { state.messages.push(m); return undefined; },
      showQuickPick: async (items) => { const want = state.picks.shift(); if (want === undefined) return undefined; return typeof want === 'function' ? want(items) : items.find((i) => (i.label || i) === want); },
      showInputBox: async () => state.inputs.shift(),
      showOpenDialog: async () => state.openDialog,
      showSaveDialog: async () => state.saveDialog,
      showTextDocument: async () => undefined,
      createWebviewPanel: (type, title) => {
        const panel = { type, title, posted: [], disposeHandlers: [], webview: { html: '', cspSource: 'csp', postMessage(m) { panel.posted.push(m); return true; } }, reveal() {}, dispose() { panel.disposeHandlers.forEach((f) => f()); }, onDidDispose(fn) { panel.disposeHandlers.push(fn); } };
        state.panels.push(panel);
        return panel;
      },
      onDidChangeTextEditorSelection: onSelection.event,
      onDidChangeActiveTextEditor: () => ({ dispose() {} }),
      onDidChangeVisibleTextEditors: () => ({ dispose() {} }),
      setStatusBarMessage() {},
    },
    workspace: {
      workspaceFolders: [],
      get textDocuments() { return state.docs; },
      getConfiguration: () => ({ get: (k) => (k in settings ? settings[k] : DEFAULTS[k]), update: async (k, v) => { settings[k] = v; } }),
      registerFileSystemProvider: (scheme, provider) => { state.provider = provider; return { dispose() {} }; },
      onDidOpenTextDocument: onOpen.event,
      onDidChangeTextDocument: onChange.event,
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      saveAll: async () => true,
      updateWorkspaceFolders: (start, del, ...folders) => { vscode.workspace.workspaceFolders.splice(start, del, ...folders); },
      applyEdit: async (edit) => {
        state.applied += 1;
        for (const { uri, edits } of edit.sets) { const d = state.docs.find((x) => x.uri.toString() === uri.toString()); if (d && edits[0].eol) d.eol = edits[0].eol; }
        for (const { uri, range, text } of edit.replaces) {
          const d = state.docs.find((x) => x.uri.toString() === uri.toString());
          const a = d.offsetAt(range.start); const b = d.offsetAt(range.end);
          d.text = d.text.slice(0, a) + text + d.text.slice(b);
          onChange.fire({ document: d, contentChanges: [{ range, rangeOffset: a, rangeLength: b - a, text }] });
        }
        return true;
      },
    },
    commands: { registerCommand: (id, fn) => { state.commands[id] = fn; return { dispose() {} }; }, executeCommand: async () => undefined },
    languages: { createDiagnosticCollection: () => ({ clear: () => state.diagnostics.clear(), set: (uri, list) => state.diagnostics.set(uri.fsPath, list), dispose() {} }) },
    env: { openExternal: async (u) => { state.opened.push(u.fsPath); return true; }, clipboard: { writeText: async () => {} } },
    extensions: { getExtension: () => undefined },
  };

  const context = {
    subscriptions: [],
    secrets: { get: async (k) => secrets[k], store: async (k, v) => { secrets[k] = v; }, delete: async (k) => { delete secrets[k]; } },
    globalStorageUri: { fsPath: require('node:os').tmpdir() + '/texforge-fake-storage' },
  };

  // helpers for tests
  function openDocument(uri, text) {
    const d = new TextDocument(uri, text);
    state.docs.push(d);
    onOpen.fire(d);
    return d;
  }
  /** Simulate the user typing in an editor. */
  function type(doc, offset, insert, deleteLength = 0) {
    const range = new Range(doc.positionAt(offset), doc.positionAt(offset + deleteLength));
    doc.text = doc.text.slice(0, offset) + insert + doc.text.slice(offset + deleteLength);
    onChange.fire({ document: doc, contentChanges: [{ range, rangeOffset: offset, rangeLength: deleteLength, text: insert }] });
  }
  function select(doc, offset) {
    const editor = { document: doc, setDecorations: (type, opts) => state.decorations.push({ type, opts }) };
    if (!visibleEditors.includes(editor)) visibleEditors.push(editor);
    const pos = doc.positionAt(offset);
    onSelection.fire({ textEditor: editor, selections: [{ anchor: pos, active: pos }] });
    return editor;
  }
  return { vscode, state, context, openDocument, type, select, settings, secrets };
}

module.exports = { createFake };
