#!/usr/bin/env node
// Test double for the docker CLI: records its arguments and runs latexmk directly in the mounted directory.
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (process.env.FAKE_DOCKER_LOG) fs.appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify(args)}\n`);
if (args[0] !== 'run') process.exit(0); // e.g. "rm -f name"
const vIndex = args.indexOf('-v');
const host = args[vIndex + 1].split(':/work')[0];
const imageIndex = args.findIndex((a) => a === (process.env.FAKE_DOCKER_IMAGE || 'texforge-compiler:latest'));
const cmd = args.slice(imageIndex + 1);
const res = spawnSync(cmd[0], cmd.slice(1), { cwd: host, stdio: 'inherit', env: { ...process.env, HOME: `${host}/.texhome` } });
process.exit(res.status === null ? 1 : res.status);
