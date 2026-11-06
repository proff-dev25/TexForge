'use strict';

const os = require('node:os');
const path = require('node:path');

function bool(v, d = false) {
  if (v === undefined || v === '') return d;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}
/** Non-negative number; 0 means "unlimited" for limits. */
function num(v, d) {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
}

/** Read server settings from environment variables. See docs/configuration.md. */
function loadConfig(env = process.env) {
  const compiler = ['docker', 'local'].includes(env.TEXFORGE_COMPILER) ? env.TEXFORGE_COMPILER : 'local';
  const sandboxed = compiler === 'docker';
  const engines = (env.TEXFORGE_ENGINES || 'pdflatex,xelatex,lualatex')
    .split(',').map((s) => s.trim()).filter((s) => ['pdflatex', 'xelatex', 'lualatex'].includes(s));
  const MB = 1024 * 1024;
  const cpus = os.cpus().length || 2;
  return {
    port: num(env.PORT || env.TEXFORGE_PORT, 3000),
    host: env.TEXFORGE_HOST || '0.0.0.0',
    dataDir: path.resolve(env.TEXFORGE_DATA_DIR || path.join(process.cwd(), 'data')),
    hostDataDir: env.TEXFORGE_HOST_DATA_DIR || '',

    // accounts
    auth: env.TEXFORGE_AUTH === 'off' ? 'off' : 'on',
    signup: env.TEXFORGE_SIGNUP === 'closed' ? 'closed' : 'open',
    cookieSecure: bool(env.TEXFORGE_COOKIE_SECURE),
    sessionDays: num(env.TEXFORGE_SESSION_DAYS, 30) || 30,
    trustProxy: bool(env.TEXFORGE_TRUST_PROXY),
    corsOrigin: env.TEXFORGE_CORS_ORIGIN || '',

    // compiling
    compiler,
    compilerImage: env.TEXFORGE_COMPILER_IMAGE || 'texforge-compiler:latest',
    dockerBin: env.TEXFORGE_DOCKER || 'docker',
    compileUid: Math.floor(num(env.TEXFORGE_COMPILE_UID, 10001)) || 10001,
    engines: engines.length ? engines : ['pdflatex'],
    // Inside a per-compile Docker sandbox these are safe, so they are on by default there.
    allowShellEscape: bool(env.TEXFORGE_ALLOW_SHELL_ESCAPE, sandboxed),
    allowLatexmkrc: bool(env.TEXFORGE_ALLOW_LATEXMKRC, sandboxed),
    compileTimeoutMs: num(env.TEXFORGE_COMPILE_TIMEOUT_S, 600) * 1000, // 0 = no timeout
    maxConcurrent: Math.max(1, Math.floor(num(env.TEXFORGE_MAX_CONCURRENT, Math.max(2, cpus - 1)))),
    maxQueuePerUser: Math.max(1, Math.floor(num(env.TEXFORGE_MAX_QUEUE_PER_USER, 5))),
    dockerMemory: env.TEXFORGE_DOCKER_MEMORY || '',      // e.g. "4g"; empty = no limit
    dockerCpus: num(env.TEXFORGE_DOCKER_CPUS, 0),          // 0 = no limit
    dockerPids: Math.floor(num(env.TEXFORGE_DOCKER_PIDS, 4096)), // 0 = no limit
    homeDir: env.TEXFORGE_HOME || path.join(os.tmpdir(), 'texforge-home'),
    latexmkPath: env.TEXFORGE_LATEXMK || '',

    // limits: 0 means unlimited
    maxBodyBytes: num(env.TEXFORGE_MAX_BODY_MB, 0) * MB,
    limits: {
      maxFiles: Math.floor(num(env.TEXFORGE_MAX_FILES, 0)),
      maxFileBytes: num(env.TEXFORGE_MAX_FILE_MB, 0) * MB,
      maxTotalBytes: num(env.TEXFORGE_MAX_PROJECT_MB, 0) * MB,
    },
    rateLimitPerMin: Math.floor(num(env.TEXFORGE_RATE_LIMIT_PER_MIN, 0)), // compiles per IP per minute, 0 = off
    loginAttemptsPerMin: Math.floor(num(env.TEXFORGE_LOGIN_ATTEMPTS_PER_MIN, 10)),

    extraTemplatesDir: env.TEXFORGE_TEMPLATES_DIR || '',
    csp: bool(env.TEXFORGE_CSP, true),
  };
}

module.exports = { loadConfig };
