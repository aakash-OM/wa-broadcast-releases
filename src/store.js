// Tiny JSON-file store. Each collection is one file; writes are atomic (temp file + rename)
// and serialised per collection so concurrent saves can't interleave.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_SETTINGS = {
  language: null,          // null until the user picks one on first launch
  onboarded: false,
  countryCode: '91',
  speed: 'safe',           // safe | normal | fast | custom
  customPerHour: 15,
  typing: true,
  chromePath: '',
  accessToken: '',
};

const COLLECTIONS = { settings: DEFAULT_SETTINGS, contacts: [], templates: [], media: [], campaigns: [], optouts: [] };

const newId = () => crypto.randomBytes(6).toString('hex');

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'media'), { recursive: true });
    this.cache = {};
    this.chains = {};
    for (const [name, def] of Object.entries(COLLECTIONS)) this.cache[name] = this._read(name, def);
    if (!this.cache.settings.accessToken) {
      this.cache.settings.accessToken = crypto.randomBytes(16).toString('hex');
      this.saveSync('settings');
    }
  }

  _file(name) { return path.join(this.dir, name + '.json'); }

  _read(name, def) {
    const clone = (v) => JSON.parse(JSON.stringify(v));
    try {
      const v = JSON.parse(fs.readFileSync(this._file(name), 'utf8'));
      return Array.isArray(def) ? (Array.isArray(v) ? v : []) : { ...clone(def), ...v };
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // Corrupt file: keep a copy for support, start fresh rather than crash.
        try { fs.copyFileSync(this._file(name), this._file(name) + '.corrupt-' + Date.now()); } catch (_) {}
      }
      return clone(def);
    }
  }

  get(name) { return this.cache[name]; }

  set(name, value) { this.cache[name] = value; return this.save(name); }

  save(name) {
    const run = () => {
      const tmp = this._file(name) + '.tmp';
      return fs.promises.writeFile(tmp, JSON.stringify(this.cache[name], null, 1))
        .then(() => fs.promises.rename(tmp, this._file(name)));
    };
    this.chains[name] = (this.chains[name] || Promise.resolve()).then(run, run);
    return this.chains[name];
  }

  saveSync(name) {
    const tmp = this._file(name) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.cache[name], null, 1));
    fs.renameSync(tmp, this._file(name));
  }

  async flush() { await Promise.all(Object.values(this.chains)); }

  mediaPath(id) { return path.join(this.dir, 'media', id); }
}

module.exports = { Store, newId, DEFAULT_SETTINGS };
