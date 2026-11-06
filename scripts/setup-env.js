#!/usr/bin/env node
'use strict';

/**
 * Writes the .env file that docker-compose.yml needs:
 *   TEXFORGE_HOST_DATA_DIR  absolute host path of ./data (compile containers mount sub-folders of it)
 *   DOCKER_GID              group that owns the Docker socket (Linux)
 * Run once: node scripts/setup-env.js
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const dataDir = path.join(root, 'data');
fs.mkdirSync(dataDir, { recursive: true });

let gid = '0';
try { gid = String(fs.statSync('/var/run/docker.sock').gid); } catch { /* Docker Desktop: socket lives inside the VM */ }

const lines = [
  `TEXFORGE_HOST_DATA_DIR=${dataDir}`,
  `DOCKER_GID=${gid}`,
  `TEXFORGE_PORT=${process.env.TEXFORGE_PORT || 3000}`,
  '',
];
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  const old = fs.readFileSync(envFile, 'utf8').split('\n').filter((l) => !/^(TEXFORGE_HOST_DATA_DIR|DOCKER_GID|TEXFORGE_PORT)=/.test(l) && l.trim());
  fs.writeFileSync(envFile, `${[...lines.slice(0, -1), ...old].join('\n')}\n`);
} else {
  fs.writeFileSync(envFile, lines.join('\n'));
}
console.log(`Wrote ${envFile}\n  TEXFORGE_HOST_DATA_DIR=${dataDir}\n  DOCKER_GID=${gid}\nNow run: docker compose up -d --build`);
