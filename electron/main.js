// Desktop shell: runs the same Express app as `npm start` inside Electron, shows it in its own
// window and keeps itself up to date from GitHub Releases (electron-updater).
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, dialog, shell, Notification, Menu } = require('electron');

const APP_NAME = 'WA Broadcast';
const PREFERRED_PORT = 3000;
const UPDATE_CHECK_EVERY_MS = 4 * 60 * 60 * 1000; // every 4 hours while running

app.setAppUserModelId('in.atlash.wabroadcast'); // needed for Windows notifications
if (!app.requestSingleInstanceLock()) app.quit();

// Customer data lives in %APPDATA%\WA Broadcast\data, so it survives updates and reinstalls.
process.env.DATA_DIR = process.env.DATA_DIR || path.join(app.getPath('userData'), 'data');

// ---------- small log file: %APPDATA%\WA Broadcast\logs\main.log ----------
const logDir = path.join(app.getPath('userData'), 'logs');
fs.mkdirSync(logDir, { recursive: true });
const logFile = path.join(logDir, 'main.log');
function log(level, ...args) {
  const line = `[${new Date().toISOString()}] ${level} ${args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
  try { fs.appendFileSync(logFile, line); } catch (_) {}
}
const logger = { info: (...a) => log('INFO', ...a), warn: (...a) => log('WARN', ...a), error: (...a) => log('ERROR', ...a), debug: () => {} };

// The server's own console output (send timings, errors) goes to the same log file.
for (const [k, level] of [['log', 'INFO'], ['warn', 'WARN'], ['error', 'ERROR']]) {
  const orig = console[k].bind(console);
  console[k] = (...a) => { log(level, ...a); orig(...a); };
}

let win = null;
let core = null;   // { config, store, wa, runner, app } from src/index.js boot()
let server = null;
let url = null;
let quitting = false;

const campaignRunning = () => !!(core && core.runner.activeId);

// ---------- local server ----------
function listen(expressApp, port, host) {
  return new Promise((resolve, reject) => {
    const s = expressApp.listen(port, host);
    s.once('listening', () => resolve(s));
    s.once('error', reject);
  });
}

async function startServer() {
  const mock = process.argv.includes('--mock');
  const { boot } = require('../src/index');
  core = boot({ mock });
  const { config } = core;
  try {
    server = await listen(core.app, PREFERRED_PORT, config.host);
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    logger.warn(`port ${PREFERRED_PORT} busy, using a free port`);
    server = await listen(core.app, 0, config.host);
  }
  const port = server.address().port;
  config.port = port; // the "use on your phone" link reads this
  url = `http://localhost:${port}`;
  logger.info(`server on ${url}${mock ? ' (demo mode)' : ''}`);
  core.wa.start();
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    title: APP_NAME,
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(url);

  // Links that open a new tab (help pages, wa.me links…) go to the normal browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//.test(target) && !target.startsWith(url)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, target) => {
    if (!target.startsWith(url)) { e.preventDefault(); shell.openExternal(target); }
  });

  win.on('close', (e) => {
    if (quitting || !campaignRunning()) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Keep sending', 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
      title: APP_NAME,
      message: 'A campaign is still sending.',
      detail: 'If you close the app, the campaign pauses. When you open the app again you can press Resume and it continues where it stopped.',
    });
    if (choice === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
}

// ---------- auto-update ----------
function setupAutoUpdate() {
  if (!app.isPackaged) { logger.info('dev run: auto-update off'); return; }
  const { autoUpdater } = require('electron-updater');
  autoUpdater.logger = logger;
  autoUpdater.autoDownload = true;          // download quietly in the background
  autoUpdater.autoInstallOnAppQuit = true;  // "Later" still installs the next time the app closes

  let asked = false;
  autoUpdater.on('error', (e) => logger.warn('update check failed (offline?)', e && e.message));
  autoUpdater.on('update-available', (info) => logger.info('update available', info.version));
  autoUpdater.on('update-downloaded', async (info) => {
    if (asked) return;
    asked = true;
    if (Notification.isSupported()) {
      new Notification({ title: APP_NAME, body: `Update ${info.version} is ready. Restart the app to use it.` }).show();
    }
    const { response } = await dialog.showMessageBox(win, {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: APP_NAME,
      message: `A new version (${info.version}) is ready.`,
      detail: campaignRunning()
        ? 'A campaign is sending right now. If you restart, it pauses, and you can press Resume after the update. Choose Later to update when you close the app.'
        : 'Restart now to update. It takes a few seconds. Choose Later to update the next time you close the app.',
    });
    if (response === 0) { quitting = true; await shutdown(); autoUpdater.quitAndInstall(true, true); }
  });

  const check = () => autoUpdater.checkForUpdates().catch((e) => logger.warn('update check error', e && e.message));
  setTimeout(check, 10 * 1000);
  setInterval(check, UPDATE_CHECK_EVERY_MS);
}

// ---------- lifecycle ----------
async function shutdown() {
  if (!core) return;
  const c = core;
  core = null;
  try { await c.store.flush(); } catch (e) { logger.error(e); }
  try { await c.wa.stop(); } catch (e) { logger.error(e); }
  if (server) server.close();
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  try {
    await startServer();
  } catch (e) {
    logger.error('start failed', e);
    dialog.showErrorBox(APP_NAME, `The app could not start.\n\n${e.message}\n\nLog file: ${logFile}`);
    app.exit(1);
    return;
  }
  createWindow();
  setupAutoUpdate();
});

app.on('window-all-closed', () => app.quit());

app.on('before-quit', (e) => {
  if (!core) return; // already shut down
  e.preventDefault();
  quitting = true;
  shutdown().finally(() => app.quit());
});

process.on('uncaughtException', (e) => logger.error('uncaught', e));
process.on('unhandledRejection', (e) => logger.error('unhandled', e));
