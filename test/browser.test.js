// Tests that need a real browser (Google Chrome or Edge): the attachment hand-off to the
// WhatsApp page, and the message editor UI in demo mode. Skipped if no browser is installed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { boot } = require('../src/index');
const { RealWA, findChrome, stageFile } = require('../src/wa/real');

const chrome = findChrome();
const skip = !chrome && 'needs Google Chrome or Edge';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wab-br-'));

let browser;
async function newPage() {
  if (!browser) browser = await require('puppeteer-core').launch({ headless: true, executablePath: chrome, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  return page;
}
const servers = [];
test.after(async () => {
  if (browser) await browser.close();
  for (const s of servers) { s.close(); s.closeAllConnections(); }
});

// A demo-mode app on a free port, already past the language screen.
async function demoApp() {
  const dataDir = tmp();
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ language: 'en', onboarded: true }));
  const ctx = boot({ mock: true, dataDir, timeScale: 0.00001, mockOptions: { connectAfterMs: -1 } });
  const server = await new Promise((r) => { const s = ctx.app.listen(0, '127.0.0.1', () => r(s)); });
  servers.push(server);
  return { ...ctx, server, url: `http://127.0.0.1:${server.address().port}` };
}

const checksum = (u) => { let s = 0; for (let i = 0; i < u.length; i++) s = (Math.imul(s, 31) + u[i]) >>> 0; return s; };

test('big attachment is read from disk by the page, byte for byte, and only once', { skip }, async () => {
  const file = path.join(tmp(), 'abc123');
  const bytes = require('crypto').randomBytes(20 * 1024 * 1024);
  fs.writeFileSync(file, bytes);
  const page = await newPage();
  await page.evaluate(() => { window.WWebJS = { mediaInfoToFile: () => 'ORIGINAL' }; window.leaked = 0; document.addEventListener('change', () => window.leaked++); });
  const key = await stageFile(page, file, 'video/mp4', 'दिवाली.mp4');
  assert.equal(key, 'abc123');
  // already staged: the second call does not pick the file again (this path does not even exist)
  assert.equal(await stageFile(page, path.join(os.tmpdir(), 'nowhere', 'abc123'), 'video/mp4', 'x.mp4'), key);
  const r = await page.evaluate(async (k, fn) => {
    const f = window.WWebJS.mediaInfoToFile({ wabKey: k, data: '' });
    const sum = new Function('u', `return (${fn})(u)`)(new Uint8Array(await f.arrayBuffer()));
    return { isFile: f instanceof File, name: f.name, type: f.type, size: f.size, sum, plain: window.WWebJS.mediaInfoToFile({ data: 'x' }), leaked: window.leaked, inputs: document.querySelectorAll('input').length };
  }, key, checksum.toString());
  assert.deepEqual(r, { isFile: true, name: 'दिवाली.mp4', type: 'video/mp4', size: bytes.length, sum: checksum(bytes), plain: 'ORIGINAL', leaked: 0, inputs: 0 });
  await page.close();
});

test('sendMedia: staged file by default, base64 only as a fallback for smaller files', { skip }, async () => {
  const file = path.join(tmp(), 'm1');
  fs.writeFileSync(file, 'hello');
  const page = await newPage();
  await page.evaluate(() => { window.WWebJS = { mediaInfoToFile: () => null }; });
  const wa = new RealWA({ dataDir: tmp(), getSettings: () => ({}) });
  const sent = [];
  wa.client = { pupPage: page, sendMessage: async (...a) => { sent.push(a); } };
  wa.state.status = 'ready';
  await wa.sendMedia('91@c.us', file, 'application/pdf', 'Hi', { asDocument: true, filename: 'rates.pdf', size: 5 });
  assert.equal(sent[0][0], '91@c.us');
  assert.deepEqual({ ...sent[0][1] }, { mimetype: 'application/pdf', data: '', filename: 'rates.pdf', filesize: undefined, wabKey: 'm1' });
  assert.deepEqual(sent[0][2], { caption: 'Hi', sendMediaAsDocument: true });

  // staging broken → small file still goes the old way, a big one fails instead of exhausting memory
  wa.client.pupPage = { evaluate: async () => { throw new Error('page gone'); } };
  await wa.sendMedia('91@c.us', file, 'image/png', '', { filename: 'a.png', size: 5 });
  assert.equal(sent[1][1].data, Buffer.from('hello').toString('base64'));
  assert.equal(sent[1][1].wabKey, undefined);
  await assert.rejects(wa.sendMedia('91@c.us', file, 'video/mp4', '', { filename: 'a.mp4', size: 100 * 1024 * 1024 }), /page gone/);
  assert.equal(sent.length, 2);

  wa.state.status = 'disconnected';
  await assert.rejects(wa.sendMedia('91@c.us', file, 'image/png', '', {}), /not connected/);
  await page.close();
});

