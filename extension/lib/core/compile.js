'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { sanitizeRelativePath } = require('./paths');
const { parseLog } = require('./log');

const ENGINES = ['pdflatex', 'xelatex', 'lualatex'];
const ENGINE_FLAGS = { pdflatex: '-pdf', xelatex: '-xelatex', lualatex: '-lualatex' };

/** Environment variables a TeX process is allowed to see when running untrusted documents. */
const SANDBOX_ENV_WHITELIST = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'LOGNAME', 'TEXMFHOME', 'TEXMFVAR', 'TEXMFCONFIG',
  'TEXMFCACHE', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE',
  'SystemRoot', 'TZ',
];

function latexmkBinary(explicit) {
  return explicit || process.env.TEXFORGE_LATEXMK || 'latexmk';
}

function buildArgs({ engine, main, shellEscape, keepGoing, allowLatexmkrc }) {
  if (!ENGINE_FLAGS[engine]) throw new Error(`Unsupported engine: ${engine}`);
  const args = [
    '-cd',
    ENGINE_FLAGS[engine],
    '-interaction=nonstopmode',
    '-file-line-error',
    '-synctex=1',
    shellEscape ? '-shell-escape' : '-no-shell-escape',
  ];
  if (keepGoing) args.push('-f');
  if (!allowLatexmkrc) args.push('-norc');
  args.push(main);
  return args;
}

function buildEnv({ sandbox, homeDir, extraEnv }) {
  let base;
  if (sandbox) {
    base = {};
    for (const key of SANDBOX_ENV_WHITELIST) {
      if (process.env[key] !== undefined) base[key] = process.env[key];
    }
  } else {
    base = { ...process.env };
  }
  if (homeDir) base.HOME = homeDir;
  // Long lines keep the log parseable; the others avoid truncated error contexts.
  base.max_print_line = '1000';
  base.error_line = '254';
  base.half_error_line = '238';
  if (sandbox) {
    base.shell_escape = 'f';
    base.openout_any = 'p';
    base.openin_any = 'p';
  }
  return { ...base, ...extraEnv };
}

