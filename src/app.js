const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const QRCode = require('qrcode');

const { newId } = require('./store');
const { normalizePhone } = require('./phone');
const { parseContacts, sampleWorkbook, reportWorkbook } = require('./excel');
const { summary, httpError, SPEEDS, MEDIA_LIMITS, mediaIdsOf, checkMedia } = require('./queue');
const { authMiddleware, localOnly } = require('./auth');

const pkg = require('../package.json');
const LANGS = ['en', 'hi', 'gu', 'mr'];
// Browsers often send no type (or a generic one) for iPhone files, so trust the extension then.
const EXT_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp', mkv: 'video/x-matroska', avi: 'video/x-msvideo', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', aac: 'audio/aac', wav: 'audio/wav', pdf: 'application/pdf',
};
// Only these are shown inside the app; every other upload is served as a download.
const SAFE_INLINE = /^(image\/(jpeg|png|webp|gif)|video\/|audio\/|application\/pdf$)/;
const extOf = (name) => (/\.([a-z0-9]+)$/i.exec(name) || [])[1]?.toLowerCase() || '';

// iPhone photos (HEIC) do not open in WhatsApp, so they are turned into JPG once, on upload.
async function heicToJpeg(file) {
  const convert = require('heic-convert');
  const out = await convert({ buffer: await fs.promises.readFile(file), format: 'JPEG', quality: 0.92 });
  await fs.promises.writeFile(file, Buffer.from(out));
  return (await fs.promises.stat(file)).size;
}
const XLSX_EXT = /\.(xlsx|csv)$/i;

