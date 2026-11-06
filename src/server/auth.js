'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { JsonFile } = require('./store');
const path = require('node:path');

const scrypt = promisify(crypto.scrypt);
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const DUMMY_HASH = ['scrypt', '16384', '00'.repeat(16), '00'.repeat(64)].join('$');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080', '#9a6324', '#800000', '#808000', '#000075', '#f032e6', '#469990'];
const colorFor = (id) => COLORS[parseInt(sha256(id).slice(0, 6), 16) % COLORS.length];

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('hex')}$${key.toString('hex')}`;
}

async function verifyPassword(password, stored) {
  const [alg, n, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyHex, 'hex');
  const key = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, { N: Number(n), r: 8, p: 1 });
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

class Auth {
  constructor(config) {
    this.config = config;
    this.users = new JsonFile(path.join(config.dataDir, 'users.json'), { users: [] });
    this.sessions = new JsonFile(path.join(config.dataDir, 'sessions.json'), { tokens: {} });
    this.attempts = new Map();
    if (config.auth === 'off') this.localUser = this.ensureLocalUser();
  }

  ensureLocalUser() {
    let u = this.users.data.users.find((x) => x.username === 'local');
    if (!u) {
      u = { id: crypto.randomBytes(8).toString('hex'), username: 'local', passHash: '', admin: true, created: new Date().toISOString() };
      this.users.data.users.push(u);
      this.users.save();
    }
    return u;
  }

  publicUser(u) {
    return u ? { id: u.id, username: u.username, admin: Boolean(u.admin), color: colorFor(u.id) } : null;
  }

  findByUsername(username) {
    const name = String(username || '').trim().toLowerCase();
    return this.users.data.users.find((u) => u.username === name) || null;
  }

  findById(id) {
    return this.users.data.users.find((u) => u.id === id) || null;
  }

  throttled(key) {
    const limit = this.config.loginAttemptsPerMin;
    if (!limit) return false;
    const now = Date.now();
    const list = (this.attempts.get(key) || []).filter((t) => now - t < 60000);
    if (list.length >= limit) { this.attempts.set(key, list); return true; }
    list.push(now);
    this.attempts.set(key, list);
    return false;
  }

  async register(username, password) {
    const name = String(username || '').trim().toLowerCase();
    if (!USERNAME_RE.test(name)) throw Object.assign(new Error('Username must be 3-32 characters: letters, numbers, dot, dash, underscore.'), { status: 400 });
    if (typeof password !== 'string' || password.length < 8) throw Object.assign(new Error('Password must be at least 8 characters.'), { status: 400 });
    const first = this.users.data.users.filter((u) => u.username !== 'local').length === 0;
    if (!first && this.config.signup === 'closed') throw Object.assign(new Error('Sign-up is closed on this server. Ask an administrator for an account.'), { status: 403 });
    if (this.findByUsername(name)) throw Object.assign(new Error('That username is taken.'), { status: 409 });
    const user = { id: crypto.randomBytes(8).toString('hex'), username: name, passHash: await hashPassword(password), admin: first, created: new Date().toISOString() };
    this.users.data.users.push(user);
    await this.users.save();
    return user;
  }

  async login(username, password, ip) {
    if (this.throttled(`${ip}|${String(username).toLowerCase()}`)) {
      throw Object.assign(new Error('Too many attempts. Wait a minute and try again.'), { status: 429 });
    }
    const user = this.findByUsername(username);
    // Always run a hash so response time does not reveal which usernames exist.
    const ok = await verifyPassword(String(password || ''), user && user.passHash ? user.passHash : DUMMY_HASH) && Boolean(user && user.passHash);
    if (!ok) throw Object.assign(new Error('Wrong username or password.'), { status: 401 });
    return user;
  }

  async issueToken(user, kind = 'session', label = '') {
    const token = crypto.randomBytes(32).toString('hex');
    this.sessions.data.tokens[sha256(token)] = { userId: user.id, kind, label, created: Date.now() };
    await this.sessions.save();
    return token;
  }

  async revokeToken(token) {
    const key = sha256(token);
    if (this.sessions.data.tokens[key]) {
      delete this.sessions.data.tokens[key];
      await this.sessions.save();
    }
  }

  userForToken(token) {
    if (!token) return null;
    const rec = this.sessions.data.tokens[sha256(token)];
    if (!rec) return null;
    if (rec.kind === 'session' && Date.now() - rec.created > this.config.sessionDays * 86400000) return null;
    return this.findById(rec.userId);
  }

  /** Resolve the user for an HTTP request: bearer token, then session cookie. */
  userForRequest(req) {
    if (this.config.auth === 'off') return this.localUser;
    const header = String(req.headers.authorization || '');
    if (header.startsWith('Bearer ')) return this.userForToken(header.slice(7));
    return this.userForToken(this.cookieToken(req));
  }

  cookieToken(req) {
    const cookie = String(req.headers.cookie || '');
    const m = /(?:^|;\s*)tf_session=([a-f0-9]{64})/.exec(cookie);
    return m ? m[1] : '';
  }

  cookieHeader(token) {
    const maxAge = this.config.sessionDays * 86400;
    return `tf_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${this.config.cookieSecure ? '; Secure' : ''}`;
  }

  clearCookieHeader() {
    return `tf_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${this.config.cookieSecure ? '; Secure' : ''}`;
  }
}

module.exports = { Auth, colorFor };
