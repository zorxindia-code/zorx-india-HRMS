# Backend migration: Render Free → Vercel Pro (Mumbai, Fluid compute)

Branch: `infra/vercel-backend-migration`. Nothing in this document has been
deployed. Render stays the production backend until the DNS cut-over below.

## 1. How the backend runs on each platform

| | Render (unchanged) | Vercel (new) |
|---|---|---|
| Entry | `npm start` → `src/server.js` (`app.listen`) | `index.js` (default-exports the app; Express preset) → `src/serverless.js` |
| App | `src/app.js` — same routes, middleware, responses | same `src/app.js` |
| MongoDB | connected once at process start | connected by the first API request of an instance, shared by all later and concurrent requests; a failed attempt is retried by the next request |
| Start-up housekeeping | `ensureCollections` + content-calendar client migration | none (already applied; idempotent) |
| Index / collection creation at connect | on (Mongoose default) | off — `npm run db:indexes` checks, `-- --apply` creates missing ones; collections are created on first write |
| Pool | driver defaults | 10 connections, idle close 10 s, `attachDatabasePool` |
| Region | Oregon | `bom1` (Mumbai), same region as Atlas |

Vercel uses the first of `app.js`, `index.js`, `server.js`, `src/app.js`,
`src/index.js`, `src/server.js` that imports `express`. `server/index.js`
exists so that `src/app.js` (no default export) is never picked. Do not add a
root-level `server/app.*` file. A test guards this.

## 2. Vercel project settings

Create a **new** project in the ZORX (Pro) team. Do not reuse the frontend
project `zorxindia.hrms`.

| Setting | Value |
|---|---|
| Project name | `zorx-india-hrms-api` (any name; not used by the app) |
| Git repository | `zorxindia-code/zorx-india-HRMS` |
| Framework preset | **Express** |
| Root directory | `server` |
| Install command | `npm ci` |
| Build command | leave empty (no build step) |
| Output directory | leave empty |
| Node.js version | **22.x** (what the tests run on; set in Settings → Build and Deployment) |
| Function region | `bom1` — set by `server/vercel.json`; confirm in Settings → Functions |
| Fluid compute | on — set by `server/vercel.json` (`"fluid": true`); confirm in Settings → Functions |
| Max duration / memory | defaults (Pro: 300 s, Standard 2 GB / 1 vCPU) |
| Production branch | `main` |

### Environment variables (names only; copy values from Render → Environment)

Use **the same values as Render** for production. `JWT_SECRET` must be identical,
or every signed-in user is signed out at the cut-over.

Required:
- `NODE_ENV` = `production`
- `MONGODB_URI`, `MONGODB_DB`
- `JWT_SECRET`
- `TRUST_PROXY` = `1` (Vercel replaces `X-Forwarded-For` with the client IP; do not copy a Render value such as `2`)

Used by production features (set if set on Render):
- `CLIENT_ORIGIN`, `APP_URL`
- `RESEND_API_KEY`, `MAIL_FROM` (or `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`)
- `CLOUDINARY_URL` (or `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`), `CLOUDINARY_FOLDER`. **Required on Vercel for profile-picture uploads.**
- `ATTENDANCE_WIFI_ALLOWED_IPS` (only if Company Wi-Fi mode will be used; production currently uses GPS)
- `PERSONAL_MANAGER_INTEGRATION_TOKEN`, `PERSONAL_MANAGER_EMPLOYEE_ID`
- Optional tuning that Render may have: `JWT_EXPIRES_IN`, `ACCESS_TOKEN_TTL`, `SESSION_MAX_DAYS`, `SESSION_COOKIE_SECURE`, `LEGACY_LOGIN_TOKENS`, `PRINCIPAL_CACHE_MS`, `SETTINGS_CACHE_MS`, `TIMEZONE`, `WORKING_START_TIME`, `WORKING_END_TIME`, `BREAK_DURATION_MINUTES`, `LATE_THRESHOLD_MINUTES`, `HALF_DAY_THRESHOLD_MINUTES`, `OFFICE_LATITUDE`, `OFFICE_LONGITUDE`, `OFFICE_ATTENDANCE_RADIUS`

