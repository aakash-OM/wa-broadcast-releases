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
      puppeteer: { headless: true, executablePath, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] },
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
    const data = await fs.promises.readFile(file, { encoding: 'base64' });
    const media = new MessageMedia(mimetype, data, opts.filename || path.basename(file));
    await this._typing(chatId, caption, opts);
    await c.sendMessage(chatId, media, { caption: caption || '', sendMediaAsDocument: !!opts.asDocument });
  }
}

module.exports = { RealWA, findChrome };
