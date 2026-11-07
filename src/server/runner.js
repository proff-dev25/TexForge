'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const core = require('../core');

/** Fair scheduler: limits concurrent jobs and never lets one user occupy every slot. */
class Scheduler {
  constructor(maxConcurrent, maxQueuePerUser) {
    this.max = maxConcurrent;
    this.maxQueuePerUser = maxQueuePerUser;
    this.running = new Map(); // userId -> count
    this.total = 0;
    this.queue = [];
  }

  pendingFor(userId) { return this.queue.filter((q) => q.userId === userId).length; }

  async run(userId, fn, key = null) {
    if (!this.canStart(userId)) {
      if (this.pendingFor(userId) >= this.maxQueuePerUser) {
        throw Object.assign(new Error('You already have several compiles waiting. Wait for them to finish.'), { status: 429 });
      }
      await new Promise((resolve, reject) => this.queue.push({ userId, key, resolve, reject }));
    } else {
      this.take(userId);
    }
    try { return await fn(); } finally { this.release(userId); }
  }

  /** Remove waiting jobs for `key`. Returns how many were removed. */
  cancelQueued(key) {
    let n = 0;
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      if (this.queue[i].key === key) {
        const [q] = this.queue.splice(i, 1);
        q.reject(Object.assign(new Error('Compilation was stopped.'), { code: 'CANCELLED' }));
        n += 1;
      }
    }
    return n;
  }

  canStart(userId) { return this.total < this.max && !(this.running.get(userId) > 0); }

  take(userId) { this.total += 1; this.running.set(userId, (this.running.get(userId) || 0) + 1); }

  release(userId) {
    this.total -= 1;
    const n = (this.running.get(userId) || 1) - 1;
    if (n <= 0) this.running.delete(userId); else this.running.set(userId, n);
    for (let i = 0; i < this.queue.length && this.total < this.max; i += 1) {
      const q = this.queue[i];
      if (this.running.get(q.userId) > 0) continue;
      this.queue.splice(i, 1);
      this.take(q.userId);
      q.resolve();
      i -= 1;
    }
  }
}

class Runner {
  constructor(config) {
    this.config = config;
    this.scheduler = new Scheduler(config.maxConcurrent, config.maxQueuePerUser);
    this.active = new Map(); // key -> cancel function
  }

  isRunning(key) { return this.active.has(key); }

  /** Stop a running or waiting compile for `key`. Returns true if something was stopped. */
  cancel(key) {
    const queued = this.scheduler.cancelQueued(key);
    const kill = this.active.get(key);
    if (kill) kill();
    return queued > 0 || Boolean(kill);
  }

  /** Map a path inside dataDir to the path the Docker daemon sees on the host. */
  hostPath(p) {
    const { dataDir, hostDataDir } = this.config;
    if (!hostDataDir) return p;
    const rel = path.relative(dataDir, p).split(path.sep);
    if (/^[A-Za-z]:[\\/]/.test(hostDataDir)) return path.win32.join(hostDataDir, ...rel); // Docker Desktop on Windows
    return path.posix.join(hostDataDir, ...rel);
  }

  /** Make the project's compile folder usable by the unprivileged user inside the container. */
  async prepareDir(dir, uid, gid) {
    if (typeof process.getuid !== 'function') return; // Windows: Docker Desktop handles permissions
    const self = process.getuid();
    const walk = async (p) => {
      const stat = await fsp.lstat(p);
      if (stat.isSymbolicLink()) return;
      if (self === 0) await fsp.chown(p, uid, gid).catch(() => {});
      else if (self !== uid) await fsp.chmod(p, stat.isDirectory() ? 0o777 : 0o666).catch(() => {});
      if (stat.isDirectory()) for (const name of await fsp.readdir(p)) await walk(path.join(p, name));
    };
    await walk(dir);
  }

