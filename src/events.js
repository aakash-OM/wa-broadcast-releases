const { EventEmitter } = require('events');

// One bus for everything the UI needs live: WhatsApp state and campaign progress.
class Bus extends EventEmitter {
  constructor() { super(); this.setMaxListeners(100); }
  publish(type, data) { this.emit('event', { type, data }); }
}

module.exports = { Bus };
