const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../public/i18n');
const load = (l) => JSON.parse(fs.readFileSync(path.join(dir, l + '.json'), 'utf8'));
const en = load('en');
const LANGS = fs.readdirSync(dir).map((f) => f.replace('.json', '')).filter((l) => l !== 'en');
const vars = (s) => (s.match(/\{[a-z]+\}/g) || []).sort().join(',');

test('every language has exactly the English keys, same {placeholders}, no empty text', () => {
  assert.deepEqual(LANGS.sort(), ['gu', 'hi', 'mr']);
  for (const l of LANGS) {
    const d = load(l);
    assert.deepEqual(Object.keys(d).sort(), Object.keys(en).sort(), l + ' keys');
    for (const k of Object.keys(en)) {
      assert.ok(String(d[k]).trim(), `${l}.${k} empty`);
      assert.equal(vars(d[k]), vars(en[k]), `${l}.${k} placeholders`);
    }
  }
});

test('every key the UI uses exists in en.json', () => {
  const src = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
  const used = new Set([...src.matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)].map((m) => m[1]));
  for (const m of src.matchAll(/\['\w+', '[^']+', '([a-z]+\.[a-zA-Z]+)'\]/g)) used.add(m[1]); // NAV labels
  const dynamic = {
    'status.': ['draft', 'running', 'paused', 'completed', 'stopped'],
    'item.': ['sent', 'skipped', 'failed', 'pending'],
    'tab.': ['all', 'sent', 'skipped', 'failed', 'pending'],
    'speed.': ['safe', 'normal', 'fast', 'custom'],
    'pause.': ['user', 'whatsapp_disconnected', 'app_restarted', 'logged_out', 'error'],
    'reason.': ['not_on_whatsapp', 'opted_out'],
  };
  for (const [p, list] of Object.entries(dynamic)) list.forEach((k) => used.add(p + k));
  const missing = [...used].filter((k) => !k.endsWith('.') && !(k in en));
  assert.deepEqual(missing, []);
});

test('every error code the server can return has a friendly message', () => {
  const srcDir = path.join(__dirname, '../src');
  const codes = new Set();
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((f) => {
    const p = path.join(d, f.name);
    if (f.isDirectory()) return walk(p);
    const s = fs.readFileSync(p, 'utf8');
    for (const m of s.matchAll(/httpError\(\d+, '([A-Z_]+)'\)|error: '([A-Z_]+)'/g)) codes.add(m[1] || m[2]);
  });
  walk(srcDir);
  const missing = [...codes].filter((c) => !('err.' + c in en) && !['SERVER_ERROR', 'BAD_JSON', 'BAD_LANGUAGE', 'BAD_SPEED', 'UPLOAD_ERROR'].includes(c));
  assert.deepEqual(missing, []);
});
