#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../core');

const HELP = `TexForge ${core.VERSION} - free, open-source LaTeX tooling

Usage: texforge <command> [options]

Commands:
  compile [dir]        Compile a folder (local latexmk, or a TexForge server with --server)
  new <template> [dir] Create a local project from a template
  templates            List available templates
  clean [dir]          Remove build artefacts (local only)
  doctor               Check which TeX tools are installed
  serve                Start the web UI + collaboration server

Accounts and shared projects (talk to a TexForge server):
  register | login     Create an account / sign in   (--server URL --username NAME)
  logout | whoami      Forget the saved login / show who you are
  projects             List your projects
  projects new <name>  Create a project (--template ID)
  projects rm <id>     Delete a project you own
  projects share <id>  Create a share link (--role editor|viewer)
  projects invite <id> <username>   Add a person (--role editor|viewer)
  import <dir|file.zip> Upload a folder or .zip (any template or existing project) as a new project
  export <id>          Download the sources as a .zip (--outputs: pdf, log, aux, bbl...)
  projects copy <id>   Make your own copy of a project you can see (--name)
  clone <id> [dir]     Download a project into a folder
  pull [dir]           Fetch changes from the server into the folder
  push [dir]           Upload your local changes (--prune also deletes removed files)
  compile --remote     Compile the cloned project on the server (or --project <id>)
  stop <id>            Stop a running compile
  clear-cache <id>     Delete build files on the server (fixes stale-aux problems)

  help | version

compile options:
  --main <file>        Main .tex file (default: auto-detect)
  --engine <name>      pdflatex | xelatex | lualatex (default: auto-detect)
  --server <url>       Compile on a TexForge server instead of locally
  --token <token>      Bearer token for the server (or TEXFORGE_TOKEN)
  --out <file>         Where to write the PDF (default: <main>.pdf next to the source)
  --shell-escape       Allow \\write18 (minted etc). Only for projects you trust
  --timeout <seconds>  Local compile timeout (default 120)
  --json               Print the full result as JSON
  --log                Print the raw LaTeX log

new / templates options:
  --server <url>       Read templates from a server instead of the local install
  --force              Allow writing into a non-empty directory

serve options:
  --port <n>  --host <addr>   (same as PORT / TEXFORGE_HOST)

Exit codes: 0 success, 1 LaTeX errors, 2 usage or infrastructure problem.
`;

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  const booleans = new Set(['json', 'log', 'force', 'shell-escape', 'help', 'version', 'remote', 'prune', 'no-push', 'outputs']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (booleans.has(key)) flags[key] = true;
      else if (eq !== -1) flags[key] = a.slice(eq + 1);
      else {
        flags[key] = argv[i + 1];
        i += 1;
      }
    } else if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else positional.push(a);
  }
  return { flags, positional };
}

class UsageError extends Error {}

// ---------- saved logins ----------
function credsFile() {
  const base = process.env.TEXFORGE_CONFIG_DIR || (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'texforge') : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'texforge'));
  return path.join(base, 'credentials.json');
}
function readCreds() {
  try { return JSON.parse(fs.readFileSync(credsFile(), 'utf8')); } catch { return { default: '', servers: {} }; }
}
function writeCreds(c) {
  fs.mkdirSync(path.dirname(credsFile()), { recursive: true });
  fs.writeFileSync(credsFile(), JSON.stringify(c, null, 2), { mode: 0o600 });
}

