# WA Broadcast — System Design

Version 0.1 · Local-first WhatsApp broadcast app, sold as a desktop product.

## 1. Goals and non-goals

**Goals**
- A shop owner can go from install to first campaign in under 5 minutes, in their own language.
- Everything runs on the customer's PC. Contacts, messages and reports never leave it.
- Sending is throttled and human-like by default (safe speed, typing indicator, random gaps, opt-out handling).
- The dashboard can be opened from a phone on the same Wi-Fi.
- Every module is testable without a real WhatsApp account (mock mode).

**Non-goals for v0.1**
- Cloud hosting / multi-tenant SaaS.
- Official WhatsApp Cloud API mode (planned as the "Business" plan, see §9).
- Licensing, payments, auto-update (Phase 4–5; the code leaves hooks for them).

## 2. Architecture

```mermaid
flowchart LR
  subgraph PC[Customer PC]
    UI[Browser / Electron window<br/>public/*] -- REST + SSE --> API
    Phone[Phone browser<br/>same Wi-Fi] -- REST + SSE<br/>token required --> API
    subgraph Node[Node process]
      API[Express API<br/>src/routes/*] --> Store[(JSON store<br/>data/*.json)]
      API --> Queue[Campaign runner<br/>src/queue.js]
      Queue --> WA[WA adapter<br/>src/wa/*]
      Queue --> Store
      WA -- events --> Bus[Event bus<br/>src/events.js]
      Queue -- events --> Bus
      Bus -- SSE --> API
    end
    WA --> Chrome[Headless Chrome<br/>WhatsApp Web session]
  end
  Chrome <--> WAServers[(WhatsApp servers)]
  User[(Customer's phone<br/>WhatsApp app)] -. scans QR .-> Chrome
```

**Key decision: the sending queue runs in the Node process, not in the browser tab.**
The reference tool asks users to "keep the tab open". Running the queue server-side means the
campaign keeps going if the tab is closed, the phone can watch progress, and a crash/restart can
resume where it stopped (campaigns are persisted after every message).

## 3. Modules

| Module | Responsibility | Tested by |
|---|---|---|
| `src/config.js` | Paths, port, mock flag, data dir | — |
| `src/store.js` | JSON-file collections with atomic writes (write temp → rename) | unit |
| `src/phone.js` | Normalise numbers (spaces, +, leading 0, default country code), validate | unit |
| `src/template.js` | `{name}`, `{company}`, `{phone}` variables and `{Hi\|Hello}` spin text | unit |
| `src/wa/index.js` | Picks real or mock adapter; common interface | integration |
| `src/wa/real.js` | whatsapp-web.js wrapper: QR, ready, disconnect, send text/media, typing, incoming messages | manual on PC |
| `src/wa/mock.js` | Same interface, fake QR → "connected" after a few seconds, configurable failures | unit + e2e |
| `src/queue.js` | Campaign runner: speed presets, random delays, skip opted-out / not-on-WhatsApp, retry once, pause/resume/stop, auto-pause on disconnect, resume after restart | unit (fast clock) |
| `src/excel.js` | Sample workbook, import xlsx/csv (header detection), export report | unit |
| `src/events.js` | In-process event bus → Server-Sent Events | integration |
| `src/auth.js` | Local requests allowed; LAN requests need the access token (from the phone QR) | integration |
| `src/routes/*` | REST endpoints | integration (supertest) |
| `public/*` | Vanilla JS single-page app, hash router, i18n | e2e (Playwright) |

## 4. WA adapter interface

```js
wa.start()                 // begin session; emits 'state'
wa.stop() / wa.logout()
wa.state                   // { status: starting|qr|authenticating|ready|disconnected|error, qr, me, error }
wa.isRegistered(phone)     // → chatId | null
wa.sendText(chatId, text, { typing })
wa.sendMedia(chatId, filePath, mimetype, caption, { typing, asDocument, filename, size })
wa.on('state' | 'incoming', fn)   // incoming: { from, body }
```

## 5. Data model (data/*.json)

```text
settings   { language, countryCode, speed, customPerHour, typing, chromePath, accessToken, onboarded }
contacts   [{ id, name, phone, company, group, createdAt }]
templates  [{ id, name, body, mediaIds[], createdAt }]
media      [{ id, filename, mimetype, size, path }]          files in data/media/
campaigns  [{ id, name, status, group, speed:{perHour,typing},
              message:{ body, mediaIds },   (up to 30 files of any type, 200 MB each)
              items:[{ contactId, name, phone, company, status, error, at }],
              counts:{ total, sent, skipped, failed, pending },
              createdAt, startedAt, finishedAt, pauseReason }]
optouts    [{ phone, at, source }]
```
`status` of a campaign: `draft → running ⇄ paused → completed | stopped`.
Item status: `pending | sent | skipped | failed` (skipped reasons: `opted_out`, `not_on_whatsapp`, `invalid_number`).

