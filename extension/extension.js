'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const core = require('./lib/core');
const { RemoteManager } = require('./remote');

let output;
let diagnostics;
let statusItem;
let ctx;
let compiling = false;
let pdfOpenedThisSession = false;
let localAvailable = null; // cached latexmk availability
let saveTimer;
let remote = null;

const cfg = () => vscode.workspace.getConfiguration('texforge');

function log(line) {
  output.appendLine(line);
}

function setStatus(kind, text) {
  const icons = { idle: '$(play)', busy: '$(sync~spin)', ok: '$(check)', error: '$(error)' };
  statusItem.text = `${icons[kind] || ''} ${text}`;
  statusItem.tooltip = 'TexForge: click to compile';
  statusItem.command = 'texforge.compile';
  statusItem.show();
}

function isTexDocument(doc) {
  return doc && (doc.languageId === 'latex' || doc.languageId === 'tex' || /\.(tex|ltx)$/i.test(doc.fileName));
}

function hasLocalLatexmk() {
  if (localAvailable === null) {
    const tools = core.checkTools(cfg().get('latexmkPath') || undefined);
    localAvailable = tools[0].ok;
  }
  return localAvailable;
}

function serverBase() {
  return String(cfg().get('serverUrl') || '').trim().replace(/\/+$/, '');
}

async function serverFetch(route, options = {}) {
  const token = await ctx.secrets.get('texforge.serverToken');
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await fetch(`${serverBase()}${route}`, { ...options, headers });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { msg = (await res.json()).error || msg; } catch { /* not json */ }
    if (res.status === 401) msg += ' (run "TexForge: Set Server Token")';
    throw new Error(msg);
  }
  return res;
}

async function resolveMode() {
  const mode = cfg().get('mode');
  if (mode === 'local') return 'local';
  if (mode === 'server') {
    if (!serverBase()) throw new Error('Set "texforge.serverUrl" in settings to use server mode.');
    return 'server';
  }
  if (hasLocalLatexmk()) return 'local';
  if (serverBase()) return 'server';
  throw new Error('latexmk is not installed and no TexForge server is configured. Install TeX Live, or set "texforge.serverUrl".');
}

/** Find the workspace folder, main file and engine for the current context. */
async function resolveTarget() {
  const editor = vscode.window.activeTextEditor;
  const doc = editor && isTexDocument(editor.document) ? editor.document : null;
  let folder = doc ? vscode.workspace.getWorkspaceFolder(doc.uri) : null;
  if (!folder && vscode.workspace.workspaceFolders) folder = vscode.workspace.workspaceFolders[0];
  const root = folder ? folder.uri.fsPath : doc && !doc.isUntitled ? path.dirname(doc.fileName) : null;
  if (!root) {
    vscode.window.showWarningMessage('TexForge: open a folder (or a saved .tex file) first.');
    return null;
  }

  let main = String(cfg().get('mainFile') || '').trim().replace(/\\/g, '/');
  if (!main) {
    if (doc && !doc.isUntitled && /\\documentclass/.test(doc.getText().split(/\r?\n/).filter((l) => !/^\s*%/.test(l)).join('\n'))) {
      main = path.relative(root, doc.fileName).split(path.sep).join('/');
    } else {
      const files = await core.collectProjectFiles(root);
      main = core.detectMainFile(files);
    }
  }
  if (!main) {
    vscode.window.showWarningMessage('TexForge: no main .tex file found. Set "texforge.mainFile".');
    return null;
  }
  const absMain = path.join(root, ...main.split('/'));
  let text = '';
  try { text = await fsp.readFile(absMain, 'utf8'); } catch { /* reported by compile */ }
  let engine = cfg().get('engine');
  if (!engine || engine === 'auto') engine = core.detectEngine(text);
  return { root, main, engine };
}

function publishDiagnostics(result, target) {
  diagnostics.clear();
  const byUri = new Map();
  for (const d of result.diagnostics) {
    if (d.severity === 'info') continue;
    const rel = d.file || target.main;
    const uri = target.uriFor ? target.uriFor(rel) : vscode.Uri.file(path.join(target.root, ...rel.split('/')));
    const line = Math.max(0, (d.line || 1) - 1);
    const text = d.hint ? `${d.message}\n\nHint: ${d.hint}` : d.message;
    const diag = new vscode.Diagnostic(
      new vscode.Range(line, 0, line, 10000),
      text,
      d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
    );
    diag.source = 'TexForge';
    const key = uri.toString();
    if (!byUri.has(key)) byUri.set(key, { uri, list: [] });
    byUri.get(key).list.push(diag);
  }
  for (const { uri, list } of byUri.values()) diagnostics.set(uri, list);
}