function killTree(child) {
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
    else child.kill('SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

/**
 * Compile a LaTeX project that already exists in `dir`.
 *
 * @param {object} opts
 * @param {string} opts.dir            project directory
 * @param {string} opts.main           main file, relative to dir
 * @param {string} [opts.engine]       pdflatex | xelatex | lualatex
 * @param {boolean} [opts.shellEscape] pass -shell-escape (off by default)
 * @param {number} [opts.timeoutMs]
 * @param {boolean} [opts.sandbox]     minimal env + paranoid file access (use for untrusted input)
 * @param {boolean} [opts.allowLatexmkrc] read latexmkrc files (never for untrusted input)
 */
async function compileProject(opts) {
  const {
    dir,
    engine = 'pdflatex',
    shellEscape = false,
    timeoutMs = 120000,
    sandbox = false,
    allowLatexmkrc = false,
    keepGoing = true,
    homeDir,
    extraEnv = {},
    latexmkPath,
    onSpawn,
  } = opts;
  const main = sanitizeRelativePath(opts.main);
  const absMain = path.join(dir, ...main.split('/'));
  if (!fs.existsSync(absMain)) {
    return failure(`Main file not found: ${main}`, 'MAIN_NOT_FOUND', main, engine);
  }

  const args = buildArgs({ engine, main, shellEscape, keepGoing, allowLatexmkrc: allowLatexmkrc && !sandbox });
  const env = buildEnv({ sandbox, homeDir, extraEnv });
  const started = Date.now();
  const mainDir = path.posix.dirname(main);
  const base = path.posix.basename(main).replace(/\.[^./]+$/, '');
  const pdfRel = path.posix.join(mainDir, `${base}.pdf`);
  const logRel = path.posix.join(mainDir, `${base}.log`);
  const absPdf = path.join(dir, ...pdfRel.split('/'));
  const absLog = path.join(dir, ...logRel.split('/'));

  // A stale PDF from a previous run must not be reported as the result of this run.
  await fsp.rm(absPdf, { force: true }).catch(() => {});

  let stdout = '';
  let stderr = '';
  let timedOut = false;
  let cancelled = false;
  let spawnError = null;

  const exitCode = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(latexmkBinary(latexmkPath), args, {
        cwd: dir,
        env,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      spawnError = err;
      resolve(-1);
      return;
    }
    if (onSpawn) onSpawn(() => { cancelled = true; killTree(child); });
    const cap = (s, chunk) => (s.length > 2_000_000 ? s : s + chunk.toString('utf8'));
    child.stdout.on('data', (c) => { stdout = cap(stdout, c); });
    child.stderr.on('data', (c) => { stderr = cap(stderr, c); });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (err) => {
      spawnError = err;
      clearTimeout(timer);
      resolve(-1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === null ? -1 : code);
    });
  });

  if (spawnError) {
    const notFound = spawnError.code === 'ENOENT';
    return failure(
      notFound
        ? 'latexmk was not found. Install TeX Live (or MiKTeX), or use a TexForge server (--server).'
        : `Could not start latexmk: ${spawnError.message}`,
      notFound ? 'LATEXMK_NOT_FOUND' : 'SPAWN_FAILED',
      main,
      engine,
    );
  }

  let logText = '';
  try {
    logText = await fsp.readFile(absLog, 'utf8');
  } catch {
    logText = `${stdout}\n${stderr}`;
  }

  const diagnostics = parseLog(logText, { mainDir });
  if (timedOut) {
    diagnostics.unshift({
      severity: 'error', file: null, line: null, context: null, count: 1,
      message: `Compilation timed out after ${Math.round(timeoutMs / 1000)} seconds`,
      hint: 'Look for an infinite loop, a huge TikZ/pgfplots figure, or very slow package setup. Simplify and retry.',
    });
  }
  if (cancelled) {
    diagnostics.unshift({ severity: 'error', file: null, line: null, context: null, count: 1, message: 'Compilation was stopped.', hint: null });
  }
  const hasPdf = fs.existsSync(absPdf);
  const hasError = diagnostics.some((d) => d.severity === 'error');
  if (!hasPdf && !hasError && !timedOut) {
    diagnostics.unshift({
      severity: 'error', file: null, line: null, context: null, count: 1,
      message: `latexmk exited with code ${exitCode} and produced no PDF`,
      hint: 'Open the raw log for details.',
    });
  }

  return {
    ok: exitCode === 0 && hasPdf && !hasError && !timedOut && !cancelled,
    exitCode,
    timedOut,
    cancelled,
    hasPdf,
    main,
    engine,
    pdfPath: hasPdf ? absPdf : null,
    pdfRel,
    logPath: fs.existsSync(absLog) ? absLog : null,
    log: logText,
    diagnostics,
    durationMs: Date.now() - started,
  };
}

function failure(message, code, main, engine) {
  return {
    ok: false, exitCode: -1, timedOut: false, hasPdf: false, main, engine, pdfPath: null, pdfRel: null,
    logPath: null, log: message, errorCode: code, durationMs: 0,
    diagnostics: [{ severity: 'error', file: null, line: null, context: null, count: 1, message, hint: null }],
  };
}

/** Remove build artefacts (latexmk -C). */
function cleanProject({ dir, main, latexmkPath, extraEnv = {} }) {
  const rel = sanitizeRelativePath(main);
  const res = spawnSync(latexmkBinary(latexmkPath), ['-C', '-cd', '-norc', rel], {
    cwd: dir,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    timeout: 30000,
  });
  return { ok: res.status === 0, output: `${res.stdout || ''}${res.stderr || ''}` };
}

/** Check which TeX tools are installed (used by `texforge doctor`, the server and the extension). */
function checkTools(latexmkPath) {
  const tools = [
    [latexmkBinary(latexmkPath), ['-v']],
    ['pdflatex', ['--version']],
    ['xelatex', ['--version']],
    ['lualatex', ['--version']],
    ['biber', ['--version']],
    ['bibtex', ['--version']],
    ['kpsewhich', ['--version']],
  ];
  return tools.map(([cmd, args]) => {
    const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 15000 });
    const name = path.basename(cmd).replace(/\.exe$/, '');
    if (res.error || res.status !== 0) return { name, ok: false, version: null };
    const first = `${res.stdout || res.stderr}`.split('\n').find((l) => l.trim()) || '';
    return { name, ok: true, version: first.trim().slice(0, 120) };
  });
}

function defaultHomeDir() {
  return process.env.TEXFORGE_HOME || path.join(os.tmpdir(), 'texforge-home');
}

module.exports = { ENGINES, compileProject, cleanProject, checkTools, buildArgs, buildEnv, defaultHomeDir };
