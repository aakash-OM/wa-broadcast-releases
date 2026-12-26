// Real WhatsApp through WhatsApp Web (whatsapp-web.js + headless Chrome).
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { BaseWA } = require('./base');

// Google Chrome first, then Microsoft Edge (Chromium, ships with every Windows 10/11 PC and
// has the video codecs), so customers never have to install a browser.
const CHROME_GUESSES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
];

function findChrome(preferred) {
  if (preferred && fs.existsSync(preferred)) return preferred;
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const local = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe');
  return [local, ...CHROME_GUESSES].find((p) => p && fs.existsSync(p)) || undefined;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Files up to this size may fall back to the old base64 route if staging from disk fails.
const BASE64_MAX = 48 * 1024 * 1024;
// A 200 MB upload on a slow line takes a while; the default 3 minute limit would cut it off
// and the retry would send the file twice.
const PROTOCOL_TIMEOUT = 45 * 60 * 1000;

class RealWA extends BaseWA {
  constructor({ dataDir, getSettings }) {
    super();
    this.dataDir = dataDir;
    this.getSettings = getSettings;
    this.client = null;
  }

  async start() {
    await this.stop();
    this.setState({ status: 'starting', qr: null, error: null });
    const { Client, LocalAuth } = require('whatsapp-web.js');
    // Real Google Chrome is needed for sending videos (bundled Chromium lacks the codecs).
    const executablePath = findChrome(this.getSettings().chromePath);
    const client = new Client({
      authStrategy: new LocalAuth({ dataPath: path.join(this.dataDir, 'session') }),
      puppeteer: { headless: true, executablePath, protocolTimeout: PROTOCOL_TIMEOUT, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] },
    });
    this.client = client;

    client.on('qr', async (qr) => this.setState({ status: 'qr', qr: await QRCode.toDataURL(qr, { margin: 1, width: 320 }) }));
    client.on('authenticated', () => this.setState({ status: 'authenticating', qr: null }));
    client.on('ready', () => {
      const i = client.info || {};
      this.setState({ status: 'ready', qr: null, me: { name: i.pushname || '', number: i.wid ? i.wid.user : '' } });
    });
    client.on('auth_failure', (m) => this.setState({ status: 'error', error: 'AUTH_FAILURE: ' + m }));
    client.on('disconnected', (reason) => this.setState({ status: 'disconnected', me: null, error: String(reason) }));
    client.on('message', (msg) => {
      if (msg.fromMe || msg.from.endsWith('@g.us')) return;
      this.emit('incoming', { from: msg.from.replace(/@.*/, ''), body: msg.body || '' });
    });

    client.initialize().catch((e) => {
      if (this.client === client) this.setState({ status: 'error', error: e.message });
    });
  }

  async stop() {
    const c = this.client;
    this.client = null;
    if (c) { try { await c.destroy(); } catch (_) {} }
  }

  async logout() {
    const c = this.client;
    if (c && this.ready) { try { await c.logout(); } catch (_) {} }
    await this.stop();
    this.setState({ status: 'disconnected', me: null, qr: null });
  }

  _need() { if (!this.client || !this.ready) throw new Error('WhatsApp not connected'); return this.client; }

  async isRegistered(phone) {
    const id = await this._need().getNumberId(String(phone));
    return id ? id._serialized : null;
  }

  async _typing(chatId, text, opts) {
    if (!opts || !opts.typing) return;
    try {
      const chat = await this.client.getChatById(chatId);
      await chat.sendStateTyping();
      await sleep(Math.min(1500 + String(text || '').length * 35, 6000) * (opts.timeScale || 1));
      await chat.clearState();
    } catch (_) { /* best effort */ }
  }

  async sendText(chatId, text, opts) {
    const c = this._need();
    await this._typing(chatId, text, opts);
    await c.sendMessage(chatId, text);
  }

  async sendMedia(chatId, file, mimetype, caption, opts = {}) {
    const c = this._need();
    const { MessageMedia } = require('whatsapp-web.js');
    const filename = opts.filename || path.basename(file);
    const media = new MessageMedia(mimetype, '', filename);
    try {
      media.wabKey = await stageFile(c.pupPage, file, mimetype, filename);
    } catch (e) {
      const size = opts.size ?? (await fs.promises.stat(file)).size;
      if (size > BASE64_MAX) throw e;
      media.data = await fs.promises.readFile(file, { encoding: 'base64' });
    }
    await this._typing(chatId, caption, opts);
    // Timing in the log shows whether WhatsApp uploads a file again for every customer.
    const t0 = Date.now();
    await c.sendMessage(chatId, media, { caption: caption || '', sendMediaAsDocument: !!opts.asDocument });
    console.log(`[media] ${filename} ${((opts.size || 0) / 1048576).toFixed(1)} MB sent in ${((Date.now() - t0) / 1000).toFixed(1)} s (${media.wabKey ? 'from disk' : 'base64'})`);
  }
}

// whatsapp-web.js passes a file to the WhatsApp page as one base64 string, which breaks for
// big files (the browser connection has a message size limit, and it needs several times the
// file size in memory). Instead the page's own Chrome reads the file from disk through a
// hidden file input, and the library is told to use that File. Staged files are kept for the
// rest of the session, so a campaign reads each attachment once, not once per customer.
async function stageFile(page, file, mimetype, filename) {
  const key = path.basename(file);
  const ready = await page.evaluate((k) => {
    const W = window.WWebJS;
    if (W && !W.mediaInfoToFile.__wab) {
      const original = W.mediaInfoToFile;
      W.mediaInfoToFile = (info) => (info && info.wabKey && window.__wabFiles && window.__wabFiles[info.wabKey]) || original(info);
      W.mediaInfoToFile.__wab = true;
    }
    window.__wabFiles = window.__wabFiles || {};
    return !!window.__wabFiles[k];
  }, key);
  if (ready) return key;

  const input = await page.evaluateHandle(() => {
    const el = document.createElement('input');
    el.type = 'file';
    el.style.display = 'none';
    // keep WhatsApp's own page from noticing the file being picked
    for (const ev of ['input', 'change']) el.addEventListener(ev, (e) => e.stopPropagation());
    document.body.appendChild(el);
    return el;
  });
  try {
    await input.uploadFile(file);
    await page.evaluate((el, k, name, type) => {
      const f = el.files[0];
      if (!f) throw new Error('could not read the attachment');
      window.__wabFiles[k] = new File([f], name, { type, lastModified: Date.now() });
    }, input, key, filename, mimetype);
  } finally {
    await page.evaluate((el) => el.remove(), input).catch(() => {});
    await input.dispose().catch(() => {});
  }
  return key;
}

module.exports = { RealWA, findChrome, stageFile };
