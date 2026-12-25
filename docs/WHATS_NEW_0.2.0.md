# What's new in 0.2.0, and how it works

This note is for whoever reviews, releases or maintains this version. It explains what changed
since the 0.1.0 installer, how each new part works, how it was tested, and what to check before
releasing.

## Short version

| | 0.1.0 installer | 0.2.0 |
|---|---|---|
| Files per message | 1 | up to 30 |
| File types | JPG, PNG, WebP, GIF, MP4, PDF | any file |
| Size per file | 64 MB | 200 MB |
| iPhone photos (HEIC) | rejected | converted to JPG |
| Tables from Excel | not possible | paste as text, or as a photo |
| Tests | 35 | 47, run before every push and release |

Why customers could only send one file: the 0.1.0 installer was built from older code. The
multi-attachment code was added to the repo later but was never released as an installer.

## 1. Attachments

### What the user sees
- The 📎 button accepts any file, and many files at once.
- Each upload shows progress (`Uploading 2/10 · 45%`) and each attached file shows its size.
- Limit: 30 files per message, 200 MB per file.

### How a file is sent
The rule lives in `sendAsDocument()` in `src/queue.js`:

| File | Sent as |
|---|---|
| JPG, PNG, WebP, GIF up to 16 MB | photo |
| MP4, MOV, 3GP up to 16 MB | video |
| MP3, M4A, OGG, AAC up to 16 MB | audio |
| Anything over 16 MB | file (document), full quality |
| Every other type (PDF, Excel, ZIP, MKV, ...) | file (document) |

- The message text goes as the caption of the first file. The other files follow without text.
- If WhatsApp cannot process a clip as a video (for example an iPhone HEVC clip), the same file
  is sent once more as a document, so the customer still gets it.
- If sending stops halfway (disconnect, retry), files that already went out are not sent again.
  The queue remembers the position in `item.part`.

### iPhone photos and Live Photos
- HEIC photos do not open in WhatsApp, so they are converted to JPG when uploaded
  (`heicToJpeg()` in `src/app.js`, using the `heic-convert` package). If conversion fails, the
  file is kept and sent as a document.
- A Live Photo is two files: a HEIC photo and a MOV clip. Attach both. The photo goes as a
  photo, the clip as a video.
- Browsers often give no file type for iPhone files, so the type is taken from the file
  extension (`EXT_TYPES` in `src/app.js`).

### How big files reach WhatsApp
This is the most important technical change. It is in `stageFile()` in `src/wa/real.js`.

- Before: the whole file was read into memory, turned into base64 text, and pushed into the
  WhatsApp Web page in one message. That fails for big files and uses several times the file
  size in memory.
- Now: the app adds a hidden file input to the WhatsApp Web page and gives it the file path.
  Chrome reads the file from disk itself. whatsapp-web.js is then told to use that file
  (`window.WWebJS.mediaInfoToFile` is wrapped to return it).
- A file is staged once per session, so a campaign to 500 customers reads each file once, not
  500 times.
- If staging fails, files up to 48 MB fall back to the old base64 route. Bigger files fail with
  an error instead of exhausting memory.
- The browser timeout was raised to 45 minutes (`PROTOCOL_TIMEOUT`), because a 200 MB upload on
  a slow line can take longer than the default 3 minutes. A timeout followed by a retry would
  have sent the file twice.

Note: the upload to WhatsApp may still happen once per customer. A 100 MB file to hundreds of
customers can take hours. For very big videos a link is the better choice.

## 2. Tables from Excel

WhatsApp has no real tables. The app offers two ways:

1. **As text.** Copy cells in Excel and paste them into the message box. The app turns them
   into aligned text inside a ``` block, which WhatsApp shows in a fixed-width font. Number
   columns (rates, amounts) are aligned to the right. `{name}` and the other variables still
   work in the same message.
2. **As a photo.** After pasting, a button "Send as photo instead" appears. It draws the table
   as a PNG, attaches it, and removes the text table from the message. Use this for wide tables
   or Hindi / Gujarati text, because a wide text table breaks on small phones.

Where the code is:
- `parseTable`, `tableText`, `tableImage` in `public/js/app.js`.
- `src/template.js` and `renderMsg` in `public/js/app.js` now leave spaces inside ``` blocks
  alone. Before, double spaces were collapsed, which would have destroyed the columns.

