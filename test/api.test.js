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

test('media upload: any file type, served back safely', async () => {
  const { app } = make();
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const m = await request(app).post('/api/media').attach('file', png, { filename: 'offer.png', contentType: 'image/png' }).expect(200);
  assert.equal(m.body.mimetype, 'image/png');
  await request(app).get('/api/media/' + m.body.id).expect(200).expect('content-type', /png/);
  // iPhone clip with no type from the browser: recognised by its extension
  const mov = await request(app).post('/api/media').attach('file', Buffer.from('moov'), { filename: 'IMG_0001.MOV', contentType: 'application/octet-stream' }).expect(200);
  assert.equal(mov.body.mimetype, 'video/quicktime');
  // any other file is accepted, and comes back as a download (never rendered in the app)
  const html = await request(app).post('/api/media').attach('file', Buffer.from('<script>1</script>'), { filename: 'x.html', contentType: 'text/html' }).expect(200);
  const got = await request(app).get('/api/media/' + html.body.id).expect(200);
  assert.match(got.headers['content-disposition'], /attachment/);
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  // a broken HEIC still uploads: it stays as a file instead of failing
  const heic = await request(app).post('/api/media').attach('file', Buffer.from('nope'), { filename: 'IMG_2.HEIC', contentType: '' }).expect(200);
  assert.equal(heic.body.mimetype, 'image/heic');
  await request(app).post('/api/media').expect(400);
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
  for (let i = 0; i < 31; i++) ids.push((await request(app).post('/api/media').attach('file', png, { filename: i + '.png', contentType: 'image/png' }).expect(200)).body.id);
  const tpl = await request(app).post('/api/templates').send({ name: 'Album', body: 'hi', mediaIds: ids.slice(0, 6) }).expect(200);
  assert.deepEqual(tpl.body.mediaIds, ids.slice(0, 6));
  const bad = await request(app).post('/api/templates').send({ name: 'Too many', body: 'hi', mediaIds: ids }).expect(400);
  assert.equal(bad.body.error, 'TOO_MANY_FILES');
  const upd = await request(app).put('/api/templates/' + tpl.body.id).send({ name: 'Renamed' }).expect(200);
  assert.deepEqual(upd.body.mediaIds, ids.slice(0, 6));
});

test('only localhost or an IP address is served (no look-alike domains)', async () => {
  const { app } = make();
  await request(app).get('/api/state').set('Host', 'evil.example.com').expect(403);
  await request(app).get('/api/state').set('Host', 'localhost:3000').expect(200);
  await request(app).get('/api/state').set('Host', '192.168.1.5:3000').expect(200);
});

test('real iPhone HEIC photo becomes a JPG on upload', { skip: process.platform !== 'darwin' && 'needs macOS sips to make a HEIC' }, async () => {
  const { app } = make();
  const heic = path.join(os.tmpdir(), 'wab-' + Date.now() + '.heic');
  require('child_process').execFileSync('sips', ['-s', 'format', 'heic', path.join(__dirname, 'e2e', 'offer.png'), '--out', heic], { stdio: 'ignore' });
  const m = await request(app).post('/api/media').attach('file', fs.readFileSync(heic), { filename: 'IMG_0042.HEIC', contentType: 'application/octet-stream' }).expect(200);
  assert.equal(m.body.mimetype, 'image/jpeg');
  assert.equal(m.body.filename, 'IMG_0042.jpg');
  const got = await request(app).get('/api/media/' + m.body.id).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }).expect(200);
  assert.equal(got.body.subarray(0, 3).toString('hex'), 'ffd8ff');
  assert.equal(got.body.length, m.body.size);
});

test('upload size limit: over 200 MB is refused, Hindi file names survive', async () => {
  const { app, store } = make();
  const m = await request(app).post('/api/media').attach('file', Buffer.from('x'), { filename: 'दिवाली ऑफ़र.pdf', contentType: 'application/pdf' }).expect(200);
  assert.equal(m.body.filename, 'दिवाली ऑफ़र.pdf');
  // a path in the name can never escape the media folder: files are stored by random id
  const evil = await request(app).post('/api/media').attach('file', Buffer.from('x'), { filename: '../../evil.js', contentType: 'text/plain' }).expect(200);
  assert.match(evil.body.id, /^[0-9a-f]{12}$/);
  assert.ok(fs.existsSync(store.mediaPath(evil.body.id)));
  assert.equal(require('../src/queue').MEDIA_LIMITS.fileBytes, 200 * 1024 * 1024);
});

test('12 mixed files in one message reach every customer, in order', async () => {
  const { app, wa } = make();
  for (const [name, phone] of [['Rahul', '9876543210'], ['Priya', '9876543211']]) await request(app).post('/api/contacts').send({ name, phone }).expect(200);
  const files = [
    ['1.jpg', 'image/jpeg'], ['2.png', 'image/png'], ['3.webp', 'image/webp'], ['IMG_4.MOV', 'application/octet-stream'], ['5.mp4', 'video/mp4'],
    ['6.pdf', 'application/pdf'], ['7.zip', 'application/zip'], ['8.mkv', 'application/octet-stream'], ['9.xlsx', 'application/vnd.ms-excel'],
    ['10.mp3', 'audio/mpeg'], ['11.gif', 'image/gif'], ['12.docx', 'application/msword'],
  ];
  const ids = [];
  for (const [filename, contentType] of files) ids.push((await request(app).post('/api/media').attach('file', Buffer.from(filename), { filename, contentType }).expect(200)).body.id);
  wa.connect();
  const asDoc = [];
  const orig = wa.sendMedia.bind(wa);
  wa.sendMedia = (...a) => { asDoc.push(a[4].asDocument); return orig(...a); };
  const c = await request(app).post('/api/campaigns').send({ body: 'Hi {name}', mediaIds: ids, start: true }).expect(200);
  await until(async () => (await request(app).get('/api/campaigns/' + c.body.id)).body.status === 'completed');
  assert.equal(wa.sent.length, 24);
  assert.deepEqual(wa.sent.slice(0, 12).map((s) => path.basename(s.file)), ids);
  assert.deepEqual(wa.sent.map((s) => s.caption).filter(Boolean), ['Hi Rahul', 'Hi Priya']);
  //                              jpg    png    webp   mov    mp4    pdf   zip   mkv   xlsx  mp3    gif    docx
  assert.deepEqual(asDoc.slice(0, 12), [false, false, false, false, false, true, true, true, true, false, false, true]);
});