async function openPdf(pdfPath, { force = false } = {}) {
  const mode = cfg().get('openPdf');
  if (!force) {
    if (mode === 'never') return;
    if (mode === 'first' && pdfOpenedThisSession) return;
  }
  pdfOpenedThisSession = true;
  const uri = vscode.Uri.file(pdfPath);
  let viewer = cfg().get('pdfViewer');
  if (viewer === 'none' && !force) return;
  if (viewer === 'auto' || viewer === 'none') {
    viewer = vscode.extensions.getExtension('tomoki1207.pdf') ? 'vscode-tab' : 'external';
  }
  if (viewer === 'vscode-tab') {
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, 'pdf.preview', { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true });
      return;
    } catch (e) {
      log(`Could not open the PDF in a tab (${e.message}); using the system viewer.`);
    }
  }
  await vscode.env.openExternal(uri);
}

async function compileOnServer(target, shellEscape) {
  const files = await core.collectProjectFiles(target.root, { skipPdfFor: [target.main] });
  log(`Uploading ${files.length} file(s) to ${serverBase()} ...`);
  const res = await serverFetch('/api/compile', {
    method: 'POST',
    body: JSON.stringify({ files, main: target.main, engine: target.engine, shellEscape }),
  });
  const result = await res.json();
  if (result.pdfUrl) {
    const pdf = Buffer.from(await (await serverFetch(result.pdfUrl)).arrayBuffer());
    const out = path.join(target.root, target.main.replace(/\.[^./]+$/, '.pdf'));
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, pdf);
    result.pdfPath = out;
  }
  return result;
}

async function compileRemoteProject(rp) {
  compiling = true;
  setStatus('busy', 'Compiling...');
  output.clear();
  log(`[${new Date().toLocaleTimeString()}] Server compile of the shared project "${rp.name}"`);
  try {
    await vscode.workspace.saveAll(false);
    const result = await remote.compile(rp);
    publishDiagnostics(result, { main: result.main, uriFor: (rel) => remote.uriFor(rp, rel) });
    log(result.log || '');
    const errors = result.diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = result.diagnostics.filter((d) => d.severity === 'warning').length;
    if (result.ok) setStatus('ok', `PDF ready${warnings ? ` (${warnings} warn)` : ''}`);
    else {
      setStatus('error', `${errors} error${errors === 1 ? '' : 's'}`);
      vscode.commands.executeCommand('workbench.actions.view.problems');
    }
    if (result.hasPdf && result.pdfPath) {
      const viewer = cfg().get('pdfViewer');
      if (viewer === 'external' || viewer === 'vscode-tab') await openPdf(result.pdfPath);
      else if (viewer !== 'none') {
        const shown = await remote.showPreview(rp);
        if (!shown) await openPdf(result.pdfPath); // no page renderer on the server: fall back to a PDF app
      }
    }
  } catch (e) {
    setStatus('error', 'Failed');
    log(`Error: ${e.message}`);
    vscode.window.showErrorMessage(`TexForge: ${e.message}`);
  } finally {
    compiling = false;
  }
}

async function compile() {
  if (compiling) {
    vscode.window.showInformationMessage('TexForge: a compile is already running.');
    return;
  }
  const rp = remote ? await remote.currentAsync().catch(() => null) : null;
  if (rp) { await compileRemoteProject(rp); return; }
  const target = await resolveTarget();
  if (!target) return;
  let mode;
  try {
    mode = await resolveMode();
  } catch (e) {
    vscode.window.showErrorMessage(`TexForge: ${e.message}`);
    return;
  }
  compiling = true;
  setStatus('busy', 'Compiling...');
  output.clear();
  log(`[${new Date().toLocaleTimeString()}] ${mode === 'local' ? 'Local' : 'Server'} compile: ${target.main} (${target.engine})`);
  try {
    await vscode.workspace.saveAll(false);
    const shellEscape = Boolean(cfg().get('shellEscape'));
    let result;
    if (mode === 'local') {
      result = await core.compileProject({
        dir: target.root, main: target.main, engine: target.engine, shellEscape, allowLatexmkrc: true,
        timeoutMs: Number(cfg().get('timeoutSeconds') || 120) * 1000,
        latexmkPath: cfg().get('latexmkPath') || undefined,
      });
    } else {
      result = await compileOnServer(target, shellEscape);
    }
    publishDiagnostics(result, target);
    log(result.log || '');
    const errors = result.diagnostics.filter((d) => d.severity === 'error').length;
    const warnings = result.diagnostics.filter((d) => d.severity === 'warning').length;
    if (result.ok) {
      setStatus('ok', `PDF ready${warnings ? ` (${warnings} warn)` : ''}`);
    } else {
      setStatus('error', `${errors} error${errors === 1 ? '' : 's'}`);
      const first = result.diagnostics.find((d) => d.severity === 'error');
      if (first) vscode.window.setStatusBarMessage(`TexForge: ${first.message}`, 8000);
      vscode.commands.executeCommand('workbench.actions.view.problems');
    }
    if (result.hasPdf && result.pdfPath) await openPdf(result.pdfPath);
  } catch (e) {
    setStatus('error', 'Failed');
    log(`Error: ${e.message}`);
    vscode.window.showErrorMessage(`TexForge: ${e.message}`);
  } finally {
    compiling = false;
  }
}