/** Server named on the command line or in the environment (never the saved default). */
function explicitServer(flags) {
  const url = flags.server || process.env.TEXFORGE_SERVER;
  return url ? url.replace(/\/+$/, '') : '';
}
/** Server to use for account/project commands: explicit, then the folder's link, then the saved default. */
function serverUrl(flags) {
  const url = explicitServer(flags) || flags._linkServer || readCreds().default;
  return url ? url.replace(/\/+$/, '') : '';
}
function authHeaders(flags) {
  const token = flags.token || process.env.TEXFORGE_TOKEN || (readCreds().servers[serverUrl(flags)] || {}).token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function api(flags, route, options = {}) {
  const res = await fetch(`${serverUrl(flags)}${route}`, {
    ...options,
    headers: { ...(options.body && !options.headers ? { 'Content-Type': 'application/json' } : {}), ...authHeaders(flags), ...(options.headers || {}) },
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      message = (await res.json()).error || message;
    } catch { /* not json */ }
    const err = new Error(`Server error: ${message}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

function printDiagnostics(result) {
  const order = { error: 0, warning: 1, info: 2 };
  const items = [...result.diagnostics].sort((a, b) => order[a.severity] - order[b.severity]);
  const shown = items.filter((d) => d.severity !== 'info');
  for (const d of shown) {
    const where = d.file ? `${d.file}${d.line ? `:${d.line}` : ''}` : '-';
    const times = d.count > 1 ? ` (x${d.count})` : '';
    console.log(`${d.severity.padEnd(7)} ${where}  ${d.message}${times}`);
    if (d.context) console.log(`        > ${d.context}`);
    if (d.hint) console.log(`        hint: ${d.hint}`);
  }
  const infos = items.length - shown.length;
  const errors = items.filter((d) => d.severity === 'error').length;
  const warnings = items.filter((d) => d.severity === 'warning').length;
  console.log(`\n${errors} error(s), ${warnings} warning(s)${infos ? `, ${infos} layout note(s) (see --log)` : ''}`);
}

async function cmdCompile(positional, flags) {
  if (flags.remote || flags.project) return cmdCompileRemote(positional, flags);
  const dir = path.resolve(positional[0] || '.');
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new UsageError(`Not a directory: ${dir}`);
  let main = flags.main;
  let engine = flags.engine && flags.engine !== 'auto' ? flags.engine : null;
  if (engine && !core.ENGINES.includes(engine)) throw new UsageError(`Unknown engine "${engine}". Use: ${core.ENGINES.join(', ')}`);

  const files = await core.collectProjectFiles(dir, { skipPdfFor: main ? [main] : [] });
  if (!main) {
    main = core.detectMainFile(files);
    if (!main) throw new UsageError('No .tex file found in this directory.');
  } else {
    main = core.sanitizeRelativePath(main);
  }
  const mainEntry = files.find((f) => f.path === main);
  if (!mainEntry) throw new UsageError(`Main file not found: ${main}`);
  if (!engine) engine = core.detectEngine(mainEntry.text || '');

  let result;
  let pdfBytes = null;
  if (explicitServer(flags)) {
    console.error(`Compiling ${main} with ${engine} on ${serverUrl(flags)} ...`);
    const res = await api(flags, '/api/compile', {
      method: 'POST',
      body: JSON.stringify({ files, main, engine, shellEscape: Boolean(flags['shell-escape']) }),
    });
    result = await res.json();
    if (result.pdfUrl) pdfBytes = Buffer.from(await (await api(flags, result.pdfUrl)).arrayBuffer());
  } else {
    console.error(`Compiling ${main} with ${engine} ...`);
    const timeoutMs = flags.timeout ? Number(flags.timeout) * 1000 : 120000;
    result = await core.compileProject({
      dir, main, engine, shellEscape: Boolean(flags['shell-escape']), timeoutMs, allowLatexmkrc: true,
    });
  }

  const defaultOut = path.join(dir, main.replace(/\.[^./]+$/, '.pdf'));
  const outPath = flags.out ? path.resolve(flags.out) : defaultOut;
  if (result.hasPdf) {
    if (pdfBytes) {
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, pdfBytes);
    } else if (path.resolve(result.pdfPath) !== outPath) {
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.copyFile(result.pdfPath, outPath);
    }
  }

  if (flags.json) {
    const { pdfPath, logPath, log, ...rest } = result;
    console.log(JSON.stringify({ ...rest, ...(flags.log ? { log } : {}), pdf: result.hasPdf ? outPath : null }, null, 2));
  } else {
    if (flags.log) console.log(result.log);
    printDiagnostics(result);
    if (result.hasPdf) console.log(`PDF: ${outPath}  (${result.durationMs} ms)`);
    else console.log('No PDF was produced.');
  }
  return result.ok ? 0 : 1;
}

// ---------- accounts and shared projects ----------
const LINK_FILE = '.texforge.json';
const sha = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

function readLink(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, LINK_FILE), 'utf8')); } catch { return null; }
}
function useLink(flags, dir) {
  const link = readLink(dir);
  if (link) flags._linkServer = link.server;
  return link;
}
async function promptHidden(question) {
  if (!process.stdin.isTTY) {
    const rl = require('node:readline').createInterface({ input: process.stdin });
    return new Promise((resolve) => { rl.question('', (a) => { rl.close(); resolve(a); }); });
  }
  process.stdout.write(question);
  return new Promise((resolve) => {
    let value = '';
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData); process.stdout.write('\n'); resolve(value); return; }
        if (c === '\u0003') process.exit(130);
        if (c === '\u007f') value = value.slice(0, -1); else value += c;
      }
    };
    process.stdin.on('data', onData);
  });
}
async function promptLine(question) {
  const rl = require('node:readline').createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a); }));
}

async function cmdAuth(kind, flags) {
  const url = serverUrl(flags);
  if (!url) throw new UsageError('Use --server <url> (for example --server http://localhost:3000).');
  const username = flags.username || await promptLine('Username: ');
  const password = flags.password || process.env.TEXFORGE_PASSWORD || await promptHidden('Password: ');
  const res = await api({ ...flags, token: '' , server: url }, `/api/auth/${kind}`, { method: 'POST', body: JSON.stringify({ username, password, kind: 'pat', label: `cli@${os.hostname()}` }) });
  const data = await res.json();
  const creds = readCreds();
  creds.servers = creds.servers || {};
  creds.servers[url] = { token: data.token, user: data.user.username };
  creds.default = url;
  writeCreds(creds);
  console.log(`Signed in to ${url} as ${data.user.username}.`);
  return 0;
}
async function cmdLogout(flags) {
  const url = serverUrl(flags);
  const creds = readCreds();
  const rec = creds.servers && creds.servers[url];
  if (rec) {
    try { await api(flags, '/api/auth/logout', { method: 'POST', body: '{}' }); } catch { /* token may already be invalid */ }
    delete creds.servers[url];
    if (creds.default === url) creds.default = Object.keys(creds.servers)[0] || '';
    writeCreds(creds);
  }
  console.log('Signed out.');
  return 0;
}
async function cmdWhoami(flags) {
  const data = await (await api(flags, '/api/auth/status')).json();
  console.log(data.user ? `${data.user.username} on ${serverUrl(flags)}` : 'Not signed in.');
  return data.user ? 0 : 1;
}

async function cmdProjects(positional, flags) {
  const [sub = 'list', a, b] = positional;
  if (sub === 'list') {
    const list = await (await api(flags, '/api/projects')).json();
    if (!list.length) console.log('No projects yet. Create one with: texforge projects new "My paper"');
    for (const p of list) console.log(`${p.id}  ${p.role.padEnd(6)}  ${p.name}`);
    return 0;
  }
  if (sub === 'new') {
    if (!a) throw new UsageError('Usage: texforge projects new <name> [--template id]');
    const p = await (await api(flags, '/api/projects', { method: 'POST', body: JSON.stringify({ name: a, template: flags.template }) })).json();
    console.log(`Created ${p.name} (${p.id}). Download it with: texforge clone ${p.id}`);
    return 0;
  }
  if (sub === 'rm') {
    if (!a) throw new UsageError('Usage: texforge projects rm <id>');
    await api(flags, `/api/projects/${a}`, { method: 'DELETE' });
    console.log('Deleted.');
    return 0;
  }
  if (sub === 'share') {
    if (!a) throw new UsageError('Usage: texforge projects share <id> [--role editor|viewer]');
    const r = await (await api(flags, `/api/projects/${a}/share`, { method: 'POST', body: JSON.stringify({ role: flags.role || 'editor' }) })).json();
    console.log(`${serverUrl(flags)}/#join=${r.token}`);
    return 0;
  }
  if (sub === 'copy') {
    if (!a) throw new UsageError('Usage: texforge projects copy <id> [--name "New name"]');
    const p = await (await api(flags, `/api/projects/${a}/copy`, { method: 'POST', body: JSON.stringify({ name: flags.name }) })).json();
    console.log(`Copied to "${p.name}" (${p.id}).`);
    return 0;
  }
  if (sub === 'invite') {
    if (!a || !b) throw new UsageError('Usage: texforge projects invite <id> <username> [--role editor|viewer]');
    await api(flags, `/api/projects/${a}/members`, { method: 'POST', body: JSON.stringify({ username: b, role: flags.role || 'editor' }) });
    console.log(`Added ${b}.`);
    return 0;
  }
  throw new UsageError(`Unknown projects command: ${sub}`);
}

async function writeRemoteFiles(dir, entries, link, { onlyChanged, force }) {
  const written = []; const skipped = [];
  for (const e of entries) {
    const target = path.join(dir, ...core.sanitizeRelativePath(e.path).split('/'));
    const bytes = core.decodeEntry(e);
    const remoteHash = sha(bytes);
    if (onlyChanged && fs.existsSync(target)) {
      const localHash = sha(fs.readFileSync(target));
      if (localHash === remoteHash) { link.files[e.path] = remoteHash; continue; }
      if (!force && localHash !== link.files[e.path]) { skipped.push(e.path); continue; } // edited locally: do not overwrite
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, bytes);
    link.files[e.path] = remoteHash;
    written.push(e.path);
  }
  return { written, skipped };
}

async function cmdClone(positional, flags) {
  const [id, dirArg] = positional;
  if (!id) throw new UsageError('Usage: texforge clone <project-id> [dir]');
  const exp = await (await api(flags, `/api/projects/${id}/export`)).json();
  const dir = path.resolve(dirArg || exp.name.replace(/[^\w.-]+/g, '_'));
  if (fs.existsSync(dir) && fs.readdirSync(dir).length && !flags.force) throw new UsageError(`Directory is not empty: ${dir} (use --force)`);
  await fsp.mkdir(dir, { recursive: true });
  const link = { server: serverUrl(flags), project: id, name: exp.name, files: {} };
  await writeRemoteFiles(dir, exp.files, link, { onlyChanged: false, force: true });
  await fsp.writeFile(path.join(dir, LINK_FILE), JSON.stringify(link, null, 2));
  console.log(`Cloned "${exp.name}" (${exp.files.length} files) into ${dir}`);
  return 0;
}

async function cmdPull(positional, flags) {
  const dir = path.resolve(positional[0] || '.');
  const link = useLink(flags, dir);
  if (!link) throw new UsageError(`${dir} is not a cloned project (no ${LINK_FILE}).`);
  const exp = await (await api(flags, `/api/projects/${link.project}/export`)).json();
  const { written, skipped } = await writeRemoteFiles(dir, exp.files, link, { onlyChanged: true, force: Boolean(flags.force) });
  await fsp.writeFile(path.join(dir, LINK_FILE), JSON.stringify(link, null, 2));
  console.log(`Updated ${written.length} file(s).`);
  if (skipped.length) console.log(`Not overwritten because you changed them locally (push them, or use --force to take the server version):\n  ${skipped.join('\n  ')}`);
  return 0;
}

async function cmdPush(positional, flags) {
  const dir = path.resolve(positional[0] || '.');
  const link = useLink(flags, dir);
  if (!link) throw new UsageError(`${dir} is not a cloned project (no ${LINK_FILE}).`);
  const local = await core.collectProjectFiles(dir);
  let uploaded = 0;
  const present = new Set();
  for (const e of local) {
    present.add(e.path);
    const h = sha(core.decodeEntry(e));
    if (link.files[e.path] === h) continue;
    await api(flags, `/api/projects/${link.project}/file`, { method: 'PUT', body: JSON.stringify(e) });
    link.files[e.path] = h;
    uploaded += 1;
  }
  let removed = 0;
  if (flags.prune) {
    for (const rel of Object.keys(link.files)) {
      if (present.has(rel)) continue;
      await api(flags, `/api/projects/${link.project}/file?path=${encodeURIComponent(rel)}`, { method: 'DELETE' });
      delete link.files[rel];
      removed += 1;
    }
  }
  await fsp.writeFile(path.join(dir, LINK_FILE), JSON.stringify(link, null, 2));
  console.log(`Uploaded ${uploaded} file(s)${flags.prune ? `, removed ${removed}` : ''}.`);
  return 0;
}

async function cmdCompileRemote(positional, flags) {
  const dir = path.resolve(positional[0] || '.');
  const link = useLink(flags, dir);
  const id = flags.project || (link && link.project);
  if (!id) throw new UsageError('Use --project <id>, or run inside a folder created by "texforge clone".');
  if (link && !flags.project && !flags['no-push']) await cmdPush([dir], flags); // compile what is on disk
  const body = { main: flags.main, engine: flags.engine && flags.engine !== 'auto' ? flags.engine : undefined };
  console.error(`Compiling project ${id} on ${serverUrl(flags)} ...`);
  const result = await (await api(flags, `/api/projects/${id}/compile`, { method: 'POST', body: JSON.stringify(body) })).json();
  let out = null;
  if (result.pdfUrl) {
    const pdf = Buffer.from(await (await api(flags, result.pdfUrl)).arrayBuffer());
    out = path.resolve(flags.out || path.join(dir, result.main.replace(/\.[^./]+$/, '.pdf')));
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, pdf);
  }
  if (flags.json) {
    const { log, ...rest } = result;
    console.log(JSON.stringify({ ...rest, ...(flags.log ? { log } : {}), pdf: out }, null, 2));
  } else {
    if (flags.log) console.log(result.log);
    printDiagnostics(result);
    console.log(out ? `PDF: ${out}  (${result.durationMs} ms)` : 'No PDF was produced.');
  }
  return result.ok ? 0 : 1;
}

async function cmdSimplePost(positional, flags, what, message) {
  if (!positional[0]) throw new UsageError('Usage: texforge <command> <project-id>');
  await api(flags, `/api/projects/${positional[0]}/${what}`, { method: 'POST', body: '{}' });
  console.log(message);
  return 0;
}

/** Upload a folder or a .zip as a new project. Works for any LaTeX template or existing project. */
async function cmdImport(positional, flags) {
  const src = path.resolve(positional[0] || '.');
  if (!fs.existsSync(src)) throw new UsageError(`Not found: ${src}`);
  let zip;
  let name = flags.name;
  if (fs.statSync(src).isDirectory()) {
    const files = await core.collectProjectFiles(src);
    if (!files.length) throw new UsageError('That folder has no files to upload.');
    zip = core.writeZip(files.map((e) => ({ path: e.path, data: core.decodeEntry(e) })));
    name = name || path.basename(src);
  } else {
    zip = fs.readFileSync(src);
    name = name || path.basename(src).replace(/\.zip$/i, '');
  }
  const res = await api(flags, `/api/projects/import-zip?name=${encodeURIComponent(name)}`, { method: 'POST', body: zip, headers: { 'Content-Type': 'application/zip' } });
  const p = await res.json();
  console.log(`Imported ${p.imported} file(s) as "${p.name}" (${p.id}). Main file: ${p.main || '(none found)'}, engine: ${p.engine}.`);
  if (p.skipped && p.skipped.length) console.log(`Skipped: ${p.skipped.join(', ')}`);
  console.log(`Open it at ${serverUrl(flags)}/#/p/${p.id}`);
  return 0;
}

/** Download sources (.zip) or the latest build outputs. */
async function cmdExport(positional, flags) {
  const id = positional[0];
  if (!id) throw new UsageError('Usage: texforge export <project-id> [--out file.zip] [--outputs]');
  const route = flags.outputs ? `/api/projects/${id}/build/outputs.zip` : `/api/projects/${id}/archive.zip`;
  const res = await api(flags, route);
  const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '');
  const out = path.resolve(flags.out || (m ? m[1] : `${id}.zip`));
  fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  console.log(`Saved ${out}`);
  return 0;
}

