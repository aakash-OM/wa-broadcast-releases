const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ExcelJS = require('exceljs');

const { normalizePhone } = require('../src/phone');
const { render } = require('../src/template');
const { Store } = require('../src/store');
const { parseContacts, sampleWorkbook, reportWorkbook } = require('../src/excel');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wab-'));

test('phone: Indian formats', () => {
  for (const v of ['9876543210', '+91 98765 43210', '09876543210', '91-9876543210', '0091 9876543210', 9876543210, '9.19876543210E+11']) {
    assert.equal(normalizePhone(v, '91'), '919876543210', String(v));
  }
});

test('phone: other countries and junk', () => {
  assert.equal(normalizePhone('+971 50 123 4567', '91'), '971501234567');
  assert.equal(normalizePhone('050 123 4567', '971'), '971501234567');
  assert.equal(normalizePhone('abc', '91'), null);
  assert.equal(normalizePhone('', '91'), null);
  assert.equal(normalizePhone('12345', '91'), null);
  assert.equal(normalizePhone('+1234567890123456', '91'), null);
});

test('template: variables', () => {
  const c = { name: 'Rahul Sharma', company: 'Sharma Traders', phone: '919876543210' };
  assert.equal(render('Hi {name}, from {company}', c), 'Hi Rahul, from Sharma Traders');
  assert.equal(render('Dear {fullname}', c), 'Dear Rahul Sharma');
  assert.equal(render('Hi {NAME}!', c), 'Hi Rahul!');
});

test('template: missing values leave no gaps', () => {
  assert.equal(render('Hi {name}, welcome!', { name: '' }), 'Hi, welcome!');
});

test('template: spin text picks one option', () => {
  assert.equal(render('{Hi|Hello|Namaste} {name}', { name: 'Priya' }, () => 0), 'Hi Priya');
  assert.equal(render('{Hi|Hello|Namaste} {name}', { name: 'Priya' }, () => 0.99), 'Namaste Priya');
  assert.equal(render('नमस्ते {name} {जी|ji}', { name: 'प्रिया' }, () => 0), 'नमस्ते प्रिया जी');
});

test('store: persists, survives corrupt file, creates token', async () => {
  const dir = tmpDir();
  const s = new Store(dir);
  assert.match(s.get('settings').accessToken, /^[0-9a-f]{32}$/);
  s.get('contacts').push({ id: 'a', phone: '1' });
  await s.save('contacts');
  assert.equal(new Store(dir).get('contacts').length, 1);
  fs.writeFileSync(path.join(dir, 'contacts.json'), '{not json');
  const s3 = new Store(dir);
  assert.deepEqual(s3.get('contacts'), []);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('contacts.json.corrupt')));
});

test('store: concurrent saves keep the last value', async () => {
  const s = new Store(tmpDir());
  const saves = [];
  for (let i = 0; i < 20; i++) { s.get('templates').push({ i }); saves.push(s.save('templates')); }
  await Promise.all(saves);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.dir, 'templates.json'))).length, 20);
});

test('excel: sample workbook round-trips', async () => {
  const buf = await sampleWorkbook();
  const r = await parseContacts(Buffer.from(buf), 'sample.xlsx', '91');
  assert.equal(r.contacts.length, 3);
  assert.deepEqual(r.contacts.map((c) => c.phone), ['919876543210', '919876543211', '919876543212']);
  assert.equal(r.contacts[1].company, 'Patel Sarees');
});

test('excel: Hindi headers, numeric phones, invalid rows', async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('x');
  ws.addRow(['नाम', 'मोबाइल', 'दुकान']);
  ws.addRow(['राहुल', 9876543210, 'शर्मा ट्रेडर्स']);
  ws.addRow(['Bad', 'n/a', '']);
  ws.addRow([]);
  const r = await parseContacts(Buffer.from(await wb.xlsx.writeBuffer()), 'h.xlsx', '91');
  assert.equal(r.contacts.length, 1);
  assert.equal(r.contacts[0].name, 'राहुल');
  assert.equal(r.invalid.length, 1);
});

test('excel: CSV without header', async () => {
  const csv = '﻿Rahul,9876543210,Shop A\nPriya,+919876543211,Shop B\n';
  const r = await parseContacts(Buffer.from(csv), 'c.csv', '91');
  assert.equal(r.contacts.length, 2);
  assert.equal(r.contacts[0].name, 'Rahul');
});

test('excel: report workbook has every item', async () => {
  const buf = await reportWorkbook({ items: [{ name: 'A', phone: '1', status: 'sent', at: new Date().toISOString() }, { name: 'B', phone: '2', status: 'skipped', error: 'not_on_whatsapp' }] });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.equal(wb.worksheets[0].rowCount, 3);
});

test('template: a pasted table keeps its column spacing', () => {
  const body = 'Hi {name} ,  rates:\n```\nItem      Rate\n--------  ----\nGanesh 6"   450\n```\nThanks  !';
  assert.equal(render(body, { name: 'Rahul Sharma' }), 'Hi Rahul, rates:\n```\nItem      Rate\n--------  ----\nGanesh 6"   450\n```\nThanks!');
});
