// Campaign runner: sends one message at a time with human-like gaps.
// Runs inside the Node process, so it keeps going if the browser tab is closed.
const { newId } = require('./store');
const { render } = require('./template');

const SPEEDS = { safe: 10, normal: 20, fast: 30 };
const MAX_PER_HOUR = 60;
// Any file type can be attached. WhatsApp shows these as a photo / video / audio bubble;
// everything else, and anything over 16 MB, goes as a file (document) at full quality.
const MEDIA_LIMITS = { files: 30, fileBytes: 200 * 1024 * 1024 };
const INLINE_MAX = 16 * 1024 * 1024;
const INLINE_TYPES = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp|quicktime)|audio\/(mpeg|mp4|ogg|aac))$/;

const sendAsDocument = (m) => !INLINE_TYPES.test(m.mimetype) || m.size > INLINE_MAX;

// Accepts the new { mediaIds: [] } or the older single { mediaId }.
function mediaIdsOf(b) {
  if (!b) return [];
  if (Array.isArray(b.mediaIds)) return [...new Set(b.mediaIds.filter((x) => typeof x === 'string' && x))];
  return b.mediaId ? [String(b.mediaId)] : [];
}

// Checks every id exists and the per-message file limit is respected.
function checkMedia(store, ids) {
  const all = store.get('media');
  for (const id of ids) if (!all.some((x) => x.id === id)) throw httpError(400, 'MEDIA_NOT_FOUND');
  if (ids.length > MEDIA_LIMITS.files) throw httpError(400, 'TOO_MANY_FILES');
  return ids;
}

function perHourFor(speed, custom) {
  if (speed === 'custom') return Math.max(1, Math.min(MAX_PER_HOUR, Number(custom) || SPEEDS.safe));
  return SPEEDS[speed] || SPEEDS.safe;
}

function countItems(items) {
  const c = { total: items.length, sent: 0, skipped: 0, failed: 0, pending: 0 };
  for (const it of items) c[it.status] = (c[it.status] || 0) + 1;
  return c;
}

function summary(c) {
  const { items, ...rest } = c;
  return rest;
}

class CampaignRunner {
  constructor({ store, wa, bus, timeScale = 1, random = Math.random }) {
    Object.assign(this, { store, wa, bus, timeScale, random });
    this.activeId = null;
    this.wakeFn = null;
    this.loopPromise = null;
    wa.on('state', (s) => {
      if (s.status !== 'ready' && this.activeId) this.pause(this.activeId, 'whatsapp_disconnected');
    });
    wa.on('incoming', (m) => this.handleIncoming(m));
  }

  list() { return this.store.get('campaigns'); }
  get(id) { return this.list().find((c) => c.id === id); }

  // Called once at boot: anything that was mid-send when the app closed waits for the user.
  recover() {
    let changed = false;
    for (const c of this.list()) if (c.status === 'running') { c.status = 'paused'; c.pauseReason = 'app_restarted'; changed = true; }
    if (changed) this.store.save('campaigns');
  }

  create(b = {}) {
    const { name, group = 'all', contactIds, body = '', speed, customPerHour, typing } = b;
    const mediaIds = checkMedia(this.store, mediaIdsOf(b));
    if (!String(body).trim() && !mediaIds.length) throw httpError(400, 'EMPTY_MESSAGE');
    const settings = this.store.get('settings');
    let contacts = this.store.get('contacts');
    if (Array.isArray(contactIds) && contactIds.length) { const ids = new Set(contactIds); contacts = contacts.filter((c) => ids.has(c.id)); }
    else if (group && group !== 'all') contacts = contacts.filter((c) => c.group === group);
    if (!contacts.length) throw httpError(400, 'NO_CONTACTS');
    const seen = new Set();
    const items = [];
    for (const c of contacts) {
      if (seen.has(c.phone)) continue;
      seen.add(c.phone);
      items.push({ contactId: c.id, name: c.name, phone: c.phone, company: c.company || '', status: 'pending', error: null, at: null });
    }
    const sp = speed || settings.speed;
    const campaign = {
      id: newId(),
      name: String(name || '').trim() || 'Campaign ' + new Date().toLocaleDateString('en-IN'),
      status: 'draft', group,
      speed: { preset: sp, perHour: perHourFor(sp, customPerHour ?? settings.customPerHour), typing: typing ?? settings.typing },
      message: { body: String(body), mediaIds },
      items, counts: countItems(items),
      createdAt: new Date().toISOString(), startedAt: null, finishedAt: null, pauseReason: null, nextAt: null,
    };
    this.list().unshift(campaign);
    this.store.save('campaigns');
    this.bus.publish('campaign', summary(campaign));
    return campaign;
  }

  start(id) {
    const c = this.get(id);
    if (!c) throw httpError(404, 'NOT_FOUND');
    if (this.activeId && this.activeId !== id) throw httpError(409, 'ANOTHER_RUNNING');
    if (!['draft', 'paused'].includes(c.status)) throw httpError(409, 'BAD_STATE');
    if (!this.wa.ready) throw httpError(409, 'NOT_CONNECTED');
    c.status = 'running';
    c.pauseReason = null;
    c.startedAt = c.startedAt || new Date().toISOString();
    this.activeId = id;
    this.gen = (this.gen || 0) + 1;
    this._persist(c);
    // Wait for any previous loop to finish its in-flight message first, so a quick
    // pause → resume can never send the same message twice.
    const gen = this.gen;
    this.loopPromise = (this.loopPromise || Promise.resolve())
      .then(() => this._loop(c, gen))
      .catch((e) => { console.error('[queue]', e); this.pause(id, 'error'); });
    return c;
  }

