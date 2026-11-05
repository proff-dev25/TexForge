'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { encodeEntry, writeEntries } = require('./files');
const { sanitizeRelativePath, isForbiddenName } = require('./paths');

const BUILTIN_DIR = path.join(__dirname, '..', '..', 'templates');
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function templateDirs(extraDirs = []) {
  return [BUILTIN_DIR, ...extraDirs.filter(Boolean)];
}

async function readMeta(dir) {
  const raw = await fsp.readFile(path.join(dir, 'template.json'), 'utf8');
  const meta = JSON.parse(raw);
  if (!meta.name || !meta.main) throw new Error('template.json needs "name" and "main"');
  return meta;
}

async function listTemplates(dirs = templateDirs()) {
  const out = [];
  const seen = new Set();
  for (const root of dirs) {
    let items = [];
    try {
      items = await fsp.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of items) {
      if (!item.isDirectory() || !ID_RE.test(item.name) || seen.has(item.name)) continue;
      try {
        const meta = await readMeta(path.join(root, item.name));
        seen.add(item.name);
        out.push({
          id: item.name,
          name: meta.name,
          description: meta.description || '',
          main: meta.main,
          engine: meta.engine || 'pdflatex',
          tags: meta.tags || [],
        });
      } catch {
        /* skip broken template */
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function findTemplateDir(id, dirs) {
  if (!ID_RE.test(id)) return null;
  for (const root of dirs) {
    const dir = path.join(root, id);
    if (fs.existsSync(path.join(dir, 'template.json'))) return dir;
  }
  return null;
}

async function readTemplate(id, dirs = templateDirs()) {
  const dir = await findTemplateDir(id, dirs);
  if (!dir) return null;
  const meta = await readMeta(dir);
  const files = [];
  async function walk(abs, rel) {
    for (const item of await fsp.readdir(abs, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) await walk(path.join(abs, item.name), childRel);
      else if (item.isFile() && childRel !== 'template.json') {
        let safe;
        try {
          safe = sanitizeRelativePath(childRel);
        } catch {
          continue;
        }
        if (isForbiddenName(safe)) continue;
        files.push(encodeEntry(safe, await fsp.readFile(path.join(abs, item.name))));
      }
    }
  }
  await walk(dir, '');
  return {
    meta: { id, name: meta.name, description: meta.description || '', main: meta.main, engine: meta.engine || 'pdflatex', tags: meta.tags || [] },
    files,
  };
}

/** Copy a template into a directory (used by `texforge new`). */
async function installTemplate(id, targetDir, { dirs = templateDirs(), force = false } = {}) {
  const tpl = await readTemplate(id, dirs);
  if (!tpl) {
    const err = new Error(`Unknown template: ${id}`);
    err.code = 'UNKNOWN_TEMPLATE';
    throw err;
  }
  if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0 && !force) {
    const err = new Error(`Directory is not empty: ${targetDir} (use --force to overwrite)`);
    err.code = 'DIR_NOT_EMPTY';
    throw err;
  }
  await fsp.mkdir(targetDir, { recursive: true });
  await writeEntries(targetDir, tpl.files);
  return tpl.meta;
}

module.exports = { BUILTIN_DIR, templateDirs, listTemplates, readTemplate, installTemplate };
