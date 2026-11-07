'use strict';

/**
 * Minimal ZIP reader/writer on Node's built-in zlib (no packages).
 * Reads stored and deflated entries; writes deflated entries. ZIP64 (over 4 GB or 65535 entries) is not supported.
 */
const zlib = require('node:zlib');
const { sanitizeRelativePath, isForbiddenName, extOf } = require('./paths');
const { encodeEntry } = require('./files');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const err = (message) => Object.assign(new Error(message), { code: 'BAD_ZIP' });

/** Returns [{ name, data }] for every file entry (directories and symlinks are skipped). */
function readZip(buf, { maxEntries = 200000, maxTotalBytes = 0 } = {}) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw err('This does not look like a .zip file.');
  const total = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || offset === 0xffffffff) throw err('ZIP64 archives are not supported.');
  if (total > maxEntries) throw err(`The archive has too many files (${total}).`);
  const out = [];
  let written = 0;
  for (let n = 0; n < total; n += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) throw err('The .zip file is damaged.');
    const madeBy = buf.readUInt16LE(offset + 4);
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const compSize = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const attr = buf.readUInt32LE(offset + 38);
    const local = buf.readUInt32LE(offset + 42);
    const name = buf.toString('utf8', offset + 46, offset + 46 + nameLen);
    offset += 46 + nameLen + extraLen + commentLen;
    if (compSize === 0xffffffff || size === 0xffffffff) throw err('ZIP64 archives are not supported.');
    if (name.endsWith('/')) continue;
    if ((madeBy >> 8) === 3 && ((attr >>> 16) & 0xf000) === 0xa000) continue; // symlink
    if (flags & 1) throw err('Encrypted .zip files are not supported.');
    if (buf.readUInt32LE(local) !== 0x04034b50) throw err('The .zip file is damaged.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compSize);
    written += size;
    if (maxTotalBytes > 0 && written > maxTotalBytes) throw err('The archive is larger than this server allows.');
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) {
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }); } catch { throw err(`Could not unpack ${name}.`); }
    } else throw err(`Unsupported compression method for ${name}.`);
    if (data.length !== size) throw err(`Size mismatch in ${name}.`);
    out.push({ name, data });
  }
  return out;
}

const STORE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'zip', 'gz', 'mp4', 'woff', 'woff2']);

/** entries: [{ path, data: Buffer }] -> Buffer */
function writeZip(entries) {
  if (entries.length > 65534) throw err('Too many files for a .zip archive.');
  const locals = [];
  const centrals = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const { path: p, data } of entries) {
    if (data.length > 0xfffffff0) throw err(`${p} is too large for a .zip archive.`);
    const name = Buffer.from(p, 'utf8');
    const store = STORE_EXT.has(extOf(p)) || data.length < 64;
    const body = store ? data : zlib.deflateRawSync(data, { level: 6 });
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(store ? 0 : 8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, body);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x031e, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(store ? 0 : 8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/**
 * Unpack an uploaded project/template archive into transport entries.
 * Removes macOS junk, unwraps a single top-level folder, and reports skipped unsafe paths.
 */
function zipToEntries(buf, { allowLatexmkrc = false, ...limits } = {}) {
  const raw = readZip(buf, limits).filter((e) => !/(^|\/)(__MACOSX|\.git)\//.test(e.name) && !/(^|\/)(\._[^/]*|\.DS_Store|Thumbs\.db)$/.test(e.name));
  const tops = new Set(raw.map((e) => e.name.split('/')[0]));
  const strip = tops.size === 1 && raw.every((e) => e.name.includes('/')) ? `${[...tops][0]}/` : '';
  const entries = [];
  const skipped = [];
  for (const e of raw) {
    let rel;
    try { rel = sanitizeRelativePath(strip ? e.name.slice(strip.length) : e.name); } catch { skipped.push(e.name); continue; }
    if (!allowLatexmkrc && isForbiddenName(rel)) { skipped.push(e.name); continue; }
    entries.push(encodeEntry(rel, e.data));
  }
  return { entries, skipped };
}

module.exports = { readZip, writeZip, zipToEntries, crc32 };