JSON files are fine up to tens of thousands of contacts. If customers outgrow that, swap
`store.js` for SQLite behind the same interface.

## 6. Key flows

**Connect:** app start → `wa.start()` → `state=qr` (QR data URL pushed by SSE) → user scans →
`authenticated` → `ready`. Session is saved in `data/session/` so later starts skip the QR.
"Refresh QR" = stop + start. "Log out" = logout + clear session.

**Import contacts:** upload xlsx/csv → find header row (Name/Phone/Company, also Hindi headers) →
normalise phones → drop invalid → dedupe by phone → save into a group → return
`{ added, updated, invalid }`.

**Campaign:** create (group + message + speed) → start → for each pending item:
1. opted out? → skipped
2. `isRegistered` null → skipped `not_on_whatsapp`
3. render template → typing → send (retry once) → sent / failed
4. persist + emit progress
5. wait `3600/perHour` seconds ± 35 % random

WhatsApp disconnects → campaign auto-pauses with reason. App restarts → running campaigns become
paused; user taps Resume.

**Opt-out:** incoming message body `STOP`, `UNSUBSCRIBE`, `रोकें`, `बंद` → phone added to optouts;
future campaigns skip it.

**Phone access:** Settings shows a QR with `http://<LAN-IP>:3000/?k=<token>`. The token is stored in a
cookie on the phone. Requests from 127.0.0.1 never need it.

## 7. Security and privacy
- Server binds `0.0.0.0` so phones can reach it; every non-local request needs the 32-byte token.
- Token can be regenerated in Settings (kicks out all phones).
- Uploads limited (media 200 MB per file, sheets 10 MB); filenames are never trusted (stored by id).
  Any file type can be attached; only photos, videos, audio and PDFs are shown inside the app, everything else is served as a download with `nosniff`.
- The server only answers to `localhost` or a plain IP in the `Host` header (blocks DNS rebinding).

## Attachments
- Any file, up to 30 per message, 200 MB each. iPhone HEIC photos are converted to JPG on upload (`heic-convert`).
  A Live Photo is a HEIC + MOV pair: attach both, the photo goes as a photo and the clip as a video.
- JPG / PNG / WebP / GIF, MP4 / MOV / 3GP and common audio up to 16 MB go as a normal photo / video / audio bubble.
  Everything else, and anything over 16 MB, goes as a file (document) in full quality.
  If WhatsApp cannot process a clip as a video (e.g. HEVC), it is retried once as a file.
- Big files never travel as base64: `stageFile` in `src/wa/real.js` lets the WhatsApp page's Chrome read the file
  from disk through a hidden file input, once per session, and whatsapp-web.js is pointed at that `File`.
- No telemetry. Data folder is the only state; backup = copy the folder.

## 8. Testing strategy

| Level | Tool | What |
|---|---|---|
| Unit | `node --test` | phone, template, store, excel, queue (with time scale 0.001) |
| Integration | supertest + mock WA | every route, auth rules, full campaign through the API |
| i18n | unit | every language file has exactly the keys of `en.json` |
| End-to-end | Playwright, `--mock` | onboarding → import → message → send → report, desktop and phone sizes |
| Manual | real phone | QR scan, image + video send, disconnect mid-campaign, STOP reply |

## 9. Roadmap after v0.1
1. Electron shell + Windows installer + auto-update (whatsapp-web.js breaks when WhatsApp updates).
2. Licensing (FastAPI key server, offline grace) + Razorpay.
3. Scheduling, keyword auto-reply, multiple numbers (Pro).
4. Official Cloud API adapter (`src/wa/cloud.js`) behind the same interface — Business plan.
5. More languages (Tamil, Telugu, Bengali, Kannada, Malayalam, Punjabi, Urdu, Arabic) with native-speaker review.

## 10. Risks
- **Account bans / ToS:** bulk messaging through WhatsApp Web violates WhatsApp's terms. Safe defaults
  and opt-out reduce, not remove, the risk. Marketing must not promise "anti-ban" or "unlimited".
- **Library breakage:** pin whatsapp-web.js, ship fixes via auto-update.
- **Video sending** needs real Google Chrome (`chromePath` setting); bundled Chromium lacks codecs.
