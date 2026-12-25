const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../src/store');
const { Bus } = require('../src/events');
const { MockWA } = require('../src/wa/mock');
const { CampaignRunner, perHourFor, sendAsDocument } = require('../src/queue');

// timeScale shrinks the hour-long gaps to milliseconds: safe = 360 s → ~3.6 ms
function setup({ contacts, timeScale = 0.00001, random } = {}) {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'wab-q-')));
  const wa = new MockWA({ connectAfterMs: -1 });
  const bus = new Bus();
  wa.connect();
  store.set('contacts', contacts || [
    { id: 'c1', name: 'Rahul Sharma', phone: '919876543210', company: 'A', group: 'g1' },
    { id: 'c2', name: 'Priya Patel', phone: '919876500000', company: 'B', group: 'g1' }, // not on WhatsApp
    { id: 'c3', name: 'Amit Verma', phone: '919876549999', company: 'C', group: 'g2' },  // send fails
    { id: 'c4', name: 'Sneha Iyer', phone: '919876543211', company: 'D', group: 'g2' },
    { id: 'c5', name: 'Dup', phone: '919876543211', company: 'D', group: 'g2' },          // duplicate phone
  ]);
  const runner = new CampaignRunner({ store, wa, bus, timeScale, random });
  return { store, wa, bus, runner };
}

const until = async (fn, ms = 3000) => {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 5)); }
};

test('speed presets', () => {
  assert.equal(perHourFor('safe'), 10);
  assert.equal(perHourFor('fast'), 30);
  assert.equal(perHourFor('custom', 500), 60);
  assert.equal(perHourFor('custom', 0), 10);
});

test('full campaign: sent, skipped, failed, duplicates removed, personalised', async () => {
  const { runner, wa } = setup();
  const c = runner.create({ body: 'Hi {name}!', speed: 'fast' });
  assert.equal(c.items.length, 4);
  runner.start(c.id);
  await until(() => c.status === 'completed');
  assert.deepEqual(c.counts, { total: 4, sent: 2, skipped: 1, failed: 1, pending: 0 });
  assert.equal(c.items.find((i) => i.phone === '919876500000').error, 'not_on_whatsapp');
  assert.match(c.items.find((i) => i.phone === '919876549999').error, /Mock send failure/);
  assert.deepEqual(wa.sent.map((s) => s.text), ['Hi Rahul!', 'Hi Sneha!']);
  assert.ok(c.finishedAt);
});

test('group filter', () => {
  const { runner } = setup();
  assert.equal(runner.create({ body: 'x', group: 'g1' }).items.length, 2);
});

test('rejects empty message, no contacts, starting while disconnected, two at once', () => {
  const { runner, wa } = setup();
  assert.throws(() => runner.create({ body: '  ' }), /EMPTY_MESSAGE/);
  assert.throws(() => runner.create({ body: 'x', group: 'nope' }), /NO_CONTACTS/);
  const a = runner.create({ body: 'x' });
  const b = runner.create({ body: 'y' });
  wa.disconnect();
  assert.throws(() => runner.start(a.id), /NOT_CONNECTED/);
  wa.connect();
  runner.start(a.id);
  assert.throws(() => runner.start(b.id), /ANOTHER_RUNNING/);
  runner.stop(a.id);
});

test('gap between messages follows the speed (random 65–135 %)', async () => {
  const { runner } = setup({ timeScale: 0.0005, random: () => 0.5 }); // safe: 360 s * 0.0005 = 180 ms
  const c = runner.create({ body: 'x', speed: 'safe', contactIds: ['c1', 'c4'] });
  const t0 = Date.now();
  runner.start(c.id);
  await until(() => c.status === 'completed');
  const took = Date.now() - t0;
  assert.ok(took >= 170 && took < 600, 'took ' + took);
});

