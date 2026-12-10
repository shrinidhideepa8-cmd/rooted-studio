// End-to-end: start the real server and drive it over HTTP, the way the page does.
// Runs against Postgres when TEST_DATABASE_URL is set, and always against the JSON file store.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const future = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);

function start(env) {
  const port = 4000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      PORT: String(port), OWNER_EMAIL: 'owner@rooted.test', OWNER_PASSWORD: 'owner-pass-123',
      STAFF_EMAIL: 'desk@rooted.test', STAFF_PASSWORD: 'staff-pass-123',
    }, env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((ok, no) => {
    let log = '';
    child.stdout.on('data', (d) => { log += d; if (log.includes('running')) ok({ child, base: `http://localhost:${port}` }); });
    child.stderr.on('data', (d) => { log += d; });
    child.on('exit', (c) => no(new Error('server exited ' + c + '\n' + log)));
  });
}
const stop = (s) => new Promise((ok) => { s.child.removeAllListeners('exit'); s.child.on('exit', ok); s.child.kill(); });

async function call(base, p, body, token) {
  const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token ? 'Bearer ' + token : '' }, body: JSON.stringify(body || {}) });
  return { status: r.status, json: await r.json() };
}

async function journey(env, label) {
  let s = await start(env);
  const { base } = s;
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Rooted/);
  const health = await (await fetch(base + '/healthz')).json();
  assert.equal(health.ok, true);

  // sign up, duplicate, wrong password, log in
  const email = `priya.${Date.now()}@example.com`;
  const up = await call(base, '/api/signup', { e: email, p: 'secret123', n: 'Priya' });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal((await call(base, '/api/signup', { e: email.toUpperCase(), p: 'secret123', n: 'Priya' })).status, 409);
  assert.equal((await call(base, '/api/login', { e: email, p: 'nope-nope' })).status, 401);
  const login = await call(base, '/api/login', { e: email, p: 'secret123' });
  assert.equal(login.status, 200);
  const t = login.json.t;

  // first booking: full price
  assert.equal((await call(base, '/api/book', { w: 'Pottery', s: 2, d: future }, t)).status, 200);
  assert.equal((await call(base, '/api/book', { w: 'Unknown', s: 1, d: future }, t)).status, 400);
  assert.equal((await call(base, '/api/book', { w: 'Pottery', s: 11, d: future }, t)).status, 400);
  assert.equal((await call(base, '/api/book', { w: 'Pottery', s: 1, d: '2001-01-01' }, t)).status, 400);
  let mine = (await call(base, '/api/data', {}, t)).json.bks;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].amt, 2400);
  assert.equal(mine[0].st, 'booked');

  // staff marks attended; customer can't
  assert.equal((await call(base, '/api/done', { id: mine[0].id }, t)).status, 403);
  const staff = await call(base, '/api/login', { role: 'staff', e: 'desk@rooted.test', p: 'staff-pass-123' });
  assert.equal(staff.status, 200);
  assert.equal((await call(base, '/api/login', { role: 'staff', e: 'desk@rooted.test', p: 'wrong' })).status, 401);
  assert.equal((await call(base, '/api/done', { id: mine[0].id }, staff.json.t)).status, 200);
  assert.equal((await call(base, '/api/done', { id: 123 }, staff.json.t)).status, 404);

  // second booking gets the 10% repeat discount
  assert.equal((await call(base, '/api/book', { w: 'Crochet', s: 1, d: future }, t)).status, 200);
  mine = (await call(base, '/api/data', {}, t)).json.bks;
  const second = mine.find((b) => b.w === 'Crochet');
  assert.equal(second.ds, 90);
  assert.equal(second.amt, 810);

  // forged token rejected
  assert.equal((await call(base, '/api/data', {}, t.slice(0, -2) + 'xx')).status, 401);

  // restart: data and sessions survive
  await stop(s);
  s = await start(env);
  const again = await call(s.base, '/api/data', {}, t);
  assert.equal(again.status, 200, 'session should survive a restart');
  assert.equal(again.json.bks.length, 2);

  // owner sees customers and all bookings; staff sees bookings but no customer list
  const owner = await call(s.base, '/api/login', { role: 'owner', e: 'owner@rooted.test', p: 'owner-pass-123' });
  const od = (await call(s.base, '/api/data', {}, owner.json.t)).json;
  assert.ok(od.users.some((u) => u.e === email));
  assert.ok(od.bks.length >= 2);
  const sd = (await call(s.base, '/api/data', {}, staff.json.t)).json;
  assert.equal(sd.users.length, 0);
  await stop(s);
  return label;
}

test('file storage: full customer journey and restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rooted-'));
  await journey({ DATABASE_URL: '', DATA_DIR: dir }, 'file');
});

test('postgres storage: full customer journey and restart', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' }, async () => {
  await journey({ DATABASE_URL: process.env.TEST_DATABASE_URL }, 'postgres');
});