New, optional (defaults are right for Vercel): `MONGO_MAX_POOL_SIZE`, `MONGO_MAX_IDLE_TIME_MS`,
`MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_AUTO_INDEX`.

Do not set: `PORT`. Leave `TEST_USER_ENABLED` and `ALLOW_VIRTUAL_TEST_USER` unset.

**Scope the variables.** Production variables point at the production database.
Preview variables must **not**: every pushed branch becomes a preview
deployment, and with production values any branch could write production data.
Give Preview its own `MONGODB_DB` (see §3), and leave mail and Cloudinary
values out of Preview, or use test ones.

Atlas network access: allow the connections Vercel functions make (Vercel
functions have no fixed outbound IPs by default). If the Atlas access list
currently allows only Render's IPs, it must be widened. That is a database
setting, so decide it with whoever owns the Atlas project.

## 3. Staging deployment and validation

1. **Staging database.** Recommended: a separate database name on the same
   cluster (e.g. `zorx_ms_staging`), filled with a copy of production
   (`mongodump` / `mongorestore` with `--nsFrom/--nsTo`). Set it as the Preview
   `MONGODB_DB`. Never run `npm run seed` against the production database name.
2. **Staging hostnames under the same site.** The refresh cookie is
   `SameSite=Strict`. The staging frontend and API must therefore both be under
   `zorxindia.online`; `*.vercel.app` hosts count as different sites, so sign-in
   would not persist there.
   - Backend project → Domains: add `api-staging.zorxindia.online`, assigned to Git branch `infra/vercel-backend-migration`.
   - Frontend project `zorxindia.hrms` → Domains: add `staging.zorxindia.online` for the same branch, with a Preview variable (that branch only) `VITE_API_URL=https://api-staging.zorxindia.online/api`.
   - Backend Preview variable `CLIENT_ORIGIN=https://staging.zorxindia.online`.
   - DNS (Cloudflare): two **new** CNAME records, DNS-only (grey cloud), to the targets Vercel shows. Existing records are not touched.
   - Deployment Protection: if Vercel Authentication covers previews, browser API calls receive Vercel's login page instead of JSON. For the staging period, either sign in to Vercel in the testing browser or exclude this project's previews from protection.
3. **Push the branch.** This is the first time the branch leaves this machine. Vercel builds a preview of both projects.
4. **Validate.**
   - `curl https://api-staging.zorxindia.online/api/version` → `"platform":"vercel"` and the branch commit.
   - `curl -i https://api-staging.zorxindia.online/api/auth/me` → `401` with `code: TOKEN_MISSING`.
   - At `https://staging.zorxindia.online`, as an employee and as HR: sign in, reload (the session is restored), check in and out, break start and end, leave request and approval, WFH and onsite requests, reports (CSV and PDF export), notifications, profile edit, profile picture upload (needs Cloudinary in Preview), forgot password (needs mail in Preview).
   - Document and payslip upload return the "not available on this server yet" message (§6).
   - Vercel → Logs: one `[server] ZORX INDIA API ready on Vercel (bom1)` line per instance, no errors; response times.
   - Atlas → Metrics: the connection count stays small (about 10 per instance) and drops when idle.
   - From a staging shell: `npm run db:indexes` (read-only) → `0 missing index(es)`.
5. **Production project check before the cut-over.** Merge to `main`; Render redeploys the same code, which is compatible. Vercel builds the production deployment, at first reachable only on its `*.vercel.app` URL. Check `/api/health` and `/api/version` there.

## 4. DNS cut-over (production)

The frontend needs no change: it keeps `VITE_API_URL=https://api.zorxindia.online/api`.
The API host name stays the same, so the host-only refresh cookie and every
session survive. Sessions live in MongoDB, and `JWT_SECRET` is identical on both
platforms.

