#!/usr/bin/env node
'use strict';

/**
 * Copies the shared core (src/core) and the built-in templates into extension/
 * so the VS Code extension is self-contained when packaged.
 * Run `npm run sync:extension` after changing src/core or templates/.
 * Use --check in CI to fail if the copies are out of date.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const checkOnly = process.argv.includes('--check');
const pairs = [
  [path.join(root, 'src', 'core'), path.join(root, 'extension', 'lib', 'core')],
  [path.join(root, 'templates'), path.join(root, 'extension', 'templates')],
];

function listFiles(dir, base = dir) {
  const out = [];
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, item.name);
    if (item.isDirectory()) out.push(...listFiles(abs, base));
    else out.push(path.relative(base, abs));
  }
  return out.sort();
}

let stale = false;
for (const [src, dst] of pairs) {
  const srcFiles = listFiles(src);
  if (checkOnly) {
    const dstFiles = fs.existsSync(dst) ? listFiles(dst) : [];
    const same = JSON.stringify(srcFiles) === JSON.stringify(dstFiles)
      && srcFiles.every((f) => fs.readFileSync(path.join(src, f)).equals(fs.readFileSync(path.join(dst, f))));
    if (!same) {
      console.error(`Out of date: ${path.relative(root, dst)} (run: npm run sync:extension)`);
      stale = true;
    }
    continue;
  }
  fs.rmSync(dst, { recursive: true, force: true });
  for (const f of srcFiles) {
    fs.mkdirSync(path.dirname(path.join(dst, f)), { recursive: true });
    fs.copyFileSync(path.join(src, f), path.join(dst, f));
  }
  console.log(`Synced ${path.relative(root, src)} -> ${path.relative(root, dst)} (${srcFiles.length} files)`);
}
process.exit(stale ? 1 : 0);