test('pause, resume, stop', async () => {
  const { runner, wa } = setup({ timeScale: 0.001 }); // fast: 120 s → 120 ms gaps
  const c = runner.create({ body: 'x', speed: 'fast', contactIds: ['c1', 'c4'] });
  runner.start(c.id);
  await until(() => c.counts.sent === 1);
  runner.pause(c.id);
  assert.equal(c.status, 'paused');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(wa.sent.length, 1, 'nothing sent while paused');
  runner.resume(c.id);
  await until(() => c.status === 'completed');
  assert.equal(wa.sent.length, 2);
  const d = runner.create({ body: 'y', speed: 'fast', contactIds: ['c1', 'c4'] });
  runner.start(d.id);
  await until(() => d.counts.sent === 1);
  runner.stop(d.id);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(d.status, 'stopped');
  assert.equal(d.counts.pending, 1);
});

test('quick pause → resume never runs two loops', async () => {
  const { runner, wa } = setup({ timeScale: 0.0005 });
  const c = runner.create({ body: 'x', speed: 'fast', contactIds: ['c1', 'c4'] });
  runner.start(c.id); runner.pause(c.id); runner.resume(c.id);
  await until(() => c.status === 'completed');
  assert.equal(wa.sent.length, 2);
});

test('WhatsApp disconnect auto-pauses; restart recovery pauses running campaigns', async () => {
  const { runner, wa, store } = setup({ timeScale: 0.001 });
  const c = runner.create({ body: 'x', speed: 'fast', contactIds: ['c1', 'c4'] });
  runner.start(c.id);
  await until(() => c.counts.sent === 1);
  wa.disconnect();
  assert.equal(c.status, 'paused');
  assert.equal(c.pauseReason, 'whatsapp_disconnected');
  c.status = 'running'; // simulate a crash mid-campaign
  runner.activeId = null;
  runner.recover();
  assert.equal(store.get('campaigns')[0].pauseReason, 'app_restarted');
});

test('STOP reply opts out and later campaigns skip that number', async () => {
  const { runner, wa, store } = setup();
  wa.receive('919876543210', ' Stop ');
  wa.receive('919876543210', 'STOP');
  wa.receive('919876543211', 'hello');
  assert.equal(store.get('optouts').length, 1);
  const c = runner.create({ body: 'x', contactIds: ['c1'] });
  runner.start(c.id);
  await until(() => c.status === 'completed');
  assert.equal(c.items[0].error, 'opted_out');
  assert.equal(wa.sent.length, 0);
});

test('media campaign uses caption and big videos go as document', async () => {
  const { runner, wa, store } = setup();
  fs.writeFileSync(store.mediaPath('m1'), 'x');
  store.set('media', [{ id: 'm1', filename: 'v.mp4', mimetype: 'video/mp4', size: 20 * 1024 * 1024 }]);
  let opts;
  const orig = wa.sendMedia.bind(wa);
  wa.sendMedia = (...a) => { opts = a[4]; return orig(...a); };
  const c = runner.create({ body: 'Offer for {name}', mediaId: 'm1', contactIds: ['c1'] });
  runner.start(c.id);
  await until(() => c.status === 'completed');
  assert.equal(wa.sent[0].caption, 'Offer for Rahul');
  assert.equal(opts.asDocument, true);
});

test('several attachments: caption on the first only, sent in order', async () => {
  const { runner, wa, store } = setup();
  const media = [
    { id: 'p1', filename: 'a.jpg', mimetype: 'image/jpeg', size: 10 },
    { id: 'p2', filename: 'b.jpg', mimetype: 'image/jpeg', size: 10 },
    { id: 'v1', filename: 'c.mp4', mimetype: 'video/mp4', size: 10 },
  ];
  for (const m of media) fs.writeFileSync(store.mediaPath(m.id), 'x');
  store.set('media', media);
  const c = runner.create({ body: 'Hi {name}', mediaIds: ['p1', 'p2', 'v1'], contactIds: ['c1'] });
  runner.start(c.id);
  await until(() => c.status === 'completed');
  assert.deepEqual(wa.sent.map((s) => s.mimetype), ['image/jpeg', 'image/jpeg', 'video/mp4']);
  assert.deepEqual(wa.sent.map((s) => s.caption), ['Hi Rahul', '', '']);
  assert.equal(c.items[0].status, 'sent');
  assert.equal(c.items[0].part, undefined);
});

