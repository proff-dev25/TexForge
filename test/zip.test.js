'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readZip, writeZip, zipToEntries } = require('../src/core/zip');

test('zip: round trip with unicode names, binary and empty files', () => {
  const bin = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
  const zip = writeZip([
    { path: 'main.tex', data: Buffer.from('\\documentclass{article}\n'.repeat(50)) },
    { path: 'অধ্যায়/এক.tex', data: Buffer.from('বাংলা') },
    { path: 'img/a.png', data: bin },
    { path: 'empty.txt', data: Buffer.alloc(0) },
  ]);
  const back = readZip(zip);
  assert.deepStrictEqual(back.map((e) => e.name), ['main.tex', 'অধ্যায়/এক.tex', 'img/a.png', 'empty.txt']);
  assert.ok(back[2].data.equals(bin));
  assert.strictEqual(back[1].data.toString(), 'বাংলা');
  assert.strictEqual(back[3].data.length, 0);
});

test('zip: archives written by us open with the standard unzip tool', { skip: spawnSync('unzip', ['-v']).status !== 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-zip-'));
  fs.writeFileSync(path.join(dir, 'a.zip'), writeZip([{ path: 'x/y.tex', data: Buffer.from('hello '.repeat(100)) }]));
  const r = spawnSync('unzip', ['-t', path.join(dir, 'a.zip')], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
});

test('zip: reads archives made by the zip tool, unwraps one top folder, drops junk', { skip: spawnSync('zip', ['-v']).status !== 0 }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tf-zip-'));
  fs.mkdirSync(path.join(dir, 'template', 'figs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'template', 'main.tex'), '\\documentclass{article}');
  fs.writeFileSync(path.join(dir, 'template', 'journal.cls'), '% class');
  fs.writeFileSync(path.join(dir, 'template', 'figs', 'a.png'), Buffer.from([137, 80, 78, 71]));
  fs.writeFileSync(path.join(dir, 'template', '.DS_Store'), 'junk');
  fs.writeFileSync(path.join(dir, 'template', 'latexmkrc'), 'system("id");');
  fs.symlinkSync('/etc/passwd', path.join(dir, 'template', 'link.tex'));
  spawnSync('zip', ['-qry', 'out.zip', 'template'], { cwd: dir });
  const { entries, skipped } = zipToEntries(fs.readFileSync(path.join(dir, 'out.zip')));
  assert.deepStrictEqual(entries.map((e) => e.path).sort(), ['figs/a.png', 'journal.cls', 'main.tex']);
  assert.ok(skipped.includes('template/latexmkrc'));
  const allowed = zipToEntries(fs.readFileSync(path.join(dir, 'out.zip')), { allowLatexmkrc: true });
  assert.ok(allowed.entries.some((e) => e.path === 'latexmkrc'));
});

test('zip: unsafe paths, bad data and zip bombs are rejected or skipped', () => {
  const evil = writeZip([{ path: '../../etc/evil.tex', data: Buffer.from('x') }, { path: '/abs.tex', data: Buffer.from('x') }, { path: 'ok.tex', data: Buffer.from('x') }]);
  const { entries, skipped } = zipToEntries(evil);
  assert.deepStrictEqual(entries.map((e) => e.path), ['ok.tex']);
  assert.strictEqual(skipped.length, 2);
  assert.throws(() => readZip(Buffer.from('not a zip at all')), /does not look like/);
  const big = writeZip([{ path: 'big.txt', data: Buffer.alloc(2 * 1024 * 1024, 97) }]);
  assert.throws(() => readZip(big, { maxTotalBytes: 1024 * 1024 }), /larger than this server allows/);
  // a lying header must not let a small archive expand without bound
  const lie = Buffer.from(big);
  const cd = lie.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  lie.writeUInt32LE(10, cd + 24);
  assert.throws(() => readZip(lie), /Could not unpack|Size mismatch/);
});
