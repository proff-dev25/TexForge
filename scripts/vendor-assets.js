#!/usr/bin/env node
'use strict';

/**
 * Downloads the browser libraries (CodeMirror, JSZip) into public/vendor so the web UI works offline.
 * The Docker image runs this at build time. If it cannot download, the UI falls back to cdnjs at runtime.
 */
const fs = require('node:fs');
const path = require('node:path');

const CDN = 'https://cdnjs.cloudflare.com/ajax/libs';
const FILES = {
  'codemirror.min.js': 'codemirror/5.65.16/codemirror.min.js',
  'codemirror.min.css': 'codemirror/5.65.16/codemirror.min.css',
  'stex.min.js': 'codemirror/5.65.16/mode/stex/stex.min.js',
  'material-darker.min.css': 'codemirror/5.65.16/theme/material-darker.min.css',
  'jszip.min.js': 'jszip/3.10.1/jszip.min.js',
};

(async () => {
  const dir = path.join(__dirname, '..', 'public', 'vendor');
  fs.mkdirSync(dir, { recursive: true });
  let failed = 0;
  for (const [name, remote] of Object.entries(FILES)) {
    try {
      const res = await fetch(`${CDN}/${remote}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      fs.writeFileSync(path.join(dir, name), Buffer.from(await res.arrayBuffer()));
      console.log(`downloaded ${name}`);
    } catch (e) {
      failed += 1;
      console.error(`could not download ${name}: ${e.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
})();
