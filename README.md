# WA Broadcast (v0.1)

A local WhatsApp broadcast app: scan a QR code, upload your customers from Excel, write one message,
and it sends to everyone at a safe, human-like speed. Runs on your PC. Works in English, Hindi,
Gujarati and Marathi. Can be opened from a phone on the same Wi-Fi.

**New in 0.2.0:** any file up to 200 MB, 30 files per message, iPhone photos, tables from Excel.
See [docs/WHATS_NEW_0.2.0.md](docs/WHATS_NEW_0.2.0.md) for what changed and how it works.

## Run it

**Windows:** install [Node.js LTS](https://nodejs.org) (18 or newer), then double-click `start.bat`.
The first start installs everything (a few minutes) and opens `http://localhost:3000`.

**Any OS:**
```bash
npm install
npm start          # real WhatsApp
npm run mock       # demo mode: fake QR that connects by itself, nothing is really sent
npm test           # every test: unit, API, translations, and the UI in a real browser
```
`start-demo.bat` opens demo mode on Windows, which is handy for showing the app to buyers.

Options (environment variables): `PORT` (default 3000), `DATA_DIR` (default `./data`),
`CHROME_PATH` (Google Chrome path, needed for videos).

## Desktop app and installer (what customers get)

```bash
npm run app        # run the desktop app (Electron window) from source
npm run app:mock   # same, demo mode
npm run dist       # build dist/WA-Broadcast-Setup-<version>.exe (no upload)
npm run release    # build + upload to GitHub Releases → every customer's app auto-updates
```

- Customer data is stored in `%APPDATA%\wa-broadcast\data` (survives updates). Logs: `%APPDATA%\wa-broadcast\logs\main.log`.
- Sending uses Google Chrome if installed, otherwise Microsoft Edge (on every Windows 10/11 PC).
- **Auto-update:** the app checks GitHub Releases 10 s after start and every 4 hours, downloads in the
  background, then asks "Restart now / Later" (Later = installs when the app closes).
- **To ship a fix (e.g. after WhatsApp breaks):** `npm update whatsapp-web.js` → `npm test` → raise
  `version` in package.json → set `GH_TOKEN` → `npm run release`.
- The `build.publish` owner/repo in package.json must point to a **public** GitHub repo used only for
  releases (your source code can stay private elsewhere).

## Project layout

```text
src/
  index.js        boot: store + WhatsApp + queue + web server
  app.js          REST API, live updates (SSE), uploads
  queue.js        campaign runner (speed, random gaps, skip/opt-out, retry, pause/resume)
  wa/real.js      WhatsApp Web via whatsapp-web.js
  wa/mock.js      fake WhatsApp for demo and tests
  excel.js        sample Excel, import (xlsx/csv, Hindi headers), report export
  phone.js        number cleaning (+91, 0-prefix, spaces, Excel scientific format)
  template.js     {name} {company} variables and {Hi|Hello} variations
  store.js        JSON files in data/, atomic writes
  auth.js         phone access key (PC needs none)
public/           the app UI (no build step) + i18n/*.json
test/             node:test suites
docs/SYSTEM_DESIGN.md
```

## Test on a real phone before selling (manual checklist)

Use a **spare number**.
1. `npm start` → pick language → QR appears → scan with WhatsApp → Linked devices → "Connected!".
2. Close the app and start it again → it should connect **without** a new QR.
3. Import 3–5 of your own numbers + one landline (should be skipped "Not on WhatsApp").
4. Send a text campaign at **Fast** → check messages arrive with the right first name.
5. Send with an **image**, then a **small MP4 video** (if the video fails, set the Chrome path in Settings).
6. Reply **STOP** from one phone → it appears in Settings → "People who asked to stop"; the next campaign skips it.
7. Start a campaign, turn the phone's internet off → campaign pauses with a reason → turn it on → Resume.
8. Settings → Use on your phone → scan with your phone camera (same Wi-Fi) → watch progress live.
9. Close the app mid-campaign, restart → campaign shows Paused → Resume continues where it stopped.

## Known limits
- Uses WhatsApp Web automation, which is against WhatsApp's Terms of Service. Safe speed, typing,
  random gaps and STOP handling lower the risk of a ban but cannot remove it.
- One WhatsApp number and one running campaign at a time.
- whatsapp-web.js can break when WhatsApp updates; run `npm update whatsapp-web.js`.

Next phases (see the design doc): Windows installer + auto-update, licensing + Razorpay,
scheduling and auto-reply, official Cloud API mode, more languages.

## Tests run before every push and every release

- `npm install` turns on a git hook (`.githooks/pre-push`): every `git push` first runs `npm test`, and a failing test stops the push.
- GitHub Actions (`.github/workflows/test.yml`) runs the same tests on Windows and Linux for every push and pull request.
- `npm run dist` and `npm run release` run the tests first, so a broken build can never reach customers.
- The browser tests (`test/browser.test.js`) need Google Chrome or Edge; without one they are skipped.
