const path = require('path');

function loadConfig(overrides = {}) {
  const argv = process.argv.slice(2);
  const root = path.resolve(__dirname, '..');
  return {
    root,
    port: Number(process.env.PORT) || 3000,
    host: process.env.HOST || '0.0.0.0',
    mock: argv.includes('--mock') || process.env.MOCK === '1',
    dataDir: process.env.DATA_DIR || path.join(root, 'data'),
    // Multiplies every wait in the queue. 1 = real time. Tests use tiny values.
    timeScale: Number(process.env.TIME_SCALE) || 1,
    ...overrides,
  };
}

module.exports = { loadConfig };
