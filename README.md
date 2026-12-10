# Rooted: mindful craft studio

The website for Rooted, a craft studio running pottery, tufting, crochet, kintsugi and other slow-making workshops. Visitors can browse workshops, find one that suits their mood, create an account and book a seat. The studio's staff and owner sign in to the same site to see bookings.

Everything people enter (accounts and bookings) is saved in a Postgres database, so nothing is lost when the server restarts or redeploys.

## What it does

- **Workshops:** 11 workshops with photos, prices and what to expect
- **Find your craft:** pick a mood ("I need to unwind", "I want to be creative") and get a matching workshop
- **Customer accounts:** sign up, sign in, book a workshop for a date and number of seats, see your bookings
- **Repeat-visit rewards:** each attended visit moves you up a level (Seedling → Sprout → Bloom → Master) and unlocks an automatic discount of 10%, 15% or 20%. The server works out the price, so a discount can't be faked from the browser.
- **Staff desk:** staff see every booking and mark people as attended after the session
- **Owner view:** everything staff see, plus the list of registered customers

## How it's built

| Part | What | Notes |
| --- | --- | --- |
| Page | One `index.html` | Plain HTML, CSS and JavaScript, no build step |
| Server | `server.js` on Node.js | Only one dependency: `pg`, the Postgres driver |
| Storage | `store.js` | Postgres when `DATABASE_URL` is set; a local `data/data.json` file otherwise, so you can try it without a database |
| Hosting | Render (free web service) | Set up from `render.yaml` |
| Database | Neon (free Postgres) | Free and doesn't expire, unlike Render's free database, which is deleted after 30 days |

### What's stored

| Table | Columns |
| --- | --- |
| `users` | email, name, salt, password hash, created_at |
| `bookings` | id, email, name, workshop, date, seats, amount, discount, status (booked / done), created_at, done_at |
| `settings` | the key used to sign login sessions |

The tables are created automatically the first time the server starts.

### Security

- Passwords are hashed with scrypt and a per-user salt; the plain password is never stored.
- Owner and staff logins come from environment variables, so no password is in the code or the repo.
- Login sessions are signed tokens that expire after 30 days.
- Sign-in and sign-up are limited to 15 attempts per 10 minutes per address.
- Customers only ever receive their own bookings; only the owner sees the customer list.

## Run it on your computer

Needs Node.js 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. Without `DATABASE_URL`, data goes into `data/data.json`.

To try the staff and owner logins, set the variables first (PowerShell):

```powershell
$env:OWNER_EMAIL="owner@example.com"; $env:OWNER_PASSWORD="choose-a-strong-one"
$env:STAFF_EMAIL="desk@example.com";  $env:STAFF_PASSWORD="another-strong-one"
npm start
```

To use a real database locally, also set `$env:DATABASE_URL="your Neon connection string"`.

## Tests

```bash
npm test
```

The test starts the real server and goes through a full customer journey over HTTP: sign up, reject a duplicate email and a wrong password, book, reject bad bookings, staff marks attendance, the next booking gets the 10% discount, a forged session is refused, and after a restart the data and sessions are still there. It runs against the file store always, and against Postgres when `TEST_DATABASE_URL` is set. GitHub Actions runs both on every push.

## Deploy (free)

1. **Database:** create a free project at [neon.tech](https://neon.tech) and copy its connection string.
2. **Render:** New → Blueprint → pick this repo. Render reads `render.yaml` and asks for:
   - `DATABASE_URL`: the Neon connection string
   - `OWNER_EMAIL`, `OWNER_PASSWORD`, `STAFF_EMAIL`, `STAFF_PASSWORD`
3. Click Apply. When the deploy finishes, open the site, create a customer account, make a booking, then sign in as Owner to see it.

On Render's free plan the site goes to sleep after 15 minutes without visitors, and the first visit after that takes up to a minute to wake it. The data is safe in Neon either way.

## Seeing the data

Sign in as Owner on the site, or open your Neon project → Tables to see `users` and `bookings` directly (and export them as CSV).