async function viewPdf() {
  const rp = remote ? await remote.currentAsync().catch(() => null) : null;
  if (rp) { await remote.showPreview(rp); return; }
  const target = await resolveTarget();
  if (!target) return;
  const pdf = path.join(target.root, target.main.replace(/\.[^./]+$/, '.pdf'));
  if (!fs.existsSync(pdf)) {
    vscode.window.showInformationMessage('TexForge: no PDF yet. Run "TexForge: Compile" first.');
    return;
  }
  await openPdf(pdf, { force: true });
}

async function newFromTemplate() {
  let templates;
  let fromServer = false;
  try {
    if (cfg().get('mode') === 'server' || (!hasLocalLatexmk() && serverBase())) {
      templates = await (await serverFetch('/api/templates')).json();
      fromServer = true;
    }
  } catch (e) {
    log(`Could not load server templates (${e.message}); using bundled templates.`);
  }
  if (!templates) templates = await core.listTemplates();
  const pick = await vscode.window.showQuickPick(
    templates.map((t) => ({ label: t.name, description: t.engine, detail: t.description, id: t.id })),
    { placeHolder: 'Choose a template', matchOnDetail: true },
  );
  if (!pick) return;
  const parent = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Create project in this folder' });
  if (!parent || !parent[0]) return;
  const name = await vscode.window.showInputBox({ prompt: 'Project folder name', value: pick.id, validateInput: (v) => (/^[\w .-]+$/.test(v) ? null : 'Use letters, numbers, spaces, dot, dash or underscore') });
  if (!name) return;
  const target = path.join(parent[0].fsPath, name);
  try {
    let meta;
    if (fromServer) {
      const tpl = await (await serverFetch(`/api/templates/${encodeURIComponent(pick.id)}`)).json();
      if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`Folder is not empty: ${target}`);
      await core.writeEntries(target, core.validateEntries(tpl.files));
      meta = tpl.meta;
    } else {
      meta = await core.installTemplate(pick.id, target);
    }
    const choice = await vscode.window.showInformationMessage(`Created "${meta.name}".`, 'Open Folder', 'Open Main File');
    const mainUri = vscode.Uri.file(path.join(target, ...meta.main.split('/')));
    if (choice === 'Open Folder') await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target), { forceNewWindow: false });
    else if (choice === 'Open Main File') await vscode.window.showTextDocument(mainUri);
  } catch (e) {
    vscode.window.showErrorMessage(`TexForge: ${e.message}`);
  }
}

async function clean() {
  const target = await resolveTarget();
  if (!target) return;
  const res = core.cleanProject({ dir: target.root, main: target.main, latexmkPath: cfg().get('latexmkPath') || undefined });
  diagnostics.clear();
  vscode.window.showInformationMessage(res.ok ? 'TexForge: build files removed.' : `TexForge: clean failed - ${res.output}`);
}

function doctor() {
  localAvailable = null;
  output.clear();
  log(`TexForge ${core.VERSION}`);
  for (const t of core.checkTools(cfg().get('latexmkPath') || undefined)) {
    log(`${t.ok ? 'ok     ' : 'MISSING'}  ${t.name.padEnd(10)} ${t.version || ''}`);
  }
  log(serverBase() ? `Server: ${serverBase()}` : 'Server: not configured (texforge.serverUrl)');
  output.show(true);
}

async function setServerToken() {
  const token = await vscode.window.showInputBox({ prompt: 'TexForge server token (stored in VS Code SecretStorage)', password: true, ignoreFocusOut: true });
  if (token === undefined) return;
  if (token === '') await ctx.secrets.delete('texforge.serverToken');
  else await ctx.secrets.store('texforge.serverToken', token);
  vscode.window.showInformationMessage(token === '' ? 'TexForge: token removed.' : 'TexForge: token saved.');
}

function activate(context) {
  ctx = context;
  output = vscode.window.createOutputChannel('TexForge');
  diagnostics = vscode.languages.createDiagnosticCollection('texforge');
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  setStatus('idle', 'TeX');
  remote = new RemoteManager(context, { openPdf: (p, o) => openPdf(p, o), log });
  remote.register(context);

  context.subscriptions.push(
    output, diagnostics, statusItem,
    vscode.commands.registerCommand('texforge.compile', compile),
    vscode.commands.registerCommand('texforge.viewPdf', viewPdf),
    vscode.commands.registerCommand('texforge.newFromTemplate', newFromTemplate),
    vscode.commands.registerCommand('texforge.clean', clean),
    vscode.commands.registerCommand('texforge.showLog', () => output.show(true)),
    vscode.commands.registerCommand('texforge.doctor', doctor),
    vscode.commands.registerCommand('texforge.setServerToken', setServerToken),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!cfg().get('compileOnSave') || !isTexDocument(doc) || compiling) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => compile(), 400);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('texforge.latexmkPath')) localAvailable = null;
    }),
  );
}

function deactivate() {
  clearTimeout(saveTimer);
}

module.exports = { activate, deactivate };
