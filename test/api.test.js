const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
const ExcelJS = require('exceljs');
const { boot } = require('../src/index');

function make() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wab-api-'));
  const ctx = boot({ mock: true, dataDir, timeScale: 0.00001, mockOptions: { connectAfterMs: -1 } });
  ctx.wa.start();
  return ctx;
}

// Pretend the request comes from a phone on the Wi-Fi
const fromPhone = (app) => (req, res) => {
  Object.defineProperty(req.socket, 'remoteAddress', { value: '192.168.1.23', configurable: true });
  app(req, res);
};

const until = async (fn, ms = 3000) => {
  const t = Date.now();
  while (!(await fn())) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); }
};

async function xlsx(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('c');
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('state, settings, default templates', async () => {
  const { app } = make();
  const s = await request(app).get('/api/state').expect(200);
  assert.equal(s.body.mock, true);
  assert.equal(s.body.settings.language, null);
  assert.equal(s.body.settings.accessToken, undefined, 'token never exposed');
  await request(app).put('/api/settings').send({ language: 'hi', onboarded: true, speed: 'normal' }).expect(200);
  await request(app).put('/api/settings').send({ language: 'xx' }).expect(400);
  await request(app).put('/api/settings').send({ speed: 'turbo' }).expect(400);
  assert.equal((await request(app).get('/api/state')).body.settings.language, 'hi');
  assert.equal((await request(app).get('/api/templates')).body.length, 2);
});

test('phone access: blocked without key, cookie after QR link, PC-only routes', async () => {
  const { app, store } = make();
  const phone = request(fromPhone(app));
  await phone.get('/api/state').expect(401);
  const page = await phone.get('/').expect(401);
  assert.match(page.text, /Scan the phone code/);
  await phone.get('/?k=wrong').expect(401);
  const token = store.get('settings').accessToken;
  const r = await phone.get('/?k=' + token).expect(302);
  const cookie = r.headers['set-cookie'][0].split(';')[0];
  await phone.get('/api/state').set('Cookie', cookie).expect(200);
  await phone.get('/api/phone-access').set('Cookie', cookie).expect(403);
  await phone.post('/api/wa/logout').set('Cookie', cookie).expect(403);
  // PC regenerates key → phone is locked out
  await request(app).post('/api/phone-access/reset').expect(200);
  await phone.get('/api/state').set('Cookie', cookie).expect(401);
});

test('contacts: sample download, import xlsx, dedupe, invalid rows, groups, delete', async () => {
  const { app } = make();
  const sample = await request(app).get('/api/contacts/sample.xlsx').buffer(true).parse((res, cb) => { const d = []; res.on('data', (c) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
  const imp = await request(app).post('/api/contacts/import').field('group', 'Diwali list').attach('file', sample.body, 'sample.xlsx').expect(200);
  assert.deepEqual([imp.body.added, imp.body.updated, imp.body.invalid], [3, 0, 0]);
  const file = await xlsx([['Name', 'Mobile', 'Shop'], ['Rahul S', '9876543210', 'New shop'], ['Bad', 'xyz', ''], ['Neha', '9876500000', '']]);
  const imp2 = await request(app).post('/api/contacts/import').attach('file', file, 'more.xlsx').expect(200);
  assert.deepEqual([imp2.body.added, imp2.body.updated, imp2.body.invalid], [1, 1, 1]);
  const groups = (await request(app).get('/api/groups')).body;
  assert.equal(groups[0].count, 4);
  assert.ok(groups.find((g) => g.name === 'Diwali list'));
  const search = (await request(app).get('/api/contacts?q=neha')).body;
  assert.equal(search.length, 1);
  await request(app).post('/api/contacts').send({ name: 'X', phone: '12' }).expect(400);
  await request(app).post('/api/contacts').send({ name: 'Manual', phone: '98765 11111' }).expect(200);
  await request(app).post('/api/contacts/import').attach('file', Buffer.from('hello'), 'x.txt').expect(400);
  await request(app).post('/api/contacts/import').attach('file', Buffer.from('not a zip'), 'x.xlsx').expect(400);
  await request(app).delete('/api/contacts/' + search[0].id).expect(200);
  const del = await request(app).post('/api/contacts/delete').send({ all: true }).expect(200);
  assert.equal(del.body.left, 0);
});

test('media upload: allowed types only, served back', async () => {
  const { app } = make();
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const m = await request(app).post('/api/media').attach('file', png, { filename: 'offer.png', contentType: 'image/png' }).expect(200);
  assert.equal(m.body.mimetype, 'image/png');
  await request(app).get('/api/media/' + m.body.id).expect(200).expect('content-type', /png/);
  await request(app).post('/api/media').attach('file', Buffer.from('MZ'), { filename: 'x.exe', contentType: 'application/x-msdownload' }).expect(400);
  await request(app).get('/api/media/nope').expect(404);
});

test('campaign end to end through the API, with report and opt-out', async () => {
  const { app, wa } = make();
  const file = await xlsx([['Name', 'Phone'], ['Rahul Sharma', '9876543210'], ['Ghost', '9876500000'], ['Priya Patel', '9876543211']]);
  await request(app).post('/api/contacts/import').attach('file', file, 'c.xlsx').expect(200);

  // not connected yet → cannot start
  const draft = await request(app).post('/api/campaigns').send({ name: 'Diwali', body: 'Hi {name}' }).expect(200);
  await request(app).post(`/api/campaigns/${draft.body.id}/start`).expect(409);
  await request(app).post('/api/campaigns').send({ body: '' }).expect(400);

  wa.connect();
  wa.receive('919876543211', 'STOP');
  assert.equal((await request(app).get('/api/optouts')).body.length, 1);

  await request(app).post(`/api/campaigns/${draft.body.id}/start`).expect(200);
  await until(async () => (await request(app).get('/api/campaigns/' + draft.body.id)).body.status === 'completed');
  const c = (await request(app).get('/api/campaigns/' + draft.body.id)).body;
  assert.deepEqual(c.counts, { total: 3, sent: 1, skipped: 2, failed: 0, pending: 0 });
  assert.deepEqual(wa.sent.map((s) => s.text), ['Hi Rahul']);

  const list = (await request(app).get('/api/campaigns')).body;
  assert.equal(list[0].items, undefined, 'list is summaries only');

  const rep = await request(app).get(`/api/campaigns/${c.id}/report.xlsx`).buffer(true).parse((res, cb) => { const d = []; res.on('data', (x) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); }).expect(200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(rep.body);
  assert.equal(wb.worksheets[0].rowCount, 4);

  await request(app).delete('/api/campaigns/' + c.id).expect(200);
  await request(app).get('/api/campaigns/' + c.id).expect(404);
});

test('server-sent events deliver WhatsApp state and campaign progress', async () => {
  const { app, wa } = make();
  const server = app.listen(0);
  const port = server.address().port;
  const http = require('http');
  const events = [];
  const req = http.get(`http://127.0.0.1:${port}/api/events`, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => { for (const m of chunk.matchAll(/event: (\w+)/g)) events.push(m[1]); });
  });
  await until(() => events.includes('wa'));
  wa.connect();
  await request(app).post('/api/contacts').send({ name: 'A', phone: '9876543210' });
  const c = await request(app).post('/api/campaigns').send({ body: 'x', start: true }).expect(200);
  await until(() => events.includes('campaign_item'));
  req.destroy();
  server.close();
  assert.ok(c.body.id);
});

test('unknown API route and bad JSON', async () => {
  const { app } = make();
  await request(app).get('/api/nope').expect(404);
  await request(app).put('/api/settings').set('Content-Type', 'application/json').send('{bad').expect(400);
});

test('templates keep several attachments and enforce limits', async () => {
  const { app } = make();
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const ids = [];
  for (let i = 0; i < 7; i++) ids.push((await request(app).post('/api/media').attach('file', png, { filename: i + '.png', contentType: 'image/png' }).expect(200)).body.id);
  const tpl = await request(app).post('/api/templates').send({ name: 'Album', body: 'hi', mediaIds: ids.slice(0, 6) }).expect(200);
  assert.deepEqual(tpl.body.mediaIds, ids.slice(0, 6));
  const bad = await request(app).post('/api/templates').send({ name: 'Too many', body: 'hi', mediaIds: ids }).expect(400);
  assert.equal(bad.body.error, 'TOO_MANY_PHOTOS');
  const upd = await request(app).put('/api/templates/' + tpl.body.id).send({ name: 'Renamed' }).expect(200);
  assert.deepEqual(upd.body.mediaIds, ids.slice(0, 6));
});
