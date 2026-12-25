// The PC itself never needs a key. Phones on the Wi-Fi need the access key from the QR in Settings.
const crypto = require('crypto');
const net = require('net');

const COOKIE = 'wab_k';

function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function authMiddleware(getToken) {
  return (req, res, next) => {
    // Only answer to localhost or a plain IP address. This stops a web page from reaching the
    // app through a look-alike domain that points at this PC (DNS rebinding).
    const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    if (host !== 'localhost' && !net.isIP(host)) return res.status(403).json({ error: 'BAD_HOST' });
    req.isLocal = isLocal(req);
    if (req.isLocal) return next();
    const token = getToken();
    if (req.query.k && safeEqual(req.query.k, token)) {
      res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
      return res.redirect(302, req.path);
    }
    if (safeEqual(readCookie(req, COOKIE), token) || safeEqual(req.headers['x-access-key'], token)) return next();
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'NEED_ACCESS_KEY' });
    res.status(401).type('html').send(`<!doctype html><meta name=viewport content="width=device-width,initial-scale=1">
<body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#073426;color:#fff;text-align:center;padding:24px">
<div><div style="font-size:64px">🔒</div><h2>Scan the phone code first</h2>
<p>On your PC open <b>Settings → Use on phone</b> and scan the code with this phone.</p>
<p lang="hi">PC पर <b>सेटिंग्स → फ़ोन पर चलाएँ</b> खोलें और कोड स्कैन करें।</p></div></body>`);
  };
}

function localOnly(req, res, next) {
  if (req.isLocal) return next();
  res.status(403).json({ error: 'PC_ONLY' });
}

module.exports = { authMiddleware, localOnly, isLocal };
