'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const core = require('../core');

const ROLE_RANK = { viewer: 1, editor: 2, owner: 3 };

class Projects {
  /** hooks.onTree(projectId, event) is called when the file tree changes. */
  constructor(config, auth, hooks = {}) {
    this.config = config;
    this.auth = auth;
    this.hooks = hooks;
    this.root = path.join(config.dataDir, 'projects');
    fs.mkdirSync(this.root, { recursive: true });
    this.metas = new Map();
    for (const item of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(this.root, item.name, 'meta.json'), 'utf8'));
        this.metas.set(meta.id, meta);
      } catch { /* not a project folder */ }
    }
  }

  // ---------- paths ----------
  dir(pid) { return path.join(this.root, pid); }
  filesDir(pid) { return path.join(this.dir(pid), 'files'); }
  compileDir(pid) { return path.join(this.dir(pid), 'compile'); }

  absFile(pid, rel) {
    const safe = core.sanitizeRelativePath(rel);
    const abs = path.join(this.filesDir(pid), ...safe.split('/'));
    if (!abs.startsWith(this.filesDir(pid) + path.sep)) throw Object.assign(new Error('Unsafe path'), { status: 400 });
    return { safe, abs };
  }

  // ---------- metadata ----------
  get(pid) { return this.metas.get(pid) || null; }

  roleOf(pid, userId) {
    const meta = this.get(pid);
    if (!meta) return null;
    if (meta.ownerId === userId) return 'owner';
    return meta.members[userId] || null;
  }

  can(pid, userId, needed) {
    const role = this.roleOf(pid, userId);
    return Boolean(role) && ROLE_RANK[role] >= ROLE_RANK[needed];
  }

  async saveMeta(meta) {
    meta.updated = new Date().toISOString();
    await fsp.mkdir(this.dir(meta.id), { recursive: true });
    const tmp = path.join(this.dir(meta.id), `meta.json.${process.pid}.tmp`);
    await fsp.writeFile(tmp, JSON.stringify(meta, null, 2));
    await fsp.rename(tmp, path.join(this.dir(meta.id), 'meta.json'));
    this.metas.set(meta.id, meta);
  }

  summary(meta, userId) {
    return {
      id: meta.id, name: meta.name, role: this.roleOf(meta.id, userId),
      owner: this.auth.publicUser(this.auth.findById(meta.ownerId)),
      main: meta.main || '', engine: meta.engine || 'auto', lastBuild: meta.lastBuild || null,
      updated: meta.updated, created: meta.created, memberCount: Object.keys(meta.members).length + 1,
    };
  }

  list(userId) {
    return [...this.metas.values()]
      .filter((m) => this.roleOf(m.id, userId))
      .sort((a, b) => String(b.updated).localeCompare(String(a.updated)))
      .map((m) => this.summary(m, userId));
  }

  details(pid, userId) {
    const meta = this.get(pid);
    const members = [
      { user: this.auth.publicUser(this.auth.findById(meta.ownerId)), role: 'owner' },
      ...Object.entries(meta.members).map(([id, role]) => ({ user: this.auth.publicUser(this.auth.findById(id)), role })),
    ].filter((m) => m.user);
    const isOwner = this.roleOf(pid, userId) === 'owner';
    return {
      ...this.summary(meta, userId),
      members,
      shareLinks: isOwner ? Object.entries(meta.shareLinks || {}).map(([token, v]) => ({ token, role: v.role, created: v.created })) : [],
    };
  }

  async create(user, name, entries = []) {
    const id = crypto.randomBytes(8).toString('hex');
    const meta = {
      id, name: String(name || 'Untitled project').slice(0, 120), ownerId: user.id, members: {}, shareLinks: {},
      created: new Date().toISOString(), updated: new Date().toISOString(), main: '', engine: 'auto',
    };
    await fsp.mkdir(this.filesDir(id), { recursive: true });
    await fsp.mkdir(this.compileDir(id), { recursive: true });
    const valid = entries.length ? core.validateEntries(entries, this.config.limits, { allowLatexmkrc: this.config.allowLatexmkrc }) : [];
    await core.writeEntries(this.filesDir(id), valid);
    await this.saveMeta(meta);
    return meta;
  }

  async remove(pid) {
    this.metas.delete(pid);
    await fsp.rm(this.dir(pid), { recursive: true, force: true });
  }

  // ---------- members and sharing ----------
  async setMember(pid, userId, role) {
    const meta = this.get(pid);
    if (userId === meta.ownerId) throw Object.assign(new Error('The owner cannot be changed.'), { status: 400 });
    if (!['viewer', 'editor'].includes(role)) throw Object.assign(new Error('Role must be viewer or editor.'), { status: 400 });
    meta.members[userId] = role;
    await this.saveMeta(meta);
  }

  async removeMember(pid, userId) {
    const meta = this.get(pid);
    delete meta.members[userId];
    await this.saveMeta(meta);
  }

  async createShareLink(pid, role) {
    if (!['viewer', 'editor'].includes(role)) throw Object.assign(new Error('Role must be viewer or editor.'), { status: 400 });
    const meta = this.get(pid);
    const token = crypto.randomBytes(18).toString('hex');
    meta.shareLinks = meta.shareLinks || {};
    meta.shareLinks[token] = { role, created: new Date().toISOString() };
    await this.saveMeta(meta);
    return token;
  }

  async revokeShareLink(pid, token) {
    const meta = this.get(pid);
    if (meta.shareLinks) delete meta.shareLinks[token];
    await this.saveMeta(meta);
  }

  findByShareToken(token) {
    for (const meta of this.metas.values()) {
      const link = meta.shareLinks && meta.shareLinks[token];
      if (link) return { meta, role: link.role };
    }
    return null;
  }

  // ---------- files ----------
  async listFiles(pid) {
    const out = [];
    const base = this.filesDir(pid);
    async function walk(dir, rel) {
      let items = [];
      try { items = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const item of items) {
        if (item.isSymbolicLink()) continue;
        const childRel = rel ? `${rel}/${item.name}` : item.name;
        if (item.isDirectory()) await walk(path.join(dir, item.name), childRel);
        else if (item.isFile()) {
          const stat = await fsp.stat(path.join(dir, item.name));
          out.push({ path: childRel, size: stat.size, text: core.isTextPath(childRel) });
        }
      }
    }
    await walk(base, '');
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  async readFile(pid, rel) {
    const { abs } = this.absFile(pid, rel);
    return fsp.readFile(abs);
  }

  async exists(pid, rel) {
    const { abs } = this.absFile(pid, rel);
    return fs.existsSync(abs);
  }

  async writeFile(pid, rel, buffer, { silent = false } = {}) {
    const { safe, abs } = this.absFile(pid, rel);
    if (core.isForbiddenName(safe) && !this.config.allowLatexmkrc) throw Object.assign(new Error(`File name not allowed: ${safe}`), { status: 400 });
    const existed = fs.existsSync(abs);
    if (core.over(buffer.length, this.config.limits.maxFileBytes)) throw Object.assign(new Error('File too large'), { status: 413 });
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const tmp = `${abs}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, buffer);
    await fsp.rename(tmp, abs);
    if (!silent && !existed && this.hooks.onTree) this.hooks.onTree(pid, { event: 'created', path: safe });
    return { path: safe, created: !existed };
  }

  async deleteFile(pid, rel) {
    const { safe, abs } = this.absFile(pid, rel);
    await fsp.rm(abs, { force: true });
    // remove now-empty parent folders (never the root)
    let dir = path.dirname(abs);
    while (dir.startsWith(this.filesDir(pid) + path.sep)) {
      try { await fsp.rmdir(dir); } catch { break; }
      dir = path.dirname(dir);
    }
    if (this.hooks.onTree) this.hooks.onTree(pid, { event: 'deleted', path: safe });
  }

  async renameFile(pid, from, to) {
    const a = this.absFile(pid, from);
    const b = this.absFile(pid, to);
    if (!fs.existsSync(a.abs)) throw Object.assign(new Error('File not found'), { status: 404 });
    if (fs.existsSync(b.abs)) throw Object.assign(new Error('A file with that name already exists'), { status: 409 });
    await fsp.mkdir(path.dirname(b.abs), { recursive: true });
    await fsp.rename(a.abs, b.abs);
    const meta = this.get(pid);
    if (meta.main === a.safe) { meta.main = b.safe; await this.saveMeta(meta); }
    if (this.hooks.onTree) this.hooks.onTree(pid, { event: 'renamed', path: a.safe, to: b.safe });
  }

  async exportEntries(pid) {
    const entries = [];
    for (const f of await this.listFiles(pid)) entries.push(core.encodeEntry(f.path, await this.readFile(pid, f.path)));
    return entries;
  }

  // ---------- compile directory (kept between builds so latexmk can reuse aux files) ----------
  async syncCompileDir(pid) {
    const src = this.filesDir(pid);
    const dst = this.compileDir(pid);
    await fsp.mkdir(dst, { recursive: true });
    const manifestPath = path.join(dst, '.texforge-manifest.json');
    let previous = [];
    try { previous = JSON.parse(await fsp.readFile(manifestPath, 'utf8')); } catch { /* first build */ }
    const files = await this.listFiles(pid);
    const present = new Set(files.map((f) => f.path));
    for (const rel of previous) {
      if (!present.has(rel)) await fsp.rm(path.join(dst, ...rel.split('/')), { force: true });
    }
    for (const f of files) {
      const from = path.join(src, ...f.path.split('/'));
      const to = path.join(dst, ...f.path.split('/'));
      const a = await fsp.stat(from);
      let same = false;
      try {
        const b = await fsp.stat(to);
        same = b.size === a.size && Math.abs(b.mtimeMs - a.mtimeMs) < 1;
      } catch { /* missing */ }
      if (same) continue;
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.copyFile(from, to);
      await fsp.utimes(to, a.atime, a.mtime);
    }
    await fsp.writeFile(manifestPath, JSON.stringify([...present]));
    return dst;
  }
}

module.exports = { Projects, ROLE_RANK };