  resume(id) { return this.start(id); }

  pause(id, reason = 'user') {
    const c = this.get(id);
    if (!c || c.status !== 'running') return c;
    c.status = 'paused';
    c.pauseReason = reason;
    c.nextAt = null;
    if (this.activeId === id) this.activeId = null;
    this._wake();
    this._persist(c);
    return c;
  }

  stop(id) {
    const c = this.get(id);
    if (!c) throw httpError(404, 'NOT_FOUND');
    if (['completed', 'stopped'].includes(c.status)) return c;
    c.status = 'stopped';
    c.finishedAt = new Date().toISOString();
    c.nextAt = null;
    if (this.activeId === id) this.activeId = null;
    this._wake();
    this._persist(c);
    return c;
  }

  remove(id) {
    const c = this.get(id);
    if (!c) throw httpError(404, 'NOT_FOUND');
    if (c.status === 'running') throw httpError(409, 'BAD_STATE');
    this.store.set('campaigns', this.list().filter((x) => x.id !== id));
  }

  handleIncoming({ from, body }) {
    const word = String(body || '').trim().toLowerCase();
    if (!['stop', 'unsubscribe', 'रोकें', 'बंद', 'band', 'ruko'].includes(word)) return;
    const optouts = this.store.get('optouts');
    if (!optouts.find((o) => o.phone === from)) {
      optouts.push({ phone: from, at: new Date().toISOString(), source: 'reply' });
      this.store.save('optouts');
      this.bus.publish('optout', { phone: from });
    }
  }

  _persist(c) {
    c.counts = countItems(c.items);
    this.store.save('campaigns');
    this.bus.publish('campaign', summary(c));
  }

  _wake() { if (this.wakeFn) { this.wakeFn(); this.wakeFn = null; } }

  _wait(ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.wakeFn = null; resolve(); }, ms);
      this.wakeFn = () => { clearTimeout(t); resolve(); };
    });
  }

  _gapMs(c) {
    const base = 3600000 / c.speed.perHour;
    return base * (0.65 + this.random() * 0.7) * this.timeScale;
  }

  async _loop(c, gen) {
    // gen guards against two loops after a quick pause → resume.
    const running = () => c.status === 'running' && this.activeId === c.id && this.gen === gen;
    while (running()) {
      const item = c.items.find((i) => i.status === 'pending');
      if (!item) {
        c.status = 'completed';
        c.finishedAt = new Date().toISOString();
        c.nextAt = null;
        this.activeId = null;
        this._persist(c);
        return;
      }
      const t0 = Date.now();
      await this._sendOne(c, item);
      if (!running()) { this._persist(c); return; }
      this._persist(c);
      this.bus.publish('campaign_item', { id: c.id, item });
      // No gap needed after a skip (nothing was sent) or after the last message.
      if (item.status === 'skipped' || !c.items.some((i) => i.status === 'pending')) continue;
      const gap = Math.max(0, this._gapMs(c) - (Date.now() - t0));
      c.nextAt = new Date(Date.now() + gap).toISOString();
      this.bus.publish('campaign', summary(c));
      await this._wait(gap);
    }
  }

  async _sendOne(c, item) {
    if (this.store.get('optouts').some((o) => o.phone === item.phone)) return mark(item, 'skipped', 'opted_out');
    let chatId;
    try {
      chatId = await this.wa.isRegistered(item.phone);
    } catch (e) {
      // Connection dropped: leave it pending, the disconnect handler pauses the campaign.
      if (!this.wa.ready) return mark(item, 'pending', null);
      return mark(item, 'failed', String(e.message || e).slice(0, 200));
    }
    if (!chatId) return mark(item, 'skipped', 'not_on_whatsapp');

    const text = render(c.message.body, item, this.random);
    const all = this.store.get('media');
    const media = mediaIdsOf(c.message).map((id) => all.find((m) => m.id === id)).filter(Boolean);
    const opts = { typing: c.speed.typing, timeScale: this.timeScale };
    // item.part remembers how many attachments already went out, so a retry or a
    // resume after a disconnect never sends the same photo twice.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (media.length) {
          for (let i = item.part || 0; i < media.length; i++) {
            const m = media[i];
            const asDocument = sendAsDocument(m);
            // The text goes as the caption of the first attachment; typing only shows once.
            const send = (doc) => this.wa.sendMedia(chatId, this.store.mediaPath(m.id), m.mimetype, i === 0 ? text : '', { ...opts, typing: opts.typing && i === 0, asDocument: doc, filename: m.filename, size: m.size });
            try {
              await send(asDocument);
            } catch (e) {
              // WhatsApp could not process it as a photo / video (e.g. an iPhone HEVC clip):
              // send the same file as a document instead of failing the contact.
              if (asDocument || !this.wa.ready) throw e;
              await send(true);
            }
            item.part = i + 1;
          }
        } else {
          await this.wa.sendText(chatId, text, opts);
        }
        return mark(item, 'sent', null);
      } catch (e) {
        if (!this.wa.ready) return mark(item, 'pending', null);
        if (attempt === 2) return mark(item, 'failed', String(e.message || e).slice(0, 200));
        await this._wait(5000 * this.timeScale);
      }
    }
  }
}

function mark(item, status, error) {
  item.status = status; item.error = error; item.at = status === 'pending' ? null : new Date().toISOString();
  if (status !== 'pending') delete item.part;
}

function httpError(status, code) { const e = new Error(code); e.status = status; e.code = code; return e; }

module.exports = { CampaignRunner, MEDIA_LIMITS, sendAsDocument, mediaIdsOf, checkMedia, SPEEDS, perHourFor, countItems, summary, httpError };