async function cmdTemplates(flags) {
  const list = explicitServer(flags) ? await (await api(flags, '/api/templates')).json() : await core.listTemplates();
  const width = Math.max(...list.map((t) => t.id.length), 4);
  for (const t of list) console.log(`${t.id.padEnd(width)}  ${t.engine.padEnd(8)}  ${t.name} - ${t.description}`);
  return 0;
}

async function cmdNew(positional, flags) {
  const [id, dirArg] = positional;
  if (!id) throw new UsageError('Usage: texforge new <template> [dir]   (see: texforge templates)');
  const dir = path.resolve(dirArg || id);
  let meta;
  if (explicitServer(flags)) {
    const tpl = await (await api(flags, `/api/templates/${encodeURIComponent(id)}`)).json();
    if (fs.existsSync(dir) && fs.readdirSync(dir).length && !flags.force) throw new UsageError(`Directory is not empty: ${dir} (use --force)`);
    await core.writeEntries(dir, core.validateEntries(tpl.files));
    meta = tpl.meta;
  } else {
    meta = await core.installTemplate(id, dir, { force: Boolean(flags.force) });
  }
  console.log(`Created "${meta.name}" in ${dir}`);
  console.log(`Next: cd ${path.relative(process.cwd(), dir) || '.'} && texforge compile`);
  return 0;
}

