#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../core');
const OT = require('../core/ot');
const { loadConfig } = require('./config');
const { Auth } = require('./auth');
const { Projects } = require('./projects');
const { DocStore, Hub } = require('./collab');
const { Runner } = require('./runner');
const { upgrade } = require('./ws');
const { writeZip, zipToEntries } = require('../core/zip');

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
  "connect-src 'self' ws: wss:",
  "frame-src 'self' blob:",
  "object-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
].join('; ');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function createServer(userConfig = {}) {
  const config = { ...loadConfig(), ...userConfig };
  fs.mkdirSync(config.dataDir, { recursive: true });
  const auth = new Auth(config);
  const docs = new DocStore(null);
  const hub = new Hub({ auth, projects: null, docs, config });
  const projects = new Projects(config, auth, {
    onTree: (pid, ev) => hub.broadcastProject(pid, { t: 'tree', ...ev }),
  });
  docs.projects = projects;
  hub.projects = projects;
  const runner = new Runner(config);
  const tmpJobs = new Map(); // stateless compile jobs
  const rateBuckets = new Map();

  // ---------- helpers ----------
  const ipOf = (req) => {
    if (config.trustProxy) {
      const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) return fwd;
    }
    return req.socket.remoteAddress || 'unknown';
  };

  function sendJson(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  }
  function sendText(res, status, text) {
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(text);
  }

  function securityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    if (config.csp) res.setHeader('Content-Security-Policy', CSP);
    if (config.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', config.corsOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (config.maxBodyBytes > 0 && size > config.maxBodyBytes) {
          reject(new HttpError(413, 'Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try { resolve(JSON.parse(raw)); } catch { reject(new HttpError(400, 'Body must be valid JSON')); }
      });
      req.on('error', reject);
    });
  }

  function readRaw(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (config.maxBodyBytes > 0 && size > config.maxBodyBytes) { reject(new HttpError(413, 'Upload too large')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  function originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    if (origin === config.corsOrigin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  }

  function compileRateLimited(ip) {
    if (!config.rateLimitPerMin) return false;
    const now = Date.now();
    const list = (rateBuckets.get(ip) || []).filter((t) => now - t < 60000);
    if (list.length >= config.rateLimitPerMin) { rateBuckets.set(ip, list); return true; }
    list.push(now);
    rateBuckets.set(ip, list);
    return false;
  }

  const templateDirs = () => core.templateDirs(config.extraTemplatesDir ? [config.extraTemplatesDir] : []);

  function requireProject(pid, user, needed) {
    const meta = projects.get(pid);
    if (!meta || !projects.roleOf(pid, user.id)) throw new HttpError(404, 'Project not found');
    if (!projects.can(pid, user.id, needed)) {
      throw new HttpError(403, needed === 'owner' ? 'Only the project owner can do that.' : 'You have view-only access to this project.');
    }
    return meta;
  }

  async function readFileEntry(pid, rel) {
    const open = docs.textIfOpen(pid, rel);
    if (open !== null) return { path: core.sanitizeRelativePath(rel), text: open };
    let buf;
    try { buf = await projects.readFile(pid, rel); } catch (e) {
      if (e.code === 'ENOENT') throw new HttpError(404, 'File not found');
      throw e;
    }
    return core.encodeEntry(core.sanitizeRelativePath(rel), buf);
  }

  /** Write an entry coming from HTTP. Text for an open document goes through OT so nobody loses edits. */
  async function writeEntry(pid, entry) {
    const rel = core.sanitizeRelativePath(entry.path);
    if (typeof entry.text === 'string') {
      if (docs.textIfOpen(pid, rel) !== null) { await docs.replaceText(pid, rel, entry.text); return rel; }
      await projects.writeFile(pid, rel, Buffer.from(entry.text, 'utf8'));
      return rel;
    }
    await projects.writeFile(pid, rel, Buffer.from(entry.base64 || '', 'base64'));
    return rel;
  }

  // ---------- route table ----------
  const routes = [];
  const route = (method, pattern, handler, opts = {}) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler, public: Boolean(opts.public), raw: Boolean(opts.raw) });

  // --- public info ---
  route('GET', '/api/health', async () => ({ ok: true, name: 'texforge', version: core.VERSION }), { public: true });
  route('GET', '/api/config', async () => ({
    version: core.VERSION,
    auth: config.auth,
    signupOpen: config.signup === 'open',
    engines: config.engines,
    compiler: config.compiler,
    shellEscapeAllowed: config.allowShellEscape,
    compileTimeoutSeconds: Math.round(config.compileTimeoutMs / 1000),
    limits: config.limits,
  }), { public: true });
  route('GET', '/api/templates', async () => core.listTemplates(templateDirs()), { public: true });
  route('GET', '/api/templates/([A-Za-z0-9_-]+)', async ({ params }) => {
    const tpl = await core.readTemplate(params[0], templateDirs());
    if (!tpl) throw new HttpError(404, 'Unknown template');
    return tpl;
  }, { public: true });

  // --- accounts ---
  route('GET', '/api/auth/status', async ({ user }) => ({
    auth: config.auth, signupOpen: config.signup === 'open' || auth.users.data.users.filter((u) => u.username !== 'local').length === 0,
    user: auth.publicUser(user),
  }), { public: true });

  route('POST', '/api/auth/register', async ({ body, req }) => {
    if (config.auth === 'off') throw new HttpError(400, 'Accounts are disabled on this server.');
    const user = await auth.register(body.username, body.password);
    const token = await auth.issueToken(user, 'session');
    return { status: 201, headers: { 'Set-Cookie': auth.cookieHeader(token) }, body: { user: auth.publicUser(user), token } };
  }, { public: true });

  route('POST', '/api/auth/login', async ({ body, req }) => {
    if (config.auth === 'off') throw new HttpError(400, 'Accounts are disabled on this server.');
    const user = await auth.login(body.username, body.password, ipOf(req));
    const token = await auth.issueToken(user, body.kind === 'pat' ? 'pat' : 'session', String(body.label || ''));
    return { headers: { 'Set-Cookie': auth.cookieHeader(token) }, body: { user: auth.publicUser(user), token } };
  }, { public: true });

  route('POST', '/api/auth/logout', async ({ req }) => {
    const header = String(req.headers.authorization || '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : auth.cookieToken(req);
    if (token) await auth.revokeToken(token);
    return { headers: { 'Set-Cookie': auth.clearCookieHeader() }, body: { ok: true } };
  }, { public: true });

  // --- projects ---
  route('GET', '/api/projects', async ({ user }) => projects.list(user.id));

  route('POST', '/api/projects', async ({ user, body }) => {
    let entries = Array.isArray(body.files) ? body.files : [];
    let main = '';
    let engine = 'auto';
    let name = body.name;
    if (body.template) {
      const tpl = await core.readTemplate(String(body.template), templateDirs());
      if (!tpl) throw new HttpError(404, 'Unknown template');
      entries = tpl.files;
      main = tpl.meta.main;
      engine = tpl.meta.engine || 'auto';
      name = name || tpl.meta.name;
    }
    if (!entries.length) entries = [{ path: 'main.tex', text: '\\documentclass{article}\n\\begin{document}\nHello, TexForge!\n\\end{document}\n' }];
    let meta;
    try {
      meta = await projects.create(user, name, entries);
    } catch (e) {
      if (e.code === 'INVALID_PROJECT') throw new HttpError(400, e.message);
      throw e;
    }
    const files = await projects.listFiles(meta.id);
    const texEntries = [];
    for (const f of files.filter((x) => /\.(tex|ltx)$/i.test(x.path))) texEntries.push(await readFileEntry(meta.id, f.path));
    meta.main = main || body.main || core.detectMainFile(texEntries) || '';
    meta.engine = body.engine || (main ? engine : (meta.main ? core.detectEngine((texEntries.find((e) => e.path === meta.main) || {}).text || '') : 'auto'));
    await projects.saveMeta(meta);
    return { status: 201, body: projects.details(meta.id, user.id) };
  });

  route('GET', '/api/projects/([a-f0-9]+)', async ({ user, params }) => {
    requireProject(params[0], user, 'viewer');
    return { ...projects.details(params[0], user.id), files: await projects.listFiles(params[0]) };
  });

  route('PATCH', '/api/projects/([a-f0-9]+)', async ({ user, params, body }) => {
    const meta = requireProject(params[0], user, 'editor');
    if (body.name !== undefined) {
      requireProject(params[0], user, 'owner');
      meta.name = String(body.name).slice(0, 120) || meta.name;
    }
    if (body.main !== undefined) meta.main = body.main ? core.sanitizeRelativePath(String(body.main)) : '';
    if (body.engine !== undefined) {
      if (body.engine !== 'auto' && !config.engines.includes(body.engine)) throw new HttpError(400, 'Engine not enabled');
      meta.engine = body.engine;
    }
    await projects.saveMeta(meta);
    hub.broadcastProject(meta.id, { t: 'project', main: meta.main, engine: meta.engine, name: meta.name });
    return projects.details(meta.id, user.id);
  });

  route('DELETE', '/api/projects/([a-f0-9]+)', async ({ user, params }) => {
    requireProject(params[0], user, 'owner');
    docs.dropProject(params[0]);
    hub.broadcastProject(params[0], { t: 'project-deleted' });
    await projects.remove(params[0]);
    return { ok: true };
  });

  // --- members and sharing ---
  route('POST', '/api/projects/([a-f0-9]+)/members', async ({ user, params, body }) => {
    requireProject(params[0], user, 'owner');
    const target = auth.findByUsername(body.username);
    if (!target) throw new HttpError(404, 'No user with that name.');
    await projects.setMember(params[0], target.id, body.role || 'editor');
    return projects.details(params[0], user.id);
  });

  route('DELETE', '/api/projects/([a-f0-9]+)/members/([a-f0-9]+)', async ({ user, params }) => {
    const meta = requireProject(params[0], user, 'viewer');
    if (meta.ownerId !== user.id && params[1] !== user.id) throw new HttpError(403, 'Only the owner can remove other people.');
    await projects.removeMember(params[0], params[1]);
    return { ok: true };
  });

  route('POST', '/api/projects/([a-f0-9]+)/share', async ({ user, params, body }) => {
    requireProject(params[0], user, 'owner');
    return { token: await projects.createShareLink(params[0], body.role || 'editor') };
  });

  route('DELETE', '/api/projects/([a-f0-9]+)/share/([a-f0-9]+)', async ({ user, params }) => {
    requireProject(params[0], user, 'owner');
    await projects.revokeShareLink(params[0], params[1]);
    return { ok: true };
  });

  route('POST', '/api/share/join', async ({ user, body }) => {
    const found = projects.findByShareToken(String(body.token || ''));
    if (!found) throw new HttpError(404, 'This share link is invalid or was revoked.');
    if (found.meta.ownerId !== user.id && !(user.id in found.meta.members)) await projects.setMember(found.meta.id, user.id, found.role);
    return projects.details(found.meta.id, user.id);
  });

  // --- files ---
  route('GET', '/api/projects/([a-f0-9]+)/files', async ({ user, params }) => {
    requireProject(params[0], user, 'viewer');
    await docs.flushProject(params[0]);
    return projects.listFiles(params[0]);
  });

  route('GET', '/api/projects/([a-f0-9]+)/file', async ({ user, params, query }) => {
    requireProject(params[0], user, 'viewer');
    if (!query.get('path')) throw new HttpError(400, 'path is required');
    return readFileEntry(params[0], query.get('path'));
  });

  route('PUT', '/api/projects/([a-f0-9]+)/file', async ({ user, params, body }) => {
    requireProject(params[0], user, 'editor');
    try { core.validateEntries([body], config.limits, { allowLatexmkrc: config.allowLatexmkrc }); } catch (e) { throw new HttpError(400, e.message); }
    return { path: await writeEntry(params[0], body) };
  });

  route('POST', '/api/projects/([a-f0-9]+)/import', async ({ user, params, body }) => {
    requireProject(params[0], user, 'editor');
    let entries;
    try { entries = core.validateEntries(body.files, config.limits, { allowLatexmkrc: config.allowLatexmkrc }); } catch (e) { throw new HttpError(400, e.message); }
    for (const e of entries) await writeEntry(params[0], e);
    const meta = projects.get(params[0]);
    if (!meta.main) {
      const tex = [];
      for (const f of (await projects.listFiles(params[0])).filter((x) => /\.(tex|ltx)$/i.test(x.path))) tex.push(await readFileEntry(params[0], f.path));
      meta.main = core.detectMainFile(tex) || '';
      await projects.saveMeta(meta);
    }
    return { imported: entries.length };
  });

  route('POST', '/api/projects/([a-f0-9]+)/rename', async ({ user, params, body }) => {
    requireProject(params[0], user, 'editor');
    await docs.rename(params[0], core.sanitizeRelativePath(String(body.from || '')));
    await projects.renameFile(params[0], body.from, body.to);
    return { ok: true };
  });

  route('DELETE', '/api/projects/([a-f0-9]+)/file', async ({ user, params, query }) => {
    requireProject(params[0], user, 'editor');
    const rel = core.sanitizeRelativePath(query.get('path') || '');
    docs.drop(params[0], rel);
    await projects.deleteFile(params[0], rel);
    const meta = projects.get(params[0]);
    if (meta.main === rel) { meta.main = ''; await projects.saveMeta(meta); }
    return { ok: true };
  });

  route('GET', '/api/projects/([a-f0-9]+)/export', async ({ user, params }) => {
    const meta = requireProject(params[0], user, 'viewer');
    await docs.flushProject(params[0]);
    return { name: meta.name, main: meta.main, engine: meta.engine, files: await projects.exportEntries(params[0]) };
  });

  // --- compiling a project ---
  route('POST', '/api/projects/([a-f0-9]+)/compile', async ({ user, params, body, req }) => {
    const meta = requireProject(params[0], user, 'viewer');
    if (compileRateLimited(ipOf(req))) throw new HttpError(429, 'Too many compile requests. Please wait a minute.');
    const pid = meta.id;
    await docs.flushProject(pid);
    const files = await projects.listFiles(pid);
    const texEntries = [];
    for (const f of files.filter((x) => /\.(tex|ltx)$/i.test(x.path))) texEntries.push(await readFileEntry(pid, f.path));
    let main = body.main || meta.main || core.detectMainFile(texEntries);
    if (!main) throw new HttpError(400, 'No .tex file found in this project.');
    main = core.sanitizeRelativePath(String(main));
    if (!files.some((f) => f.path === main)) throw new HttpError(400, `Main file not found: ${main}`);
    const mainText = (texEntries.find((e) => e.path === main) || {}).text || '';
    let engine = body.engine && body.engine !== 'auto' ? body.engine : (meta.engine && meta.engine !== 'auto' ? meta.engine : core.detectEngine(mainText));
    if (!config.engines.includes(engine)) throw new HttpError(400, `Engine "${engine}" is not enabled on this server. Available: ${config.engines.join(', ')}`);
    const dir = await projects.syncCompileDir(pid);
    if (runner.isRunning(pid)) throw new HttpError(409, 'This project is already compiling. Wait for it to finish or stop it.');
    let result;
    try {
      result = await runner.compile(user.id, { dir, main, engine, shellEscape: body.shellEscape !== false, key: pid });
    } catch (e) {
      if (e.code !== 'CANCELLED') throw e;
      return { ok: false, hasPdf: false, cancelled: true, main, engine, timedOut: false, durationMs: 0, log: '', pdfUrl: null, diagnostics: [{ severity: 'error', file: null, line: null, context: null, count: 1, message: 'Compilation was stopped.', hint: null }] };
    }
    meta.lastBuild = { main, at: new Date().toISOString(), ok: result.ok };
    await projects.saveMeta(meta);
    const errors = result.diagnostics.filter((d) => d.severity === 'error').length;
    hub.broadcastProject(pid, { t: 'compiled', by: auth.publicUser(user), ok: result.ok, errors, at: meta.lastBuild.at });
    console.log(JSON.stringify({ t: new Date().toISOString(), evt: 'compile', project: pid, user: user.username, engine, ok: result.ok, ms: result.durationMs, mode: config.compiler }));
    return {
      ok: result.ok, hasPdf: result.hasPdf, main, engine, timedOut: result.timedOut, durationMs: result.durationMs,
      cancelled: Boolean(result.cancelled), diagnostics: result.diagnostics, log: result.log,
      pdfUrl: result.hasPdf ? `/api/projects/${pid}/build/pdf?v=${Date.parse(meta.lastBuild.at)}` : null,
      at: meta.lastBuild.at,
    };
  });


  // --- stop, clean, copy, import/export ---
  route('POST', '/api/projects/([a-f0-9]+)/compile/cancel', async ({ user, params }) => {
    requireProject(params[0], user, 'viewer');
    return { stopped: runner.cancel(params[0]) };
  });

  route('POST', '/api/projects/([a-f0-9]+)/clear-cache', async ({ user, params }) => {
    requireProject(params[0], user, 'editor');
    if (runner.isRunning(params[0])) throw new HttpError(409, 'Stop the running compile first.');
    await fsp.rm(projects.compileDir(params[0]), { recursive: true, force: true });
    await fsp.mkdir(projects.compileDir(params[0]), { recursive: true });
    const meta = projects.get(params[0]);
    meta.lastBuild = null;
    await projects.saveMeta(meta);
    return { ok: true };
  });

  route('POST', '/api/projects/([a-f0-9]+)/copy', async ({ user, params, body }) => {
    const meta = requireProject(params[0], user, 'viewer');
    await docs.flushProject(params[0]);
    const entries = await projects.exportEntries(params[0]);
    const copy = await projects.create(user, String(body.name || `${meta.name} (copy)`), entries);
    copy.main = meta.main; copy.engine = meta.engine || 'auto';
    await projects.saveMeta(copy);
    return { status: 201, body: projects.details(copy.id, user.id) };
  });

  async function entriesFromZip(buf) {
    try {
      return zipToEntries(buf, { allowLatexmkrc: config.allowLatexmkrc, maxTotalBytes: config.limits.maxTotalBytes });
    } catch (e) {
      throw new HttpError(400, e.code === 'BAD_ZIP' ? e.message : 'Could not read that .zip file.');
    }
  }

  route('POST', '/api/projects/import-zip', async ({ user, body, query }) => {
    const { entries, skipped } = await entriesFromZip(body);
    if (!entries.length) throw new HttpError(400, 'The .zip file contains no usable files.');
    let meta;
    try { meta = await projects.create(user, query.get('name') || 'Imported project', entries); } catch (e) { throw new HttpError(e.code === 'INVALID_PROJECT' ? 400 : 500, e.message); }
    const tex = entries.filter((e) => /\.(tex|ltx)$/i.test(e.path));
    meta.main = core.detectMainFile(tex) || '';
    meta.engine = meta.main ? core.detectEngine((tex.find((e) => e.path === meta.main) || {}).text || '') : 'auto';
    await projects.saveMeta(meta);
    return { status: 201, body: { ...projects.details(meta.id, user.id), imported: entries.length, skipped } };
  }, { raw: true });

  route('POST', '/api/projects/([a-f0-9]+)/import-zip', async ({ user, params, body }) => {
    requireProject(params[0], user, 'editor');
    const { entries, skipped } = await entriesFromZip(body);
    let valid;
    try { valid = core.validateEntries(entries, config.limits, { allowLatexmkrc: config.allowLatexmkrc }); } catch (e) { throw new HttpError(400, e.message); }
    for (const e of valid) await writeEntry(params[0], e);
    const meta = projects.get(params[0]);
    if (!meta.main) { meta.main = core.detectMainFile(valid.filter((e) => /\.(tex|ltx)$/i.test(e.path))) || ''; await projects.saveMeta(meta); }
    return { imported: valid.length, skipped };
  }, { raw: true });

  // --- stateless compile (CLI/extension without a saved project) ---
  route('POST', '/api/compile', async ({ user, body, req }) => {
    if (compileRateLimited(ipOf(req))) throw new HttpError(429, 'Too many compile requests. Please wait a minute.');
    let files;
    try { files = core.validateEntries(body.files, config.limits, { allowLatexmkrc: config.allowLatexmkrc }); } catch (e) { throw new HttpError(400, e.message); }
    let main = body.main;
    if (main) {
      main = core.sanitizeRelativePath(main);
      if (!files.some((f) => f.path === main)) throw new HttpError(400, `Main file not in project: ${main}`);
    } else {
      main = core.detectMainFile(files);
      if (!main) throw new HttpError(400, 'No .tex file found. Upload a project that contains a main .tex file.');
    }
    const engine = body.engine && body.engine !== 'auto' ? String(body.engine) : core.detectEngine((files.find((f) => f.path === main) || {}).text || '');
    if (!config.engines.includes(engine)) throw new HttpError(400, `Engine "${engine}" is not enabled on this server. Available: ${config.engines.join(', ')}`);
    const id = crypto.randomBytes(16).toString('hex');
    const jobDir = path.join(config.dataDir, 'tmp', id);
    await fsp.mkdir(jobDir, { recursive: true });
    try {
      await core.writeEntries(jobDir, files);
      const result = await runner.compile(user.id, { dir: jobDir, main, engine, shellEscape: Boolean(body.shellEscape) });
      const expires = Date.now() + 15 * 60000;
      tmpJobs.set(id, { dir: jobDir, pdfPath: result.pdfPath, logPath: result.logPath, main, expires, userId: user.id });
      return {
        jobId: id, ok: result.ok, hasPdf: result.hasPdf, main, engine, timedOut: result.timedOut, durationMs: result.durationMs,
        diagnostics: result.diagnostics, log: result.log, pdfUrl: result.hasPdf ? `/api/jobs/${id}/pdf` : null, expiresAt: new Date(expires).toISOString(),
      };
    } catch (e) {
      await fsp.rm(jobDir, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  });

  async function sendFile(res, file, type, name) {
    const stat = await fsp.stat(file);
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': stat.size, 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, no-store' });
    fs.createReadStream(file).pipe(res);
  }

  function sendBuffer(res, buf, type, name) {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'private, no-store' });
    res.end(buf);
  }

  // binary routes write directly to `res`
  const rawRoutes = [
    { re: /^\/api\/projects\/([a-f0-9]+)\/archive\.zip$/, handler: async (req, res, user, m) => {
      const meta = requireProject(m[1], user, 'viewer');
      await docs.flushProject(m[1]);
      const entries = (await projects.exportEntries(m[1])).map((e) => ({ path: e.path, data: core.decodeEntry(e) }));
      sendBuffer(res, writeZip(entries), 'application/zip', `${meta.name.replace(/[^\w.-]+/g, '_') || 'project'}.zip`);
    } },
    { re: /^\/api\/projects\/([a-f0-9]+)\/build\/outputs\.zip$/, handler: async (req, res, user, m) => {
      const meta = requireProject(m[1], user, 'viewer');
      if (!meta.lastBuild) throw new HttpError(404, 'This project has not been compiled yet.');
      const main = meta.lastBuild.main;
      const base = path.posix.basename(main).replace(/\.[^./]+$/, '');
      const dirRel = path.posix.dirname(main);
      const dir = path.join(projects.compileDir(m[1]), ...(dirRel === '.' ? [] : dirRel.split('/')));
      const wanted = /\.(pdf|log|aux|bbl|blg|toc|out|lof|lot|bcf|nav|snm|vrb|idx|ind|ilg|glo|gls|fls|fdb_latexmk|run\.xml|synctex\.gz)$/;
      const entries = [];
      for (const name of await fsp.readdir(dir).catch(() => [])) {
        if (name.startsWith(base) && wanted.test(name)) entries.push({ path: name, data: await fsp.readFile(path.join(dir, name)) });
      }
      if (!entries.length) throw new HttpError(404, 'No build output available. Compile the project.');
      sendBuffer(res, writeZip(entries), 'application/zip', `${base}-output.zip`);
    } },
    { re: /^\/api\/projects\/([a-f0-9]+)\/build\/pages$/, handler: async (req, res, user, m) => {
      const meta = requireProject(m[1], user, 'viewer');
      if (!meta.lastBuild) throw new HttpError(404, 'This project has not been compiled yet.');
      const dir = projects.compileDir(m[1]);
      const stamp = path.join(dir, '.pages', '.stamp');
      const wantStamp = meta.lastBuild.at;
      let count;
      const have = fs.existsSync(stamp) ? await fsp.readFile(stamp, 'utf8') : '';
      if (have.startsWith(`${wantStamp}|`)) count = Number(have.split('|')[1]);
      else {
        const main = meta.lastBuild.main;
        const pdfRel = path.posix.join(path.posix.dirname(main), `${path.posix.basename(main).replace(/\.[^./]+$/, '')}.pdf`);
        count = (await runner.renderPages(user.id, { dir, pdfRel })).count;
        await fsp.writeFile(stamp, `${wantStamp}|${count}`);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ count, at: wantStamp }));
    } },
    { re: /^\/api\/projects\/([a-f0-9]+)\/build\/page\/(\d+)\.png$/, handler: async (req, res, user, m) => {
      requireProject(m[1], user, 'viewer');
      const file = path.join(projects.compileDir(m[1]), '.pages', `page-${Number(m[2])}.png`);
      if (!fs.existsSync(file)) throw new HttpError(404, 'Page not available. Request /build/pages first.');
      await sendFile(res, file, 'image/png', `page-${m[2]}.png`);
    } },
    { re: /^\/api\/jobs\/([a-f0-9]{32})\/(pdf|log)$/, handler: async (req, res, user, m) => {
      const job = tmpJobs.get(m[1]);
      if (!job || job.expires < Date.now() || job.userId !== user.id) throw new HttpError(404, 'Job not found or expired. Compile again.');
      const file = m[2] === 'pdf' ? job.pdfPath : job.logPath;
      if (!file || !fs.existsSync(file)) throw new HttpError(404, `No ${m[2]} for this job`);
      await sendFile(res, file, m[2] === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8', `${path.posix.basename(job.main).replace(/\.[^./]+$/, '')}.${m[2]}`);
    } },
    { re: /^\/api\/projects\/([a-f0-9]+)\/build\/(pdf|log)$/, handler: async (req, res, user, m) => {
      const meta = requireProject(m[1], user, 'viewer');
      if (!meta.lastBuild) throw new HttpError(404, 'This project has not been compiled yet.');
      const main = meta.lastBuild.main;
      const base = path.posix.basename(main).replace(/\.[^./]+$/, '');
      const rel = path.posix.join(path.posix.dirname(main), `${base}.${m[2]}`);
      const file = path.join(projects.compileDir(m[1]), ...rel.split('/'));
      if (!fs.existsSync(file)) throw new HttpError(404, `No ${m[2]} available. Compile the project.`);
      await sendFile(res, file, m[2] === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8', `${base}.${m[2]}`);
    } },
  ];

  async function serveStatic(req, res, pathname) {
    if (pathname === '/ot.js') {
      const file = path.join(__dirname, '..', 'core', 'ot.js');
      res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-cache' });
      return res.end(await fsp.readFile(file));
    }
    let rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    rel = path.posix.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const abs = path.join(PUBLIC_DIR, rel);
    if (!abs.startsWith(PUBLIC_DIR + path.sep) && abs !== PUBLIC_DIR) return sendText(res, 403, 'Forbidden');
    try {
      const stat = await fsp.stat(abs);
      if (!stat.isFile()) return sendText(res, 404, 'Not found');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': 'no-cache' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(abs).pipe(res);
    } catch { sendText(res, 404, 'Not found'); }
    return undefined;
  }

  // ---------- request listener ----------
  const server = http.createServer(async (req, res) => {
    securityHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

      if (pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD' && !originAllowed(req)) throw new HttpError(403, 'Cross-site request blocked');
        const user = auth.userForRequest(req);

        for (const r of rawRoutes) {
          const m = r.re.exec(pathname);
          if (m && req.method === 'GET') {
            if (!user) throw new HttpError(401, 'Please sign in.');
            return await r.handler(req, res, user, m);
          }
        }

        const match = routes.find((r) => r.method === req.method && r.re.test(pathname));
        if (!match) throw new HttpError(404, 'Unknown API route');
        if (!match.public && !user) throw new HttpError(401, 'Please sign in.');
        let body = {};
        if (match.raw) {
          body = await readRaw(req);
        } else if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
          const type = String(req.headers['content-type'] || '');
          if (!type.includes('application/json') && Number(req.headers['content-length'] || 0) > 0) throw new HttpError(415, 'Content-Type must be application/json');
          body = await readBody(req);
        }
        const params = match.re.exec(pathname).slice(1);
        const out = await match.handler({ req, res, user, body, params, query: url.searchParams });
        if (out && out.body !== undefined && (out.status || out.headers)) return sendJson(res, out.status || 200, out.body, out.headers || {});
        return sendJson(res, 200, out === undefined ? { ok: true } : out);
      }

      if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, pathname);
      return sendText(res, 405, 'Method not allowed');
    } catch (err) {
      const status = err.status || (err.code === 'INVALID_PROJECT' ? 400 : 500);
      if (status === 500) console.error('request failed', err);
      if (res.headersSent) { res.end(); return undefined; }
      return sendJson(res, status, { error: status === 500 ? 'Internal server error' : err.message }, status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
    }
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') { socket.destroy(); return; }
    if (!originAllowed(req)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    const cookieUser = auth.userForRequest(req);
    const ws = upgrade(req, socket);
    if (ws) hub.attach(ws, cookieUser);
  });

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, job] of tmpJobs) {
      if (job.expires < now) { tmpJobs.delete(id); fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {}); }
    }
    for (const [ip, list] of rateBuckets) {
      const fresh = list.filter((t) => now - t < 60000);
      if (fresh.length) rateBuckets.set(ip, fresh); else rateBuckets.delete(ip);
    }
  }, 30000);
  sweeper.unref();

  async function start() {
    await fsp.rm(path.join(config.dataDir, 'tmp'), { recursive: true, force: true }).catch(() => {});
    await fsp.mkdir(path.join(config.dataDir, 'tmp'), { recursive: true });
    await new Promise((resolve) => server.listen(config.port, config.host, resolve));
    return server.address();
  }

  async function stop() {
    clearInterval(sweeper);
    hub.stop();
    await docs.flushAll();
    await new Promise((resolve) => { server.close(resolve); setTimeout(resolve, 1500).unref(); });
    for (const job of tmpJobs.values()) await fsp.rm(job.dir, { recursive: true, force: true }).catch(() => {});
  }

  return { server, config, auth, projects, docs, hub, runner, start, stop };
}

module.exports = { createServer };

if (require.main === module) {
  const app = createServer();
  app.start().then((addr) => {
    const c = app.config;
    console.log(`TexForge ${core.VERSION} listening on http://${addr.address === '0.0.0.0' ? 'localhost' : addr.address}:${addr.port}`);
    console.log(`Accounts: ${c.auth === 'off' ? 'off (single user)' : `on (sign-up ${c.signup})`} | compiler: ${c.compiler}${c.compiler === 'docker' ? ` (${c.compilerImage})` : ''} | data: ${c.dataDir}`);
  });
  const shutdown = () => app.stop().then(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
