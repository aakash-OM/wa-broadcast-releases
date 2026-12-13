const { MockWA } = require('./mock');
const { RealWA } = require('./real');

function createWA({ mock, dataDir, getSettings, mockOptions }) {
  return mock ? new MockWA(mockOptions) : new RealWA({ dataDir, getSettings });
}

module.exports = { createWA };
