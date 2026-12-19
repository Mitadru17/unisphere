# JIS Campus — Student Community for JIS University, Agarpara

An independent student community platform for **JIS University, 81 Nilgunj Road, Agarpara, Kolkata 700109**, built with React 19, TypeScript, Vite, Tailwind CSS v4, Express 5, and SQLite (`better-sqlite3`).

## Deploy to Vercel

The local SQLite database is supported directly. On Vercel the app connects to a hosted SQLite-compatible database (Turso/libSQL), so every function instance shares the same users, sessions, posts, notifications, chats, clubs and uploads.

1. Create an empty [Turso database](https://app.turso.tech/) and add its database URL and auth token to the local `.env` as `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`.
2. Run `npm run db:import` once. It copies the existing SQLite schema and records, including account password hashes and referenced uploads, directly to the empty hosted database. Existing users sign in with their normal passwords. Sessions and outstanding verification/reset codes start fresh.
3. Add those same two variables to the Vercel project's environment variables, along with `EMAIL_USER` and `EMAIL_PASS` for OTP and reset email delivery. Deploy from this repository using the existing `vercel.json`.

The import refuses to overwrite an existing hosted database. Keep the database token server-side and use `.env.example` as the template. Deployments without a configured persistent database fail at startup. Check `/api/test` after deploying to confirm the database is reachable.

The hosted site supports uploads up to 4 MiB in a request to fit Vercel's function payload limit. Uploaded media is stored in the database and remains available across instances. Local development retains the existing larger file limits.

The deployed API runs in Mumbai, next to the hosted database. Live campus and chat updates use an authenticated server-sent event stream. For an existing hosted installation, run `npm run db:migrate-realtime` before deploying the realtime changes. New database imports install the realtime schema automatically.

### Presenting the campus demo

Open `/auth/login.html` and click **Demo Student** or **Demo Admin**. No password is needed. Both use a sample workspace with nine campus posts, chats, notifications, study files, photos and video, stories, clubs, events, marketplace listings, lost-and-found, and accounts and reviews waiting for moderation.

Local development creates the isolated `jiscampus-demo.db` automatically on first demo sign-in. To restore the presentation examples, run `npm run db:seed-demo -- --reset`. This backs up and resets the demo workspace only.

For a Vercel presentation using a single hosted database, point `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` at an empty database and run `npm run db:import-demo` instead of the regular import. The resulting website is a demo workspace with both roles.

To offer demo buttons alongside real campus accounts on Vercel, run `npm run db:import-demo-shared` once using the existing campus database connection. This creates dedicated demo tables while preserving the existing campus tables. The demo role uses only those tables. Alternatively, configure `DEMO_DATABASE_URL` and `DEMO_AUTH_TOKEN` for a separate hosted database and run `npm run db:import-demo`.

## Quick Start

```bash
npm install
npm run build
npm start
```

The server listens on `http://localhost:3000` by default and serves the production multi-page bundle from `dist/`.

For frontend development with hot reload alongside the Express API:

```bash
npm start
# in a second terminal:
npm run dev:client
```

## Running Automated Tests

Tests run in complete isolation against a temporary SQLite database, temporary uploads folder, ephemeral port, and in-memory stub mail transport (never touching `jiscampus.db`, `uploads/`, or `.env`):

```bash
npm test
```

## Configuration (Environment Variables)

Create a `.env` file (never commit `.env`):

- `PORT` — HTTP port (default `3000`)
- `EMAIL_USER` — Gmail address for Nodemailer OTP & password reset delivery
- `EMAIL_PASS` — Gmail App Password
- `ADMIN_EMAIL` — Optional email to promote to `is_admin = 1` on startup (never demotes existing admins)
- `GOOGLE_PLACES_API_KEY` — Optional server-side Google Places API key (New) to display the official Google listing summary alongside first-party student reviews
- `GOOGLE_PLACES_PLACE_ID` — Optional verified Place ID for JIS University, Agarpara (used only with `GOOGLE_PLACES_API_KEY`)
- `DB_PATH` — Optional override path for local SQLite database (default `./jiscampus.db`)
- `UPLOADS_DIR` — Optional override directory for local uploads (default `./uploads`)
- `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` — The persistent hosted SQLite connection used by Vercel
- `DEMO_DATABASE_URL` and `DEMO_AUTH_TOKEN` — Optional separate hosted demo workspace when real user data is also deployed.
- `MAIL_MODE` — Set to `stub` for local/isolated testing without sending real emails
- `COOKIE_SECURE` — Set to `1` behind HTTPS in production

## Database Migrations & Rollback

`database.js` applies strictly additive, idempotent migrations on startup while preserving all existing tables, rows, IDs, foreign keys, and WAL mode:

- Columns added if missing: `users.is_admin`, `users.profile_picture`, `posts.image_url`, `posts.post_type`
- Additive tables: `sessions`, `onboarding_grants`, `password_resets`, `event_rsvps`, `saved_posts`, `student_reviews`

For hosted deployment, `npm run db:import` installs the current schema before the first deployment. Local schema changes remain additive. Keep the actual database, account data and uploaded files outside Git.

**Rollback:** Back up `jiscampus.db` before upgrading. Rolling back to an earlier version requires restoring the backup or leaving the unused additive tables intact.
