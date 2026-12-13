// Fake WhatsApp for demos and tests. Shows a QR, "connects" after a delay, and sends instantly.
// Numbers ending in 0000 are "not on WhatsApp"; numbers ending in 9999 fail to send.
const QRCode = require('qrcode');
const { BaseWA } = require('./base');

class MockWA extends BaseWA {
  constructor({ connectAfterMs = 6000, failRate = 0 } = {}) {
    super();
    this.connectAfterMs = connectAfterMs;
    this.failRate = failRate;
    this.sent = [];
    this.timer = null;
  }

  async start() {
    clearTimeout(this.timer);
    this.setState({ status: 'qr', qr: await QRCode.toDataURL('MOCK-' + Date.now(), { margin: 1, width: 320 }), me: null, error: null });
    if (this.connectAfterMs >= 0) this.timer = setTimeout(() => this.connect(), this.connectAfterMs);
  }

  connect() { this.setState({ status: 'ready', qr: null, me: { name: 'Demo Shop', number: '919999900001' } }); }

  disconnect(reason = 'PHONE_OFFLINE') { this.setState({ status: 'disconnected', me: null, error: reason }); }

  async stop() { clearTimeout(this.timer); }

  async logout() { clearTimeout(this.timer); this.setState({ status: 'disconnected', me: null, qr: null }); }

  async isRegistered(phone) {
    if (!this.ready) throw new Error('WhatsApp not connected');
    return String(phone).endsWith('0000') ? null : phone + '@c.us';
  }

  _check(chatId) {
    if (!this.ready) throw new Error('WhatsApp not connected');
    if (chatId.startsWith && chatId.includes('9999@') ) throw new Error('Mock send failure');
    if (Math.random() < this.failRate) throw new Error('Mock random failure');
  }

  async sendText(chatId, text) { this._check(chatId); this.sent.push({ chatId, text }); }

  async sendMedia(chatId, file, mimetype, caption) { this._check(chatId); this.sent.push({ chatId, file, mimetype, caption }); }

  // Test helper: simulate someone replying
  receive(from, body) { this.emit('incoming', { from, body }); }
}

module.exports = { MockWA };