test('a failed attachment is retried without resending the earlier ones', async () => {
  const { runner, wa, store } = setup();
  const media = [{ id: 'p1', filename: 'a.jpg', mimetype: 'image/jpeg', size: 10 }, { id: 'p2', filename: 'b.jpg', mimetype: 'image/jpeg', size: 10 }];
  for (const m of media) fs.writeFileSync(store.mediaPath(m.id), 'x');
  store.set('media', media);
  const orig = wa.sendMedia.bind(wa);
  let failOnce = true;
  wa.sendMedia = (chatId, file, ...rest) => {
    if (file.endsWith('p2') && failOnce) { failOnce = false; return Promise.reject(new Error('blip')); }
    return orig(chatId, file, ...rest);
  };
  const c = runner.create({ body: 'x', mediaIds: ['p1', 'p2'], contactIds: ['c1'] });
  runner.start(c.id);
  await until(() => c.status === 'completed');
  assert.deepEqual(wa.sent.map((s) => path.basename(s.file)), ['p1', 'p2']);
  assert.equal(c.items[0].status, 'sent');
});

test('attachment limits: 30 files of any type per message', () => {
  const { runner, store } = setup();
  const types = ['image/jpeg', 'video/mp4', 'application/pdf', 'application/zip'];
  const media = Array.from({ length: 31 }, (_, i) => ({ id: 'f' + i, filename: 'f' + i, mimetype: types[i % 4], size: 1 }));
  store.set('media', media);
  const ids = (n) => media.slice(0, n).map((m) => m.id);
  assert.doesNotThrow(() => runner.create({ mediaIds: ids(30), contactIds: ['c1'] }));
  assert.throws(() => runner.create({ mediaIds: ids(31), contactIds: ['c1'] }), /TOO_MANY_FILES/);
  assert.throws(() => runner.create({ mediaIds: ['nope'], contactIds: ['c1'] }), /MEDIA_NOT_FOUND/);
});

test('photo / video bubbles for small known types, everything else as a file', () => {
  const MB = 1024 * 1024;
  assert.equal(sendAsDocument({ mimetype: 'image/jpeg', size: 3 * MB }), false);
  assert.equal(sendAsDocument({ mimetype: 'video/quicktime', size: 8 * MB }), false);
  assert.equal(sendAsDocument({ mimetype: 'image/png', size: 60 * MB }), true);
  assert.equal(sendAsDocument({ mimetype: 'video/mp4', size: 100 * MB }), true);
  assert.equal(sendAsDocument({ mimetype: 'video/x-matroska', size: MB }), true);
  assert.equal(sendAsDocument({ mimetype: 'application/zip', size: MB }), true);
});

test('a clip WhatsApp cannot play is retried once as a file', async () => {
  const { runner, wa, store } = setup();
  fs.writeFileSync(store.mediaPath('m1'), 'x');
  store.set('media', [{ id: 'm1', filename: 'IMG_1.MOV', mimetype: 'video/quicktime', size: 1000 }]);
  const orig = wa.sendMedia.bind(wa);
  const tries = [];
  wa.sendMedia = (...a) => { tries.push(a[4].asDocument); if (!a[4].asDocument) throw new Error('codec'); return orig(...a); };
  const c = runner.create({ body: 'x', mediaIds: ['m1'], contactIds: ['c1'] });
  runner.start(c.id);
  await until(() => c.status === 'completed');
  assert.deepEqual(tries, [false, true]);
  assert.equal(wa.sent.length, 1);
  assert.equal(c.items[0].status, 'sent');
});
