'use strict';

const os = require('node:os');
const path = require('node:path');

function bool(v, d = false) {
  if (v === undefined || v === '') return d;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}
function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
}

/** Read server settings from environment variables. See docs/configuration.md. */
function loadConfig(env = process.env) {
  const engines = (env.TEXFORGE_ENGINES || 'pdflatex,xelatex,lualatex')
    .split(',').map((s) => s.trim()).filter((s) => ['pdflatex', 'xelatex', 'lualatex'].includes(s));
  return {
    port: num(env.PORT || env.TEXFORGE_PORT, 3000),
    host: env.TEXFORGE_HOST || '0.0.0.0',
    token: env.TEXFORGE_TOKEN || '',
    corsOrigin: env.TEXFORGE_CORS_ORIGIN || '',
    trustProxy: bool(env.TEXFORGE_TRUST_PROXY),
    engines: engines.length ? engines : ['pdflatex'],
    allowShellEscape: bool(env.TEXFORGE_ALLOW_SHELL_ESCAPE),
    compileTimeoutMs: num(env.TEXFORGE_COMPILE_TIMEOUT_S, 120) * 1000,
    maxConcurrent: Math.floor(num(env.TEXFORGE_MAX_CONCURRENT, 2)),
    maxQueue: Math.floor(num(env.TEXFORGE_MAX_QUEUE, 20)),
    rateLimitPerMin: Math.floor(num(env.TEXFORGE_RATE_LIMIT_PER_MIN, 30)),
    jobTtlMs: num(env.TEXFORGE_JOB_TTL_MIN, 15) * 60 * 1000,
    maxBodyBytes: num(env.TEXFORGE_MAX_BODY_MB, 60) * 1024 * 1024,
    limits: {
      maxFiles: Math.floor(num(env.TEXFORGE_MAX_FILES, 500)),
      maxFileBytes: num(env.TEXFORGE_MAX_FILE_MB, 20) * 1024 * 1024,
      maxTotalBytes: num(env.TEXFORGE_MAX_PROJECT_MB, 40) * 1024 * 1024,
    },
    workDir: env.TEXFORGE_WORK_DIR || path.join(os.tmpdir(), 'texforge-jobs'),
    homeDir: env.TEXFORGE_HOME || path.join(os.tmpdir(), 'texforge-home'),
    extraTemplatesDir: env.TEXFORGE_TEMPLATES_DIR || '',
    latexmkPath: env.TEXFORGE_LATEXMK || '',
    csp: bool(env.TEXFORGE_CSP, true),
  };
}

module.exports = { loadConfig };