function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254')) return a.address;
  }
  return null;
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function createApp({ config, store, wa, bus, runner }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(authMiddleware(() => store.get('settings').accessToken));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(config.root, 'public'), { index: 'index.html' }));

  const sheetUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
  const mediaUpload = multer({
    storage: multer.diskStorage({
      destination: path.join(store.dir, 'media'),
      filename: (_req, _f, cb) => cb(null, newId()),
    }),
    limits: { fileSize: MEDIA_LIMITS.fileBytes },
    defParamCharset: 'utf8', // keeps Hindi / Gujarati file names readable
  });

  // ---------- state & live events ----------
  app.get('/api/state', (req, res) => {
    const { accessToken, ...settings } = store.get('settings');
    res.json({ wa: wa.state, settings, mock: !!config.mock, version: pkg.version, isLocal: req.isLocal, speeds: SPEEDS, languages: LANGS, mediaLimits: MEDIA_LIMITS });
  });

  app.get('/api/events', (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    send('wa', wa.state);
    const onEvent = ({ type, data }) => send(type, data);
    bus.on('event', onEvent);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); bus.off('event', onEvent); });
  });

  // ---------- WhatsApp session ----------
  app.post('/api/wa/refresh', localOnly, wrap(async (_req, res) => { await wa.stop(); wa.start(); res.json({ ok: true }); }));
  app.post('/api/wa/logout', localOnly, wrap(async (_req, res) => {
    if (runner.activeId) runner.pause(runner.activeId, 'logged_out');
    await wa.logout();
    wa.start();
    res.json({ ok: true });
  }));

  // ---------- settings ----------
  app.put('/api/settings', (req, res) => {
    const s = store.get('settings');
    const b = req.body || {};
    if (b.language !== undefined) { if (!LANGS.includes(b.language)) throw httpError(400, 'BAD_LANGUAGE'); s.language = b.language; }
    if (b.onboarded !== undefined) s.onboarded = !!b.onboarded;
    if (b.countryCode !== undefined) { const cc = String(b.countryCode).replace(/\D/g, ''); if (!cc || cc.length > 4) throw httpError(400, 'BAD_COUNTRY_CODE'); s.countryCode = cc; }
    if (b.speed !== undefined) { if (![...Object.keys(SPEEDS), 'custom'].includes(b.speed)) throw httpError(400, 'BAD_SPEED'); s.speed = b.speed; }
    if (b.customPerHour !== undefined) s.customPerHour = Math.max(1, Math.min(60, Number(b.customPerHour) || 10));
    if (b.typing !== undefined) s.typing = !!b.typing;
    if (b.chromePath !== undefined && req.isLocal) s.chromePath = String(b.chromePath).slice(0, 400);
    store.save('settings');
    const { accessToken, ...out } = s;
    res.json(out);
  });

  app.get('/api/phone-access', localOnly, wrap(async (_req, res) => {
    const ip = lanIp();
    if (!ip) return res.json({ url: null, qr: null });
    const url = `http://${ip}:${config.port}/?k=${store.get('settings').accessToken}`;
    res.json({ url, qr: await QRCode.toDataURL(url, { margin: 1, width: 320 }) });
  }));

  app.post('/api/phone-access/reset', localOnly, (_req, res) => {
    store.get('settings').accessToken = require('crypto').randomBytes(16).toString('hex');
    store.save('settings');
    res.json({ ok: true });
  });

  // ---------- contacts ----------
  app.get('/api/contacts', (req, res) => {
    let list = store.get('contacts');
    if (req.query.group && req.query.group !== 'all') list = list.filter((c) => c.group === req.query.group);
    const q = String(req.query.q || '').toLowerCase().trim();
    if (q) list = list.filter((c) => (c.name + ' ' + c.phone + ' ' + c.company).toLowerCase().includes(q));
    const optouts = new Set(store.get('optouts').map((o) => o.phone));
    res.json(list.map((c) => ({ ...c, optedOut: optouts.has(c.phone) })));
  });

  app.get('/api/groups', (_req, res) => {
    const counts = {};
    for (const c of store.get('contacts')) counts[c.group] = (counts[c.group] || 0) + 1;
    res.json([{ name: 'all', count: store.get('contacts').length }, ...Object.entries(counts).map(([name, count]) => ({ name, count }))]);
  });

  function upsertContacts(rows, group) {
    const list = store.get('contacts');
    const byPhone = new Map(list.map((c) => [c.phone, c]));
    let added = 0, updated = 0;
    for (const r of rows) {
      const ex = byPhone.get(r.phone);
      if (ex) { Object.assign(ex, { name: r.name || ex.name, company: r.company || ex.company, group }); updated++; }
      else { const c = { id: newId(), name: r.name, phone: r.phone, company: r.company || '', group, createdAt: new Date().toISOString() }; list.push(c); byPhone.set(c.phone, c); added++; }
    }
    store.save('contacts');
    return { added, updated };
  }

  const cleanGroup = (g) => String(g || '').trim().slice(0, 40) || 'My customers';

  app.post('/api/contacts', (req, res) => {
    const b = req.body || {};
    const phone = normalizePhone(b.phone, store.get('settings').countryCode);
    if (!phone) throw httpError(400, 'INVALID_PHONE');
    res.json(upsertContacts([{ name: String(b.name || '').trim().slice(0, 80), phone, company: String(b.company || '').trim().slice(0, 80) }], cleanGroup(b.group)));
  });

  app.post('/api/contacts/import', sheetUpload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw httpError(400, 'NO_FILE');
    if (!XLSX_EXT.test(req.file.originalname)) throw httpError(400, 'BAD_FILE_TYPE');
    let parsed;
    try { parsed = await parseContacts(req.file.buffer, req.file.originalname, store.get('settings').countryCode); }
    catch (e) { throw httpError(400, 'UNREADABLE_FILE'); }
    if (parsed.error) throw httpError(400, parsed.error);
    if (req.body.mode === 'replace') store.set('contacts', []);
    const r = upsertContacts(parsed.contacts, cleanGroup(req.body.group));
    res.json({ ...r, invalid: parsed.invalid.length, invalidRows: parsed.invalid.slice(0, 20) });
  }));

  app.get('/api/contacts/sample.xlsx', wrap(async (_req, res) => {
    res.attachment('sample-contacts.xlsx').type('xlsx').send(Buffer.from(await sampleWorkbook()));
  }));

  app.delete('/api/contacts/:id', (req, res) => {
    store.set('contacts', store.get('contacts').filter((c) => c.id !== req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/contacts/delete', (req, res) => {
    const b = req.body || {};
    let list = store.get('contacts');
    if (b.all) list = [];
    else if (b.group) list = list.filter((c) => c.group !== b.group);
    else if (Array.isArray(b.ids)) { const ids = new Set(b.ids); list = list.filter((c) => !ids.has(c.id)); }
    store.set('contacts', list);
    res.json({ ok: true, left: list.length });
  });

  // ---------- templates ----------
  app.get('/api/templates', (_req, res) => res.json(store.get('templates')));

  // Older templates stored one mediaId; move them to the mediaIds list once.
  let migrated = false;
  for (const t of store.get('templates')) {
    if (!Array.isArray(t.mediaIds)) { t.mediaIds = mediaIdsOf(t); migrated = true; }
    if ('mediaId' in t) { delete t.mediaId; migrated = true; }
  }
  if (migrated) store.save('templates');

  const tplFields = (b) => ({ name: String(b.name || '').trim().slice(0, 60) || 'Untitled', body: String(b.body || '').slice(0, 4000), mediaIds: checkMedia(store, mediaIdsOf(b)) });

  app.post('/api/templates', (req, res) => {
    const t = { id: newId(), ...tplFields(req.body || {}), createdAt: new Date().toISOString() };
    store.get('templates').unshift(t);
    store.save('templates');
    res.json(t);
  });

  app.put('/api/templates/:id', (req, res) => {
    const t = store.get('templates').find((x) => x.id === req.params.id);
    if (!t) throw httpError(404, 'NOT_FOUND');
    const b = req.body || {};
    Object.assign(t, tplFields({ ...t, ...b, mediaIds: b.mediaIds || (b.mediaId !== undefined ? mediaIdsOf(b) : t.mediaIds) }));
    store.save('templates');
    res.json(t);
  });

  app.delete('/api/templates/:id', (req, res) => {
    store.set('templates', store.get('templates').filter((x) => x.id !== req.params.id));
    res.json({ ok: true });
  });

  // ---------- media ----------
  app.post('/api/media', mediaUpload.single('file'), wrap(async (req, res) => {
    if (!req.file) throw httpError(400, 'NO_FILE');
    const m = { id: req.file.filename, filename: path.basename(req.file.originalname).slice(0, 120) || 'file', mimetype: req.file.mimetype, size: req.file.size, createdAt: new Date().toISOString() };
    const byExt = EXT_TYPES[extOf(m.filename)];
    if (byExt && (!m.mimetype || m.mimetype === 'application/octet-stream' || /hei[cf]/.test(byExt))) m.mimetype = byExt;
    if (/^image\/hei[cf]/.test(m.mimetype)) {
      try {
        m.size = await heicToJpeg(req.file.path);
        m.mimetype = 'image/jpeg';
        m.filename = m.filename.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
      } catch (e) { console.error('[media] HEIC conversion failed, sending as a file:', e.message); }
    }
    store.get('media').push(m);
    store.save('media');
    res.json(m);
  }));

  app.get('/api/media/:id/meta', (req, res) => {
    const m = store.get('media').find((x) => x.id === req.params.id);
    if (!m) throw httpError(404, 'NOT_FOUND');
    res.json(m);
  });

  app.get('/api/media/:id', (req, res) => {
    const m = store.get('media').find((x) => x.id === req.params.id);
    if (!m || !fs.existsSync(store.mediaPath(m.id))) throw httpError(404, 'NOT_FOUND');
    res.set('X-Content-Type-Options', 'nosniff');
    if (!SAFE_INLINE.test(m.mimetype)) res.attachment(m.filename);
    res.type(m.mimetype).sendFile(store.mediaPath(m.id));
  });

  // ---------- campaigns ----------
  app.get('/api/campaigns', (_req, res) => res.json(runner.list().map(summary)));

  app.get('/api/campaigns/:id', (req, res) => {
    const c = runner.get(req.params.id);
    if (!c) throw httpError(404, 'NOT_FOUND');
    res.json(c);
  });

  app.post('/api/campaigns', (req, res) => {
    const b = req.body || {};
    const c = runner.create(b);
    if (b.start) runner.start(c.id);
    res.json(summary(c));
  });

  for (const action of ['start', 'pause', 'resume', 'stop']) {
    app.post(`/api/campaigns/:id/${action}`, (req, res) => {
      if (!runner.get(req.params.id)) throw httpError(404, 'NOT_FOUND');
      res.json(summary(runner[action](req.params.id)));
    });
  }

  app.delete('/api/campaigns/:id', (req, res) => { runner.remove(req.params.id); res.json({ ok: true }); });

  app.get('/api/campaigns/:id/report.xlsx', wrap(async (req, res) => {
    const c = runner.get(req.params.id);
    if (!c) throw httpError(404, 'NOT_FOUND');
    const safe = c.name.replace(/[^\w\- ]+/g, '').trim() || 'report';
    res.attachment(`${safe}.xlsx`).type('xlsx').send(Buffer.from(await reportWorkbook(c)));
  }));

  // ---------- opt-outs ----------
  app.get('/api/optouts', (_req, res) => res.json(store.get('optouts')));
  app.delete('/api/optouts/:phone', (req, res) => {
    store.set('optouts', store.get('optouts').filter((o) => o.phone !== req.params.phone));
    res.json({ ok: true });
  });

  // ---------- errors ----------
  app.use('/api', (_req, _res, next) => next(httpError(404, 'NOT_FOUND')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'FILE_TOO_BIG' : 'UPLOAD_ERROR' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'BAD_JSON' });
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: err.code || (status >= 500 ? 'SERVER_ERROR' : err.message) });
  });

  return app;
}

module.exports = { createApp, lanIp };
