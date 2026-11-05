#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const core = require('../core');

const HELP = `TexForge ${core.VERSION} - free, open-source LaTeX tooling

Usage: texforge <command> [options]

Commands:
  compile [dir]        Compile a project (local latexmk, or a TexForge server with --server)
  new <template> [dir] Create a project from a template
  templates            List available templates
  clean [dir]          Remove build artefacts (local only)
  doctor               Check which TeX tools are installed
  serve                Start the web UI + compile server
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
  const booleans = new Set(['json', 'log', 'force', 'shell-escape', 'help', 'version']);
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

function authHeaders(flags) {
  const token = flags.token || process.env.TEXFORGE_TOKEN;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function serverUrl(flags) {
  const url = flags.server || process.env.TEXFORGE_SERVER;
  return url ? url.replace(/\/+$/, '') : '';
}

async function api(flags, route, options = {}) {
  const res = await fetch(`${serverUrl(flags)}${route}`, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...authHeaders(flags), ...(options.headers || {}) },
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
  if (serverUrl(flags)) {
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

async function cmdTemplates(flags) {
  const list = serverUrl(flags) ? await (await api(flags, '/api/templates')).json() : await core.listTemplates();
  const width = Math.max(...list.map((t) => t.id.length), 4);
  for (const t of list) console.log(`${t.id.padEnd(width)}  ${t.engine.padEnd(8)}  ${t.name} - ${t.description}`);
  return 0;
}

async function cmdNew(positional, flags) {
  const [id, dirArg] = positional;
  if (!id) throw new UsageError('Usage: texforge new <template> [dir]   (see: texforge templates)');
  const dir = path.resolve(dirArg || id);
  let meta;
  if (serverUrl(flags)) {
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
