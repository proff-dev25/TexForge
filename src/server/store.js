'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');

/** A tiny JSON document persisted with atomic writes. Reads are in memory. */
class JsonFile {
  constructor(file, initial) {
    this.file = file;
    this.data = initial;
    this.chain = Promise.resolve();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      try {
        this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        // Keep the unreadable file for inspection instead of silently overwriting it.
        fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`);
        console.error(`Could not parse ${file}: ${err.message}`);
      }
    }
  }

  save() {
    const json = JSON.stringify(this.data, null, 2);
    this.chain = this.chain.then(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, json, { mode: 0o600 });
      await fsp.rename(tmp, this.file);
    }).catch((err) => console.error(`Could not save ${this.file}: ${err.message}`));
    return this.chain;
  }
}

module.exports = { JsonFile };