  /** `docker run` arguments shared by compiles and page rendering (everything up to the image name). */
  async dockerBase(dir, name) {
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const uid = typeof process.getuid === 'function' && !isRoot ? process.getuid() : this.config.compileUid;
    const gid = typeof process.getgid === 'function' && !isRoot ? process.getgid() : this.config.compileUid;
    await this.prepareDir(dir, uid, gid);
    const args = [
      'run', '--rm', '--name', name,
      '--network', 'none',
      '--user', `${uid}:${gid}`,
      '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges',
      '--read-only',
      '--tmpfs', '/tmp:rw,exec,size=2g',
      '-e', 'HOME=/work/.texhome',
      '-e', 'max_print_line=1000', '-e', 'error_line=254', '-e', 'half_error_line=238',
      '-v', `${this.hostPath(dir)}:/work`,
      '-w', '/work',
    ];
    if (this.config.dockerPids > 0) args.push('--pids-limit', String(this.config.dockerPids));
    if (this.config.dockerMemory) args.push('--memory', this.config.dockerMemory);
    if (this.config.dockerCpus > 0) args.push('--cpus', String(this.config.dockerCpus));
    return args;
  }

  /**
   * Compile `dir` (already containing the project files). Same result shape as core.compileProject.
   * opts.key identifies the project so the compile can be stopped.
   */
  compile(userId, opts) {
    const job = () => (this.config.compiler === 'docker' ? this.compileDocker(opts) : this.compileLocal(opts));
    return this.scheduler.run(userId, job, opts.key || null);
  }

  async compileLocal({ dir, main, engine, shellEscape, key }) {
    await fsp.mkdir(this.config.homeDir, { recursive: true });
    try {
      return await core.compileProject({
        dir, main, engine, shellEscape: Boolean(shellEscape) && this.config.allowShellEscape,
        timeoutMs: this.config.compileTimeoutMs || 0x7fffffff, sandbox: true, homeDir: this.config.homeDir,
        latexmkPath: this.config.latexmkPath || undefined,
        onSpawn: (kill) => { if (key) this.active.set(key, kill); },
      });
    } finally { if (key) this.active.delete(key); }
  }

