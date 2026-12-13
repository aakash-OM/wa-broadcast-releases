const { EventEmitter } = require('events');

// Common shape for every WhatsApp adapter (real, mock, and later the official Cloud API).
class BaseWA extends EventEmitter {
  constructor() {
    super();
    this.state = { status: 'starting', qr: null, me: null, error: null };
  }
  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }
  get ready() { return this.state.status === 'ready'; }
  async start() { throw new Error('not implemented'); }
  async stop() {}
  async logout() {}
  async isRegistered(_phone) { throw new Error('not implemented'); }
  async sendText(_chatId, _text, _opts) { throw new Error('not implemented'); }
  async sendMedia(_chatId, _file, _mimetype, _caption, _opts) { throw new Error('not implemented'); }
}

module.exports = { BaseWA };