Limits: 60 rows and 10 columns per pasted table.

## 3. Safety changes

- The server only answers when the `Host` header is `localhost` or a plain IP address
  (`src/auth.js`). This blocks a web page from reaching the app through a look-alike domain
  that points at the PC (DNS rebinding). Opening the app from a phone by IP still works.
- Because any file type can now be uploaded, only photos, videos, audio and PDFs are shown
  inside the app. Every other file is served as a download with `nosniff`, so an uploaded HTML
  file can never run inside the app.
- Files are still stored under a random id, never under the name the user gave.

## 4. Tests

Run everything with `npm test`. It takes a few seconds.

| File | What it covers |
|---|---|
| `test/unit.test.js` | phone numbers, message variables, table spacing, store, Excel import and reports |
| `test/queue.test.js` | campaign sending, speed, pause / resume / stop, opt-out, file limits, photo vs document rule, document fallback |
| `test/api.test.js` | every API route, phone access key, uploads of any type, HEIC to JPG, Hindi file names, 12 mixed files to every customer |
| `test/i18n.test.js` | all four languages have the same keys, every error has a message |
| `test/browser.test.js` | real Chrome: file hand-off byte for byte, 12 files attached in the editor, table paste as text and as photo, a full campaign |

The browser tests need Google Chrome or Edge. Without one they are skipped.

Tests now run automatically in three places:
- **Before every push.** `npm install` turns on the git hook in `.githooks/pre-push`. A failing
  test stops the push.
- **On GitHub.** `.github/workflows/test.yml` runs the tests on Windows and Linux for every push
  and pull request.
- **Before every build.** `npm run dist` and `npm run release` run the tests first.

## 5. Before releasing 0.2.0

These were not tested and need a person:

1. **Real WhatsApp.** All tests use demo mode or a stand-in page. Connect a real number and send
   to yourself: a few photos, one HEIC, one video over 16 MB, one file near 100 MB, and a
   pasted table (as text and as photo). The disk hand-off depends on the inside of WhatsApp
   Web, so this is the main risk.
2. **Is a file uploaded again for every customer?** Not known yet. WhatsApp Web remembers files
   by their hash and has a "check if upload exists" step, so it may reuse the first upload.
   To find out: send one file of about 50 MB to two of your own numbers, then open the log
   (`%APPDATA%\wa-broadcast\logs\main.log`, or the console with `npm start`) and compare the
   two `[media] ... sent in N s` lines.
   - Second line takes a few seconds: the upload is reused, nothing to do.
   - Second line takes as long as the first: every customer costs a full upload. Then big
     files to many customers are slow, and reusing the first upload should be built next.
3. **Windows.** The installer builds, but was built on a Mac and not run on Windows.
4. Then release as usual: `npm run release`. Installed apps update themselves.

## 6. Files changed

| File | Change |
|---|---|
| `src/queue.js` | file limits, photo vs document rule, document fallback |
| `src/app.js` | upload of any type, 200 MB limit, HEIC to JPG, type from extension, safe downloads |
| `src/wa/real.js` | `stageFile`: big files from disk, longer timeout |
| `src/auth.js` | Host header check |
| `src/template.js` | keep spacing inside ``` blocks |
| `public/js/app.js` | upload progress, file sizes, table paste, table photo |
| `public/i18n/*.json` | new texts in English, Hindi, Gujarati, Marathi |
| `test/*` | 12 new tests, new `browser.test.js` |
| `.githooks/pre-push`, `.github/workflows/test.yml` | tests on every push |
| `package.json` | version 0.2.0, `heic-convert`, tests before dist and release |

## 7. Known limits and ideas for later

- Uploaded files stay in the `data/media` folder forever. A cleanup of unused files is needed.
- The installer is not code-signed, so Windows SmartScreen shows a warning.
- `npm audit` reports issues inside libraries (for example `uuid`, `zod`). Fixing them needs
  breaking upgrades of `exceljs` and `whatsapp-web.js`.
- This app automates WhatsApp Web, which is unofficial. Numbers can be banned, mostly when
  messaging people who did not ask for it. Send only to opted-in customers at the safe speed.
- Ideas: payment reminders from a Vyapar or Tally outstanding report (extra Excel columns as
  variables such as `{amount}`), scheduled campaigns, showing replies in the report.
