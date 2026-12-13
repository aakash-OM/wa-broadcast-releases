// Entry point:  npm start  (real WhatsApp)   ·   npm run mock  (demo, no phone needed)
const { exec } = require('child_process');
const { loadConfig } = require('./config');
const { Store, newId } = require('./store');
const { Bus } = require('./events');
const { createWA } = require('./wa');
const { CampaignRunner } = require('./queue');
const { createApp } = require('./app');

const DEFAULT_TEMPLATES = [
  { name: 'Festive offer', body: '{Hi|Hello|Namaste} {name} 👋\nOur festive sale is live! Flat 20% off this week only.\nReply YES to book. Reply STOP to unsubscribe.' },
  { name: 'त्योहार ऑफ़र', body: 'नमस्ते {name} जी 🙏\nहमारी त्योहार सेल शुरू हो गई है! इस हफ़्ते 20% की छूट।\nबुकिंग के लिए YES लिखें। मैसेज बंद करने के लिए STOP लिखें।' },
];

function boot(overrides = {}) {
  const config = loadConfig(overrides);
  const store = new Store(config.dataDir);
  if (!store.get('templates').length) {
    store.set('templates', DEFAULT_TEMPLATES.map((t) => ({ id: newId(), ...t, mediaIds: [], createdAt: new Date().toISOString() })));
  }
  const bus = new Bus();
  const wa = createWA({ mock: config.mock, dataDir: config.dataDir, getSettings: () => store.get('settings'), mockOptions: config.mockOptions });
  wa.on('state', (s) => bus.publish('wa', s));
  const runner = new CampaignRunner({ store, wa, bus, timeScale: config.timeScale });
  runner.recover();
  const app = createApp({ config, store, wa, bus, runner });
  return { config, store, bus, wa, runner, app };
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

if (require.main === module) {
  const { config, app, wa, store } = boot();
  const server = app.listen(config.port, config.host, () => {
    const url = `http://localhost:${config.port}`;
    console.log(`\n  WA Broadcast is running → ${url}${config.mock ? '   (DEMO MODE — no real messages)' : ''}`);
    console.log('  Keep this window open while campaigns are sending.\n');
    if (!process.argv.includes('--no-open')) openBrowser(url);
    wa.start();
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error(`\n  Port ${config.port} is busy — WA Broadcast may already be running. Open http://localhost:${config.port}\n`);
    else console.error(e);
    process.exit(1);
  });
  const shutdown = async () => { await store.flush(); await wa.stop(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { boot };