test('editor: attach 12 mixed files at once, sizes shown, saved with the message', { skip }, async () => {
  const { url, server, store } = await demoApp();
  const dir = tmp();
  const png = fs.readFileSync(path.join(__dirname, 'e2e', 'offer.png'));
  const names = ['a.png', 'b.png', 'c.png', 'd.png', 'IMG_1.MOV', 'clip.mp4', 'rates.pdf', 'list.xlsx', 'all.zip', 'song.mp3', 'दाम.pdf', 'e.png'];
  for (const n of names) fs.writeFileSync(path.join(dir, n), n.endsWith('.png') ? png : Buffer.alloc(3 * 1024 * 1024, 1));
  const page = await newPage();
  await page.goto(url + '/#/templates');
  await page.waitForSelector('#newTpl'); await page.click('#newTpl');
  await page.waitForSelector('#mediaIn');
  await (await page.$('#mediaIn')).uploadFile(...names.map((n) => path.join(dir, n)));
  await page.waitForFunction((n) => document.querySelectorAll('.attach').length === n, { timeout: 30000 }, names.length);
  const rows = await page.$$eval('.attach', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  assert.deepEqual(rows.map((r) => r.replace(/^\S+ /, '').replace(/ \d.*$/, '')).sort(), [...names].sort());
  assert.ok(rows.some((r) => /IMG_1\.MOV 3\.0 MB/.test(r)), rows.join(' | '));
  assert.equal(await page.$$eval('.bubble img', (i) => i.length), 5);
  await page.type('#tname', 'Album'); await page.type('#body', 'Hello {name}');
  await page.click('#save');
  await page.waitForFunction(() => !document.querySelector('#mediaIn'));
  const tpl = store.get('templates').find((x) => x.name === 'Album');
  assert.equal(tpl.mediaIds.length, 12);
  assert.equal(store.get('media').find((m) => m.filename === 'IMG_1.MOV').mimetype, 'video/quicktime');
  assert.deepEqual(page.errors, []);
  await page.close(); server.close();
});

test('editor: a table copied from Excel becomes aligned text, or a photo', { skip }, async () => {
  const { url, server, store } = await demoApp();
  const page = await newPage();
  await page.goto(url + '/#/templates');
  await page.waitForSelector('#newTpl'); await page.click('#newTpl');
  await page.waitForSelector('#body');
  await page.type('#body', 'Rates for {name}:');
  const paste = (text) => page.evaluate((text) => {
    const dt = new DataTransfer(); dt.setData('text/plain', text);
    const el = document.querySelector('#body'); el.focus(); el.setSelectionRange(el.value.length, el.value.length);
    return !el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, text);
  assert.equal(await paste('just some words'), false, 'normal text is pasted by the browser as usual');
  assert.equal(await paste('Item\tRate\r\nGanesh Murti\t₹450\r\nLaxmi\t₹1,250\r\n'), true);
  const expected = 'Rates for {name}:\n```\nItem            Rate\n------------  ------\nGanesh Murti    ₹450\nLaxmi         ₹1,250\n```\n';
  assert.equal(await page.$eval('#body', (e) => e.value), expected);
  assert.equal(await page.$eval('#pv code', (e) => e.textContent), expected.split('```')[1].trim());

  await page.click('#tablePhoto');
  await page.waitForFunction(() => { const i = document.querySelector('.bubble img'); return i && i.naturalWidth > 100; });
  assert.equal(await page.$eval('#body', (e) => e.value), 'Rates for {name}:');
  assert.equal(await page.$('#tablePhoto'), null);
  const m = store.get('media').find((x) => x.filename === 'table.png');
  assert.equal(m.mimetype, 'image/png');
  assert.equal(fs.readFileSync(store.mediaPath(m.id)).subarray(1, 4).toString(), 'PNG');
  assert.deepEqual(page.errors, []);
  await page.close(); server.close();
});

test('campaign from the app: message with table and files reaches every contact', { skip }, async () => {
  const { url, server, wa, store } = await demoApp();
  const page = await newPage();
  await page.goto(url);
  const api = (method, p, body) => page.evaluate(async (method, p, body) => {
    const r = await fetch(p, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  }, method, p, body);
  for (const [name, phone] of [['Rahul Sharma', '9876543210'], ['Priya', '9876543211'], ['Ghost', '9876500000']]) assert.equal((await api('POST', '/api/contacts', { name, phone })).status, 200);
  fs.writeFileSync(store.mediaPath('f1'), 'x');
  store.set('media', [{ id: 'f1', filename: 'rates.pdf', mimetype: 'application/pdf', size: 1 }]);
  wa.connect();
  const body = 'Hi {name}\n```\nItem   Rate\n-----  ----\nMurti   450\n```';
  const c = await api('POST', '/api/campaigns', { body, mediaIds: ['f1'], start: true });
  assert.equal(c.status, 200);
  const t0 = Date.now();
  while (store.get('campaigns')[0].status !== 'completed') { if (Date.now() - t0 > 5000) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 20)); }
  assert.deepEqual(store.get('campaigns')[0].counts, { total: 3, sent: 2, skipped: 1, failed: 0, pending: 0 });
  assert.deepEqual(wa.sent.map((s) => s.caption), [body.replace('{name}', 'Rahul'), body.replace('{name}', 'Priya')]);
  await page.close(); server.close();
});