1. Pick a quiet time, outside office hours. Note the current Cloudflare record for `api` (type, target, proxy status) for rollback.
2. Backend project → Domains: add `api.zorxindia.online`. Vercel shows the record it needs.
3. Cloudflare: change the `api` record to that target, **DNS only (grey cloud)**. Behind Cloudflare's proxy, Vercel would see Cloudflare's IP instead of the user's. The per-IP login limit would then be shared by everyone, and Company Wi-Fi attendance would fail. Cloudflare WAF or rules for `api` stop applying.
4. Wait for Vercel to show the domain as valid with a certificate.
5. Verify: `curl https://api.zorxindia.online/api/version` shows `"platform":"vercel"`. Sign in on `www.zorxindia.online`, check in, open reports.
6. Keep Render running, unchanged, for at least a week. Render and Vercel can safely serve the same database at the same time: both are stateless, and attendance and leave writes are guarded in MongoDB.

## 5. Rollback

- **Within minutes:** in Cloudflare, set the `api` record back to the Render target and proxy status noted in step 1. Render still runs the same code on `main`. If it was idle, the first request wakes it, as today.
- **Code:** the branch adds files and keeps `src/server.js` behaviour. To undo it on `main`, revert the merge commit and push. Render redeploys.
- No data migration is involved, so there is nothing to undo in the database.

## 6. Blocker and limitations

**Blocker: employee documents and payslips.** These are stored as files on the
server's disk. Vercel has no lasting disk: only `/tmp`, which is per instance and
gone when the instance stops. On Vercel the two upload routes therefore answer
`503 DOCUMENT_STORAGE_UNAVAILABLE`, before reading the file, and nothing is
stored. Listing, approval and the rest of the app are unaffected.

- Production holds 0 documents and 0 payslips (checked read-only).
- On Render, files survive only until the next redeploy or restart, so the feature is already unreliable there.
- A persistent store needs a decision:
  - **MongoDB GridFS (recommended):** existing Atlas cluster, no new service, files stay private behind the existing authenticated download route. It adds two collections and uses Atlas storage.
  - **Cloudinary private assets:** existing account, but a third party then holds ID proofs and payslips.
  - **Vercel Blob:** billed by usage.
- Whichever store is chosen, uploads through a function are limited to 4.5 MB per request, so the 5 MB document limit must drop to 4 MB.

**Profile pictures need Cloudinary on Vercel.** Uploads go to Cloudinary only;
there is never a fall-back to `/tmp`. Today 0 of the 19 employees have a
Cloudinary picture. 8 point to Render's disk, and all 8 already return 404 on
Render, because those files were lost at a redeploy. Those employees need to
upload again once Cloudinary is configured.

**Per-instance state** (acceptable, but different from one Render instance):
- Rate limits (login 20 per 15 min per IP; API 300 per 15 min per user) are counted per instance and reset with each new instance. A shared store, MongoDB-backed, would add a collection; it can be added later on request.
- The sign-in cache (15 s) and office-settings cache (30 s) are per instance. A role change, deactivation or settings change made on one instance reaches the others within those windows. With the database in the same region, the caches save little, so `PRINCIPAL_CACHE_MS=5000` is a reasonable setting.

**Payload limit:** request and response bodies are limited to 4.5 MB. Current
CSV and PDF exports are far below this (19 staff).

## 7. Estimated usage and cost

The estimate uses Vercel's published Mumbai rates: $0.140 per Active-CPU hour,
$0.0116 per GB-hour of provisioned memory, and $0.60 per million invocations.
Pro includes no free allowance for these, but the plan's monthly usage credit
offsets them.

The estimate assumes the following:
- 19 staff, with the app open during office hours and polling about once a minute.
- About 0.5 million requests a month.
- About 20 ms of CPU per request.
- One 2 GB instance warm about 11 hours a day, 26 days a month.

| Item | Estimate / month |
|---|---|
| Invocations | ~$0.30 |
| Active CPU (~3 h) | ~$0.40 |
| Provisioned memory (~600 GB-h) | ~$7 |
| **Total** | **~$5–10**, before the Pro usage credit |

No new subscriptions or services are needed; `@vercel/functions` is a free npm
package. Check Vercel → Usage after one week on staging, and again after the
cut-over.
