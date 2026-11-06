'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { sanitizeRelativePath, isForbiddenName, extOf } = require('./paths');

const TEXT_EXTENSIONS = new Set([
  'tex', 'ltx', 'bib', 'sty', 'cls', 'clo', 'bst', 'bbx', 'cbx', 'lbx', 'def', 'cfg', 'fd',
  'dtx', 'ins', 'ist', 'txt', 'md', 'csv', 'tsv', 'json', 'tikz', 'pgf', 'svg', 'bbl', 'ldf',
]);

const IGNORED_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', '.vscode', '.idea', '.texforge', '__pycache__']);
const GENERATED_EXTENSIONS = new Set([
  'aux', 'log', 'out', 'toc', 'lof', 'lot', 'fls', 'fdb_latexmk', 'synctex', 'blg', 'bcf',
  'nav', 'snm', 'vrb', 'xdv', 'dvi', 'idx', 'ind', 'ilg', 'glo', 'gls', 'glg', 'acn', 'acr', 'alg',
]);

// A limit of 0 (or Infinity) means "unlimited".
const DEFAULT_LIMITS = { maxFiles: 0, maxFileBytes: 0, maxTotalBytes: 0 };
const over = (value, limit) => limit > 0 && limit !== Infinity && value > limit;

function isTextPath(relPath) {
  return TEXT_EXTENSIONS.has(extOf(relPath));
}

function stripComments(text) {
  return text.split(/\r?\n/).filter((l) => !/^\s*%/.test(l)).join('\n');
}

/**
 * Pick the most likely main .tex file from a list of { path, text? } entries.
 */
function detectMainFile(entries) {
  let best = null;
  let bestScore = -Infinity;
  const texEntries = entries.filter((e) => ['tex', 'ltx'].includes(extOf(e.path)));

  for (const e of texEntries) {
    if (typeof e.text !== 'string') continue;
    const body = stripComments(e.text);
    if (!/\\documentclass/.test(body)) continue;
    let score = 100;
    if (/\\begin\{document\}/.test(body)) score += 50;
    const depth = e.path.split('/').length - 1;
    score -= depth * 10;
    const base = path.posix.basename(e.path).toLowerCase();
    if (base === 'main.tex') score += 30;
    else if (/^(paper|thesis|report|article|document|index|manuscript)\.tex$/.test(base)) score += 15;
    if (/^\s*%\s*!tex\s+root\s*=/im.test(e.text)) score -= 50;
    if (score > bestScore || (score === bestScore && best && e.path < best)) {
      best = e.path;
      bestScore = score;
    }
  }
  if (best) return best;
  const main = texEntries.find((e) => e.path === 'main.tex');
  if (main) return main.path;
  return texEntries.length ? texEntries[0].path : null;
}

/**
 * Choose a TeX engine for a source file.
 * 1. Magic comment: `% !TEX program = xelatex`
 * 2. Package heuristics (fontspec, unicode-math, polyglossia, xeCJK -> xelatex; luacode/\directlua -> lualatex)
 * 3. pdflatex
 */
function detectEngine(text) {
  const magic = /^\s*%\s*!?\s*tex\s+(?:ts-)?program\s*=\s*(\w+)/im.exec(text || '');
  if (magic) {
    const e = magic[1].toLowerCase();
    if (['pdflatex', 'xelatex', 'lualatex'].includes(e)) return e;
  }
  const body = stripComments(text || '');
  if (/\\usepackage(?:\[[^\]]*\])?\{[^}]*(luacode|luatex85|lualatex-math)[^}]*\}|\\directlua/.test(body)) return 'lualatex';
  if (/\\usepackage(?:\[[^\]]*\])?\{[^}]*(fontspec|unicode-math|polyglossia|xeCJK|xltxtra|ctex)[^}]*\}/.test(body)) return 'xelatex';
  return 'pdflatex';
}

function isValidUtf8(buf) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

/** Turn bytes into a transport entry: text for editable text files, base64 otherwise. */
function encodeEntry(relPath, buffer) {
  if (isTextPath(relPath) && isValidUtf8(buffer)) {
    return { path: relPath, text: buffer.toString('utf8') };
  }
  return { path: relPath, base64: buffer.toString('base64') };
}

