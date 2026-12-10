// Where Rooted keeps its data.
//
// With DATABASE_URL set (production), everything goes into Postgres, so it
// survives restarts and redeploys. Without it (trying it on your own computer),
// data goes into data/data.json so you can run the site with no database.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function postgresStore(url) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, Number); // BIGINT ids come back as numbers
  const local = /localhost|127\.0\.0\.1|\/tmp/.test(url);
  const pool = new Pool({
    connectionString: url,
    ssl: local ? false : { rejectUnauthorized: false },
    max: 5,
  });

  const toBooking = (r) => ({
    id: r.id, u: r.email, n: r.name, w: r.workshop, d: r.date,
    s: r.seats, amt: r.amount, ds: r.discount, st: r.status,
    at: r.created_at, doneAt: r.done_at,
  });

  return {
    kind: 'postgres',
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          email      TEXT PRIMARY KEY,
          name       TEXT NOT NULL,
          salt       TEXT NOT NULL,
          hash       TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS bookings (
          id         BIGINT PRIMARY KEY,
          email      TEXT NOT NULL REFERENCES users(email),
          name       TEXT NOT NULL,
          workshop   TEXT NOT NULL,
          date       TEXT NOT NULL,
          seats      INT  NOT NULL CHECK (seats BETWEEN 1 AND 10),
          amount     INT  NOT NULL,
          discount   INT  NOT NULL DEFAULT 0,
          status     TEXT NOT NULL DEFAULT 'booked',
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          done_at    TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS bookings_email ON bookings(email);
        CREATE TABLE IF NOT EXISTS settings (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );`);
    },
    async secret() {
      const fresh = crypto.randomBytes(32).toString('hex');
      await pool.query('INSERT INTO settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', ['secret', fresh]);
      const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', ['secret']);
      return rows[0].value;
    },
    async findUser(email) {
      const { rows } = await pool.query('SELECT email AS e, name AS n, salt, hash AS h FROM users WHERE email = $1', [email]);
      return rows[0] || null;
    },
    async addUser(u) {
      try {
        await pool.query('INSERT INTO users(email, name, salt, hash) VALUES ($1, $2, $3, $4)', [u.e, u.n, u.salt, u.h]);
        return true;
      } catch (err) {
        if (err.code === '23505') return false; // email already registered
        throw err;
      }
    },
    async listUsers() {
      const { rows } = await pool.query('SELECT name AS n, email AS e, created_at AS at FROM users ORDER BY created_at');
      return rows;
    },
    async bookings(email) {
      const { rows } = email
        ? await pool.query('SELECT * FROM bookings WHERE email = $1 ORDER BY id', [email])
        : await pool.query('SELECT * FROM bookings ORDER BY id');
      return rows.map(toBooking);
    },
    async visits(email) {
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM bookings WHERE email = $1 AND status = 'done'", [email]);
      return rows[0].n;
    },
    async addBooking(b) {
      await pool.query(
        'INSERT INTO bookings(id, email, name, workshop, date, seats, amount, discount, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [b.id, b.u, b.n, b.w, b.d, b.s, b.amt, b.ds, b.st]);
    },
    async markDone(id) {
      const { rowCount } = await pool.query("UPDATE bookings SET status = 'done', done_at = now() WHERE id = $1", [id]);
      return rowCount > 0;
    },
    async ping() { await pool.query('SELECT 1'); },
    async close() { await pool.end(); },
  };
}

function fileStore(dir) {
  const file = path.join(dir, 'data.json');
  let db = { users: [], bks: [], secret: crypto.randomBytes(32).toString('hex') };
  const save = () => { const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, file); };
  return {
    kind: 'file',
    async init() {
      fs.mkdirSync(dir, { recursive: true });
      try { db = Object.assign(db, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) { /* first run */ }
      save();
    },
    async secret() { return db.secret; },
    async findUser(email) { return db.users.find((x) => x.e === email) || null; },
    async addUser(u) {
      if (db.users.some((x) => x.e === u.e)) return false;
      db.users.push(Object.assign({ at: Date.now() }, u)); save(); return true;
    },
    async listUsers() { return db.users.map((x) => ({ n: x.n, e: x.e, at: x.at })); },
    async bookings(email) { return email ? db.bks.filter((x) => x.u === email) : db.bks; },
    async visits(email) { return db.bks.filter((b) => b.u === email && b.st === 'done').length; },
    async addBooking(b) { db.bks.push(Object.assign({ at: Date.now() }, b)); save(); },
    async markDone(id) {
      const k = db.bks.find((x) => x.id === id);
      if (!k) return false;
      k.st = 'done'; k.doneAt = Date.now(); save(); return true;
    },
    async ping() {},
    async close() {},
  };
}

module.exports = function makeStore() {
  const url = process.env.DATABASE_URL;
  return url ? postgresStore(url) : fileStore(process.env.DATA_DIR || path.join(__dirname, 'data'));
};