  async compileDocker({ dir, main, engine, shellEscape, key }) {
    const safeMain = core.sanitizeRelativePath(main);
    if (!core.ENGINES.includes(engine)) throw new Error(`Unsupported engine: ${engine}`);
    const mainDir = path.posix.dirname(safeMain);
    const base = path.posix.basename(safeMain).replace(/\.[^./]+$/, '');
    const absPdf = path.join(dir, ...path.posix.join(mainDir, `${base}.pdf`).split('/'));
    const absLog = path.join(dir, ...path.posix.join(mainDir, `${base}.log`).split('/'));
    await fsp.rm(absPdf, { force: true }).catch(() => {});
    await fsp.mkdir(path.join(dir, '.texhome'), { recursive: true });

    const name = `texforge-${crypto.randomBytes(6).toString('hex')}`;
    const args = await this.dockerBase(dir, name);
    args.push(
      this.config.compilerImage,
      'latexmk',
      ...core.buildArgs({
        engine, main: safeMain, shellEscape: Boolean(shellEscape) && this.config.allowShellEscape,
        keepGoing: true, allowLatexmkrc: this.config.allowLatexmkrc,
      }),
    );

    const started = Date.now();
    let timedOut = false;
    let cancelled = false;
    let stderr = '';
    let spawnError = null;
    const removeContainer = () => spawn(this.config.dockerBin, ['rm', '-f', name], { stdio: 'ignore' }).on('error', () => {});
    const exitCode = await new Promise((resolve) => {
      let child;
      try {
        child = spawn(this.config.dockerBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (err) { spawnError = err; resolve(-1); return; }
      if (key) this.active.set(key, () => { cancelled = true; removeContainer(); });
      child.stderr.on('data', (c) => { if (stderr.length < 20000) stderr += c.toString('utf8'); });
      let timer = null;
      if (this.config.compileTimeoutMs > 0) timer = setTimeout(() => { timedOut = true; removeContainer(); }, this.config.compileTimeoutMs);
      child.on('error', (err) => { spawnError = err; if (timer) clearTimeout(timer); resolve(-1); });
      child.on('close', (code) => { if (timer) clearTimeout(timer); resolve(code === null ? -1 : code); });
    });
    if (key) this.active.delete(key);

    if (spawnError) {
      return this.failure(`Could not run Docker: ${spawnError.message}. Is the Docker CLI installed and the socket mounted?`, safeMain, engine);
    }
    let logText = '';
    try { logText = await fsp.readFile(absLog, 'utf8'); } catch { logText = stderr; }
    const diagnostics = core.parseLog(logText, { mainDir });
    const hasPdf = fs.existsSync(absPdf);
    const hasError = diagnostics.some((d) => d.severity === 'error');
    if (cancelled) diagnostics.unshift({ severity: 'error', file: null, line: null, context: null, count: 1, message: 'Compilation was stopped.', hint: null });
    if (timedOut) {
      diagnostics.unshift({
        severity: 'error', file: null, line: null, context: null, count: 1,
        message: `Compilation stopped after ${Math.round(this.config.compileTimeoutMs / 1000)} seconds`,
        hint: 'Look for an infinite loop or a very heavy figure. The operator can raise TEXFORGE_COMPILE_TIMEOUT_S (0 = no limit).',
      });
    }
    if (!hasPdf && !hasError && !timedOut && !cancelled) {
      const dockerProblem = /Unable to find image|No such image|pull access denied/i.test(stderr)
        ? `The compiler image "${this.config.compilerImage}" is not available. Build it with: docker compose build compiler-image`
        : `Compile exited with code ${exitCode} and produced no PDF${stderr ? `: ${stderr.trim().split('\n').pop()}` : ''}`;
      diagnostics.unshift({ severity: 'error', file: null, line: null, context: null, count: 1, message: dockerProblem, hint: null });
    }
    return {
      ok: exitCode === 0 && hasPdf && !hasError && !timedOut && !cancelled, exitCode, timedOut, cancelled, hasPdf, main: safeMain, engine,
      pdfPath: hasPdf ? absPdf : null, logPath: fs.existsSync(absLog) ? absLog : null,
      log: logText || stderr, diagnostics, durationMs: Date.now() - started,
    };
  }

  /**
   * Render the PDF to page images (PNG) for the built-in previews that cannot show a PDF themselves
   * (VS Code). Output: <dir>/.pages/page-N.png. Returns { count } or throws.
   */
  renderPages(userId, { dir, pdfRel, dpi = 110 }) {
    return this.scheduler.run(userId, async () => {
      const pagesDir = path.join(dir, '.pages');
      await fsp.rm(pagesDir, { recursive: true, force: true });
      await fsp.mkdir(pagesDir, { recursive: true });
      const pdfAbs = path.join(dir, ...pdfRel.split('/'));
      if (!fs.existsSync(pdfAbs)) throw Object.assign(new Error('No PDF to preview. Compile first.'), { status: 404 });
      let cmd; let args;
      if (this.config.compiler === 'docker') {
        const name = `texforge-pages-${crypto.randomBytes(6).toString('hex')}`;
        cmd = this.config.dockerBin;
        args = [...(await this.dockerBase(dir, name)), this.config.compilerImage, 'pdftoppm', '-r', String(dpi), '-png', `/work/${pdfRel}`, '/work/.pages/page'];
      } else {
        cmd = 'pdftoppm';
        args = ['-r', String(dpi), '-png', pdfAbs, path.join(pagesDir, 'page')];
      }
      await new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        child.stderr.on('data', (c) => { if (err.length < 4000) err += c; });
        child.on('error', (e) => reject(Object.assign(new Error(e.code === 'ENOENT' ? 'Page previews need poppler (pdftoppm) on the server.' : e.message), { status: 501 })));
        child.on('close', (code) => (code === 0 ? resolve() : reject(Object.assign(new Error(`Could not render pages: ${err.trim().split('\n').pop() || code}`), { status: 500 }))));
      });
      const files = (await fsp.readdir(pagesDir)).filter((f) => /^page-\d+\.png$/.test(f));
      for (const f of files) {
        const n = Number(/(\d+)/.exec(f)[1]);
        await fsp.rename(path.join(pagesDir, f), path.join(pagesDir, `page-${n}.png`)).catch(() => {});
      }
      return { count: files.length };
    });
  }

  failure(message, main, engine) {
    return {
      ok: false, exitCode: -1, timedOut: false, cancelled: false, hasPdf: false, main, engine, pdfPath: null, logPath: null, log: message,
      diagnostics: [{ severity: 'error', file: null, line: null, context: null, count: 1, message, hint: null }], durationMs: 0,
    };
  }
}

module.exports = { Runner, Scheduler };