function decodeEntry(entry) {
  if (typeof entry.text === 'string') return Buffer.from(entry.text, 'utf8');
  if (typeof entry.base64 === 'string') return Buffer.from(entry.base64, 'base64');
  throw new Error(`File ${entry.path} has neither text nor base64 content`);
}

/**
 * Validate a list of transport entries. Returns normalised entries.
 * Throws an Error with .code = 'INVALID_PROJECT' on any violation.
 */
function validateEntries(entries, limits = {}, options = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const fail = (msg) => {
    const err = new Error(msg);
    err.code = 'INVALID_PROJECT';
    return err;
  };
  if (!Array.isArray(entries) || entries.length === 0) throw fail('files must be a non-empty array');
  if (over(entries.length, lim.maxFiles)) throw fail(`Too many files (max ${lim.maxFiles})`);
  const seen = new Set();
  let total = 0;
  const out = [];
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') throw fail('Invalid file entry');
    let rel;
    try {
      rel = sanitizeRelativePath(raw.path);
    } catch (e) {
      throw fail(e.message);
    }
    if (!options.allowLatexmkrc && isForbiddenName(rel)) throw fail(`File name not allowed: ${rel}`);
    const key = rel.toLowerCase();
    if (seen.has(key)) throw fail(`Duplicate file: ${rel}`);
    seen.add(key);
    let size;
    if (typeof raw.text === 'string') size = Buffer.byteLength(raw.text, 'utf8');
    else if (typeof raw.base64 === 'string') size = Math.floor((raw.base64.length * 3) / 4);
    else throw fail(`File ${rel} has neither text nor base64 content`);
    if (over(size, lim.maxFileBytes)) throw fail(`File too large: ${rel}`);
    total += size;
    if (over(total, lim.maxTotalBytes)) throw fail('Project too large');
    out.push(typeof raw.text === 'string' ? { path: rel, text: raw.text } : { path: rel, base64: raw.base64 });
  }
  return out;
}

async function writeEntries(dir, entries) {
  for (const entry of entries) {
    const rel = sanitizeRelativePath(entry.path);
    const target = path.join(dir, ...rel.split('/'));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, decodeEntry(entry));
  }
}

/**
 * Read a directory into transport entries (used by the CLI and VS Code extension for remote compiles).
 * Symlinks are never followed. Build artefacts and VCS folders are skipped.
 */
async function collectProjectFiles(dir, options = {}) {
  const lim = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
  const skipPdfBasenames = new Set((options.skipPdfFor || []).map((m) => m.replace(/\.[^./]+$/, '').toLowerCase()));
  const entries = [];
  let total = 0;
  const tooBig = (msg) => {
    const err = new Error(msg);
    err.code = 'INVALID_PROJECT';
    return err;
  };

  async function walk(abs, rel) {
    const items = await fsp.readdir(abs, { withFileTypes: true });
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      const childAbs = path.join(abs, item.name);
      if (item.isDirectory()) {
        if (IGNORED_DIRS.has(item.name)) continue;
        await walk(childAbs, childRel);
        continue;
      }
      if (!item.isFile()) continue;
      const lower = childRel.toLowerCase();
      const ext = extOf(childRel);
      if (GENERATED_EXTENSIONS.has(ext) || lower.endsWith('.synctex.gz') || lower.endsWith('.run.xml')) continue;
      if (isForbiddenName(childRel) || childRel === '.texforge.json') continue;
      if (ext === 'pdf' && skipPdfBasenames.has(childRel.replace(/\.[^./]+$/, '').toLowerCase())) continue;
      const stat = await fsp.stat(childAbs);
      if (over(stat.size, lim.maxFileBytes)) throw tooBig(`File too large to upload: ${childRel}`);
      total += stat.size;
      if (over(entries.length + 1, lim.maxFiles) || over(total, lim.maxTotalBytes)) {
        throw tooBig('Project is too large to send to the server (too many files or bytes)');
      }
      entries.push(encodeEntry(childRel, await fsp.readFile(childAbs)));
    }
  }

  await walk(dir, '');
  return entries;
}

module.exports = {
  DEFAULT_LIMITS,
  over,
  isTextPath,
  detectMainFile,
  detectEngine,
  encodeEntry,
  decodeEntry,
  validateEntries,
  writeEntries,
  collectProjectFiles,
};
