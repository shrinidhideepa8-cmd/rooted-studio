// Rooted studio server: serves the site and saves accounts and bookings.
// Storage lives in store.js (Postgres in production, a JSON file locally).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const makeStore = require('./store');

const PORT = process.env.PORT || 3000;
const PRICE = { Pottery: 1200, Tufting: 1800, Crochet: 900, 'Bangle making': 1000, 'Maker Circle': 500,
  'Candle pouring': 800, 'Macramé': 1100, 'Block printing': 700, 'Soap making': 900, Kinusaiga: 1500, Kintsugi: 1600 };

const E = process.env;
const TEAM = {
  owner: { e: (E.OWNER_EMAIL || '').trim().toLowerCase(), p: E.OWNER_PASSWORD || '', n: 'Owner' },
  staff: { e: (E.STAFF_EMAIL || '').trim().toLowerCase(), p: E.STAFF_PASSWORD || '', n: 'Staff' },
};

const store = makeStore();
let SECRET = '';

const sha = (x) => crypto.createHash('sha256').update(String(x)).digest();
const hash = (p, salt) => crypto.scryptSync(p, salt, 64).toString('hex');
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const mac = (x) => crypto.createHmac('sha256', SECRET).update(x).digest('base64url');
const sign = (o) => { const x = b64(Object.assign({ x: Date.now() + 30 * 864e5 }, o)); return x + '.' + mac(x); };
function verify(h) {
  try {
    const t = (h || '').replace(/^Bearer /, '');
    const [x, m] = t.split('.');
    if (!x || !m || m.length !== mac(x).length || !crypto.timingSafeEqual(Buffer.from(m), Buffer.from(mac(x)))) return null;
    const o = JSON.parse(Buffer.from(x, 'base64url'));
    return o.x > Date.now() ? o : null;
  } catch (e) { return null; }
}

// Simple per-IP limit on sign-in and sign-up attempts: 15 per 10 minutes.
const hits = new Map();
function limited(ip) {
  const n = Date.now();
  const a = (hits.get(ip) || []).filter((t) => n - t < 6e5);
  a.push(n); hits.set(ip, a);
  return a.length > 15;
}
setInterval(() => { const n = Date.now(); for (const [k, a] of hits) if (!a.some((t) => n - t < 6e5)) hits.delete(k); }, 6e5).unref();

const rate = (v) => (v >= 6 ? 20 : v >= 3 ? 15 : v >= 1 ? 10 : 0);
const page = zlib.gzipSync(fs.readFileSync(path.join(__dirname, 'index.html')));

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function body(req) {
  return new Promise((ok, no) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 20000) { no(new Error('Too large')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch (e) { no(new Error('Bad request')); } });
  });
}

async function api(u, b, req, res) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',').pop().trim();

  if (u === '/api/signup' || u === '/api/login') {
    if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Please wait a few minutes.' });
    const e = String(b.e || '').trim().toLowerCase();
    const p = String(b.p || '');

    if (u === '/api/login' && (b.role === 'owner' || b.role === 'staff')) {
      const t = TEAM[b.role];
      if (!t.e || !t.p || e !== t.e || !crypto.timingSafeEqual(sha(p), sha(t.p))) return send(res, 401, { error: 'Wrong email or password.' });
      return send(res, 200, { role: b.role, e, n: t.n, t: sign({ role: b.role, e, n: t.n }) });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 120) return send(res, 400, { error: 'Please enter a valid email.' });

    if (u === '/api/signup') {
      const n = String(b.n || '').trim().slice(0, 60);
      if (!n) return send(res, 400, { error: 'Please enter your name.' });
      if (p.length < 6 || p.length > 100) return send(res, 400, { error: 'Password must be at least 6 characters.' });
      const salt = crypto.randomBytes(16).toString('hex');
      const added = await store.addUser({ n, e, salt, h: hash(p, salt) });
      if (!added) return send(res, 409, { error: 'That email is already registered.' });
      return send(res, 200, { role: 'customer', e, n, t: sign({ role: 'customer', e, n }) });
    }

    const x = await store.findUser(e);
    if (!x || !crypto.timingSafeEqual(Buffer.from(hash(p, x.salt), 'hex'), Buffer.from(x.h, 'hex'))) {
      return send(res, 401, { error: 'No match. New here? Create an account.' });
    }
    return send(res, 200, { role: 'customer', e, n: x.n, t: sign({ role: 'customer', e, n: x.n }) });
  }

  const s = verify(req.headers.authorization);
  if (!s) return send(res, 401, { error: 'auth' });

  if (u === '/api/data') {
    const customer = s.role === 'customer';
    return send(res, 200, {
      bks: await store.bookings(customer ? s.e : null),
      users: s.role === 'owner' ? await store.listUsers() : [],
    });
  }

  if (u === '/api/book') {
    if (s.role !== 'customer') return send(res, 403, { error: 'Only customers can book.' });
    const w = String(b.w);
    const sn = Math.floor(+b.s);
    const d = String(b.d || '');
    if (!Object.prototype.hasOwnProperty.call(PRICE, w)) return send(res, 400, { error: 'Unknown workshop.' });
    if (!(sn >= 1 && sn <= 10)) return send(res, 400, { error: 'Seats must be 1 to 10.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d)) || Date.parse(d) < Date.now() - 864e5) {
      return send(res, 400, { error: 'Please choose a valid future date.' });
    }
    if (!(await store.findUser(s.e))) return send(res, 401, { error: 'auth' });
    const gross = PRICE[w] * sn;
    const ds = Math.round((gross * rate(await store.visits(s.e))) / 100);
    await store.addBooking({ id: Date.now() * 1000 + crypto.randomInt(1000), u: s.e, n: s.n, w, d, s: sn, amt: gross - ds, ds, st: 'booked' });
    return send(res, 200, { ok: true });
  }

  if (u === '/api/done') {
    if (s.role === 'customer') return send(res, 403, { error: 'Not allowed.' });
    const id = Number(b.id);
    if (!Number.isSafeInteger(id) || !(await store.markDone(id))) return send(res, 404, { error: 'Booking not found.' });
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  const u = req.url.split('?')[0];

  if (req.method === 'GET' && (u === '/' || u === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-cache' });
    return res.end(page);
  }
  if (req.method === 'GET' && u === '/healthz') {
    try { await store.ping(); return send(res, 200, { ok: true, storage: store.kind }); }
    catch (e) { return send(res, 503, { ok: false }); }
  }
  if (req.method !== 'POST' || !u.startsWith('/api/')) return send(res, 404, { error: 'Not found' });

  try {
    await api(u, await body(req), req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.message === 'Too large' || e.message === 'Bad request' ? 400 : 500, { error: e.message === 'Too large' || e.message === 'Bad request' ? e.message : 'Something went wrong. Please try again.' });
  }
});

(async () => {
  await store.init();
  SECRET = E.SESSION_SECRET || (await store.secret());
  if (!TEAM.owner.e || !TEAM.owner.p) console.warn('OWNER_EMAIL / OWNER_PASSWORD not set: owner sign-in is disabled.');
  if (!TEAM.staff.e || !TEAM.staff.p) console.warn('STAFF_EMAIL / STAFF_PASSWORD not set: staff sign-in is disabled.');
  server.listen(PORT, () => console.log(`Rooted running on port ${PORT} (storage: ${store.kind})`));
})().catch((e) => { console.error('Could not start:', e.message); process.exit(1); });

module.exports = server;
