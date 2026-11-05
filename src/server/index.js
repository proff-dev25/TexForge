#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../core');
const { loadConfig } = require('./config');

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdnjs.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com",
  "img-src 'self' data: blob:",
  "font-src 'self' data: https://cdnjs.cloudflare.com",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
].join('; ');

function createServer(userConfig = {}) {
  const config = { ...loadConfig(), ...userConfig };
  const jobs = new Map(); // id -> { dir, pdfPath, logPath, expires }
  const rateBuckets = new Map(); // ip -> [timestamps]
  let running = 0;
  const waiting = [];

  // ---------- helpers ----------
  function clientIp(req) {
    if (config.trustProxy) {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) return fwd;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function send(res, status, body, headers = {}) {
    const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
    const payload = isObj ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(payload);
  }

  function securityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (config.csp) res.setHeader('Content-Security-Policy', CSP);
    if (config.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
  }

  function authorised(req) {
    if (!config.token) return true;
    const header = String(req.headers.authorization || '');
    const given = header.startsWith('Bearer ') ? header.slice(7) : '';
    const a = Buffer.from(given);
    const b = Buffer.from(config.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function rateLimited(ip) {
    if (!config.rateLimitPerMin) return false;
    const now = Date.now();
    const list = (rateBuckets.get(ip) || []).filter((t) => now - t < 60000);
    if (list.length >= config.rateLimitPerMin) {
      rateBuckets.set(ip, list);
      return true;
    }
    list.push(now);
    rateBuckets.set(ip, list);
    return false;
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > config.maxBodyBytes) {
          const err = new Error('Request body too large');
          err.status = 413;
          reject(err);
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          const err = new Error('Body must be valid JSON');
          err.status = 400;
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  async function acquireSlot() {
    if (running < config.maxConcurrent) {
      running += 1;
      return true;
    }
    if (waiting.length >= config.maxQueue) return false;
    await new Promise((resolve) => waiting.push(resolve));
    return true; // slot handed over directly by releaseSlot
  }

  function releaseSlot() {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }

  async function dropJob(id) {
    const job = jobs.get(id);
    jobs.delete(id);
    if (job) await fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
  }

  // ---------- route handlers ----------
  async function handleCompile(req, res) {
    const ip = clientIp(req);
    if (rateLimited(ip)) return send(res, 429, { error: 'Too many compile requests. Please wait a minute.' }, { 'Retry-After': '60' });

    let body;
    try {
      body = await readJson(req);
    } catch (err) {
      return send(res, err.status || 400, { error: err.message });
    }

    let files;
    try {
      files = core.validateEntries(body.files, config.limits);
    } catch (err) {
      return send(res, 400, { error: err.message });
    }

    let main = body.main;
    if (main) {
      try {
        main = core.sanitizeRelativePath(main);
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
      if (!files.some((f) => f.path === main)) return send(res, 400, { error: `Main file not in project: ${main}` });
    } else {
      main = core.detectMainFile(files);
      if (!main) return send(res, 400, { error: 'No .tex file found. Upload a project that contains a main .tex file.' });
    }

    const mainEntry = files.find((f) => f.path === main);
    let engine = body.engine && body.engine !== 'auto' ? String(body.engine) : core.detectEngine(mainEntry.text || '');
    if (!config.engines.includes(engine)) {
      return send(res, 400, { error: `Engine "${engine}" is not enabled on this server. Available: ${config.engines.join(', ')}` });
    }
    const shellEscape = Boolean(body.shellEscape) && config.allowShellEscape;

    if (!(await acquireSlot())) {
      return send(res, 503, { error: 'Server is busy. Try again in a moment.' }, { 'Retry-After': '10' });
    }

    const id = crypto.randomBytes(16).toString('hex');
    const jobDir = path.join(config.workDir, id);
    try {
      await fsp.mkdir(path.join(jobDir, 'src'), { recursive: true });
      await core.writeEntries(path.join(jobDir, 'src'), files);
      const result = await core.compileProject({
        dir: path.join(jobDir, 'src'),
        main,
        engine,
        shellEscape,
        timeoutMs: config.compileTimeoutMs,
        sandbox: true,
        homeDir: config.homeDir,
        latexmkPath: config.latexmkPath || undefined,
      });
      const expires = Date.now() + config.jobTtlMs;
      jobs.set(id, { dir: jobDir, pdfPath: result.pdfPath, logPath: result.logPath, main, expires });
      console.log(JSON.stringify({ t: new Date().toISOString(), evt: 'compile', ip, engine, files: files.length, ok: result.ok, ms: result.durationMs }));
      return send(res, 200, {
        jobId: id,
        ok: result.ok,
        hasPdf: result.hasPdf,
        main,
        engine,
        shellEscape,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
        diagnostics: result.diagnostics,
        log: result.log.length > 1_000_000 ? `${result.log.slice(0, 1_000_000)}\n[log truncated]` : result.log,
        pdfUrl: result.hasPdf ? `/api/jobs/${id}/pdf` : null,
        expiresAt: new Date(expires).toISOString(),
      });
    } catch (err) {
      await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      console.error('compile failed', err);
      return send(res, 500, { error: 'Internal error while compiling' });
    } finally {
      releaseSlot();
    }
  }

  async function handleJobFile(res, id, kind) {
    const job = /^[a-f0-9]{32}$/.test(id) ? jobs.get(id) : null;
    if (!job || job.expires < Date.now()) return send(res, 404, { error: 'Job not found or expired. Compile again.' });
    const file = kind === 'pdf' ? job.pdfPath : job.logPath;
    if (!file || !fs.existsSync(file)) return send(res, 404, { error: `No ${kind} for this job` });
    const stat = await fsp.stat(file);
    const base = path.posix.basename(job.main).replace(/\.[^./]+$/, '');
    res.writeHead(200, {
      'Content-Type': kind === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8',
      'Content-Length': stat.size,
      'Content-Disposition': `inline; filename="${base}.${kind}"`,
      'Cache-Control': 'private, no-store',
    });
    fs.createReadStream(file).pipe(res);
  }

  function extraTemplateDirs() {
    return config.extraTemplatesDir ? [config.extraTemplatesDir] : [];
  }

  async function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    rel = path.posix.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const abs = path.join(PUBLIC_DIR, rel);
    if (!abs.startsWith(PUBLIC_DIR + path.sep) && abs !== PUBLIC_DIR) return send(res, 403, 'Forbidden');
    try {
      const stat = await fsp.stat(abs);
      if (!stat.isFile()) return send(res, 404, 'Not found');
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(abs).pipe(res);
    } catch {
      send(res, 404, 'Not found');
    }
  }

  // ---------- main request listener ----------
  const server = http.createServer(async (req, res) => {
    securityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }

      if (pathname === '/api/health') {
        return send(res, 200, { ok: true, name: 'texforge', version: core.VERSION });
      }

      if (pathname.startsWith('/api/')) {
        if (!authorised(req)) return send(res, 401, { error: 'Missing or invalid token' }, { 'WWW-Authenticate': 'Bearer' });

        if (pathname === '/api/config' && req.method === 'GET') {
          return send(res, 200, {
            version: core.VERSION,
            engines: config.engines,
            shellEscapeAllowed: config.allowShellEscape,
            compileTimeoutSeconds: Math.round(config.compileTimeoutMs / 1000),
            limits: config.limits,
            tokenRequired: Boolean(config.token),
          });
        }
        if (pathname === '/api/templates' && req.method === 'GET') {
          return send(res, 200, await core.listTemplates(core.templateDirs(extraTemplateDirs())));
        }
        const tplMatch = /^\/api\/templates\/([A-Za-z0-9_-]+)$/.exec(pathname);
        if (tplMatch && req.method === 'GET') {
          const tpl = await core.readTemplate(tplMatch[1], core.templateDirs(extraTemplateDirs()));
          return tpl ? send(res, 200, tpl) : send(res, 404, { error: 'Unknown template' });
        }
        if (pathname === '/api/compile' && req.method === 'POST') return handleCompile(req, res);
        const jobMatch = /^\/api\/jobs\/([a-f0-9]+)\/(pdf|log)$/.exec(pathname);
        if (jobMatch && req.method === 'GET') return handleJobFile(res, jobMatch[1], jobMatch[2]);
        return send(res, 404, { error: 'Unknown API route' });
      }

      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
      return send(res, 405, 'Method not allowed');
    } catch (err) {
      console.error('request failed', err);
      if (!res.headersSent) send(res, 500, { error: 'Internal server error' });
      else res.end();
    }
  });

  // Housekeeping: expire jobs and rate-limit buckets.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, job] of jobs) if (job.expires < now) dropJob(id);
    for (const [ip, list] of rateBuckets) {
      const fresh = list.filter((t) => now - t < 60000);
      if (fresh.length) rateBuckets.set(ip, fresh);
      else rateBuckets.delete(ip);
    }
  }, 30000);
  sweeper.unref();

  async function start() {
    await fsp.rm(config.workDir, { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(config.workDir, { recursive: true });
    await fsp.mkdir(config.homeDir, { recursive: true });
    await new Promise((resolve) => server.listen(config.port, config.host, resolve));
    return server.address();
  }

  async function stop() {
    clearInterval(sweeper);
    await new Promise((resolve) => server.close(resolve));
    for (const id of [...jobs.keys()]) await dropJob(id);
  }

  return { server, config, start, stop };
}

module.exports = { createServer };

if (require.main === module) {
  const app = createServer();
  app.start().then((addr) => {
    console.log(`TexForge ${core.VERSION} listening on http://${addr.address === '0.0.0.0' ? 'localhost' : addr.address}:${addr.port}`);
    console.log(`Engines: ${app.config.engines.join(', ')} | shell-escape: ${app.config.allowShellEscape ? 'ON' : 'off'} | token: ${app.config.token ? 'required' : 'none'}`);
  });
  const shutdown = () => app.stop().then(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