async function cmdClean(positional) {
  const dir = path.resolve(positional[0] || '.');
  const files = await core.collectProjectFiles(dir);
  const main = core.detectMainFile(files);
  if (!main) throw new UsageError('No .tex file found.');
  const res = core.cleanProject({ dir, main });
  console.log(res.ok ? 'Cleaned build files.' : res.output);
  return res.ok ? 0 : 1;
}

function cmdDoctor() {
  console.log(`TexForge ${core.VERSION} on Node ${process.version}\n`);
  const tools = core.checkTools();
  for (const t of tools) console.log(`${t.ok ? 'ok     ' : 'MISSING'}  ${t.name.padEnd(10)} ${t.version || ''}`);
  const required = ['latexmk', 'pdflatex'];
  const missing = tools.filter((t) => required.includes(t.name) && !t.ok);
  if (missing.length) {
    console.log('\nInstall TeX Live (Linux/macOS: https://tug.org/texlive/, Windows: TeX Live or MiKTeX), or use a TexForge server with --server.');
    return 2;
  }
  console.log('\nYou can compile locally. Optional tools (xelatex, lualatex, biber) are needed only by some templates.');
  return 0;
}

async function cmdServe(flags) {
  if (flags.port) process.env.PORT = String(flags.port);
  if (flags.host) process.env.TEXFORGE_HOST = String(flags.host);
  const { createServer } = require('../server');
  const app = createServer();
  const addr = await app.start();
  console.log(`TexForge ${core.VERSION} running at http://localhost:${addr.port}`);
  process.on('SIGINT', () => app.stop().then(() => process.exit(0)));
  process.on('SIGTERM', () => app.stop().then(() => process.exit(0)));
  return null; // keep running
}

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  const [command, ...rest] = positional;
  if (flags.version || command === 'version') {
    console.log(core.VERSION);
    return 0;
  }
  if (flags.help || !command || command === 'help') {
    console.log(HELP);
    return command || flags.help ? 0 : 2;
  }
  switch (command) {
    case 'compile': return cmdCompile(rest, flags);
    case 'new': return cmdNew(rest, flags);
    case 'templates': return cmdTemplates(flags);
    case 'clean': return cmdClean(rest);
    case 'doctor': return cmdDoctor();
    case 'serve': return cmdServe(flags);
    case 'register': return cmdAuth('register', flags);
    case 'login': return cmdAuth('login', flags);
    case 'logout': return cmdLogout(flags);
    case 'whoami': return cmdWhoami(flags);
    case 'projects': return cmdProjects(rest, flags);
    case 'clone': return cmdClone(rest, flags);
    case 'pull': return cmdPull(rest, flags);
    case 'push': return cmdPush(rest, flags);
    case 'import': return cmdImport(rest, flags);
    case 'export': return cmdExport(rest, flags);
    case 'stop': return cmdSimplePost(rest, flags, 'compile/cancel', 'Stop requested.');
    case 'clear-cache': return cmdSimplePost(rest, flags, 'clear-cache', 'Server build files deleted.');
    default: throw new UsageError(`Unknown command: ${command}\n\n${HELP}`);
  }
}

module.exports = { main, parseArgs };

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => { if (code !== null) process.exit(code); },
    (err) => {
      console.error(err instanceof UsageError ? err.message : `Error: ${err.message}`);
      process.exit(2);
    },
  );
}
