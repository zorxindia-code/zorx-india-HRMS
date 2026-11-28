# Backend migration: Render Free → Vercel Pro (Mumbai, Fluid compute)

Branch `infra/vercel-backend-migration`. **Nothing here has been deployed.**
Render remains the production backend until the DNS cut-over (§7). Every step
marked **[you]** needs an account, a dashboard or a decision that the code
cannot provide.

## 1. How the backend runs on each platform

| | Render (unchanged, rollback target) | Vercel (new) |
|---|---|---|
| Entry | `npm start` → `src/server.js` (`app.listen`) | `index.js` (default export, Express preset) → `src/serverless.js` |
| App | `src/app.js` — same routes, responses and auth | the same `src/app.js` |
| MongoDB | connected at process start | connected by an instance's first API request and shared by every concurrent request; retried after a failure |
| Housekeeping at start | collections, indexes, content-calendar migration | none. Indexes: `npm run db:indexes` (read-only check) and `-- --apply` (creates missing ones, never drops) |
| Pool | driver defaults | 10 connections, idle close after 10 s, `attachDatabasePool` |
| Employee documents and payslips | private Vercel Blob if `BLOB_READ_WRITE_TOKEN` is set, else server disk | private Vercel Blob |
| Profile pictures | Cloudinary (disk only in local development) | Cloudinary only, never the temporary disk |
| Login / signup / password-reset limits | shared MongoDB counters | the same shared counters |
| Sign-in cache | 15 s (one instance) | off: every request reads the account and its session |
| Client IP | `TRUST_PROXY` (default 1) | Vercel's own `x-vercel-forwarded-for` and one trusted hop; `TRUST_PROXY` is ignored |

Vercel uses the first of `app.js`, `index.js`, `server.js`, `src/app.js`,
`src/index.js`, `src/server.js` that imports `express`. `server/index.js`
exists so that `src/app.js` is never picked. Never add `server/app.*`; a test
guards this.

## 2. Storage decision: Vercel Private Blob (not GridFS)

| | Vercel Private Blob (chosen) | MongoDB GridFS |
|---|---|---|
| Confidentiality | private store: every read and write needs the store credentials; no public URL | private, inside the database |
| Durability and backups | object storage separate from the database | **the cluster is Free/Flex tier** (500-connection limit observed): Free has 0.5 GB in total and no backups; Flex has 5 GB and daily snapshots |
| Capacity used | none of the database quota | ~100–200 MB a year at current volume, competing with app data on 0.5 GB |
| Cost (19 staff: ~4 documents each + 12 payslips a year, ≤ 4 MB, typically < 0.5 MB) | storage ≈ 0.2 GB × $0.023 = **< $0.01/month**; uploads and downloads are a few hundred operations a month; offset by the Pro usage credit | $0, until the Atlas tier has to grow |
| Region | create the store in **bom1** (Mumbai) | same cluster (Mumbai) |

How it works:
- Uploads still pass through the API: auth, type and size checks, at most 4 MB.
- The API writes the file with `access: 'private'` under a random name, `hrms/documents/<uuid>.<ext>`.
- Downloads are authorized first (owner or back office), then streamed from the store through the same route. Clients never see a Blob URL.
- Payslip replacement deletes the old file. A refused upload leaves no file behind.
- Each record stores `storage: 'blob' | 'disk'`. Records without it, i.e. every existing one, are disk. A file is always read from where it was written, on either platform.
- Direct browser-to-Blob uploads are not used. At 4 MB they are not needed, and they would move the size and type checks out of the API.

**Size limits:** 4 MB for documents and payslips on both platforms (it was
5 MB), and 2 MB for profile pictures. A 4 MB upload with its multipart framing
is about 4.19 MB, under Vercel's 4.5 MB request limit. Downloads are at most
4 MB and streamed.

## 3. Security notes (verified in code and tests)

- **Client IP:** on Vercel it is taken only from Vercel's own header. A client-supplied `X-Forwarded-For` is never used.
- **Cloudflare:** this only holds if `api.zorxindia.online` is **DNS-only**. Behind Cloudflare's proxy, Vercel sees Cloudflare's address.
- **CORS:** only the frontend origins (`zorxindia.online`, `www.`, `zorxindiahrms.vercel.app`, plus `CLIENT_ORIGIN`) are allowed with credentials.
- **Cookies:** the refresh cookie is `HttpOnly; Secure; SameSite=Strict; Path=/api/auth` and host-only on the API domain, so it survives the cut-over unchanged.
- **Revocation:**
  - A deactivation, role change or permission change takes effect at the next request on every instance.
  - Signing out one device, "sign out everywhere", and refresh-token reuse stop that session's access token immediately, not after 15 minutes.
  - Legacy 8-hour tokens still work, and still stop on deactivation or a password reset.
- **Preview and staging isolation:** a non-production Vercel deployment **refuses to connect** when `MONGODB_DB` is `zorx_ms` (`PRODUCTION_DB_NAMES` can add names). The real boundary is the separate Atlas user in §5.

## 4. Vercel project settings [you]

Create a **new** project in the ZORX (Pro) team; do not reuse `zorxindia.hrms`.

| Setting | Value |
|---|---|
| Project name | `zorx-india-hrms-api` (suggested) |
| Git repository | `zorxindia-code/zorx-india-HRMS` |
| Framework preset | **Express** |
| Root directory | `server` |
| Install command | `npm ci` |
| Build command / Output directory | leave empty |
| Node.js version | **22.x** |
| Region | `bom1`, from `server/vercel.json`; confirm in Settings → Functions |
| Fluid compute | on, from `server/vercel.json`; confirm in Settings → Functions |
| Max duration / memory | defaults (300 s; Standard 2 GB / 1 vCPU) |
| Production branch | `main` |
| Deployment Protection | keep Vercel Authentication for previews; see §6 for staging |

### Blob stores [you — needs your approval to create]
1. Storage → Create → Blob, access **Private**, region **bom1**. Name it e.g. `hrms-documents-prod` and connect it to the API project for the **Production** environment only. This adds `BLOB_STORE_ID` and uses Vercel's OIDC token.
2. Optional for staging: a second private store, `hrms-documents-staging`, connected to **Preview** only.
3. For a Render rollback: copy the production store's read-write token into Render as `BLOB_READ_WRITE_TOKEN`. Render then keeps new uploads in the same private store and can read files uploaded on Vercel.

### Environment variables (names only)

**Production** (values from Render unless stated):
- Required:
  - `NODE_ENV=production`, `MONGODB_URI`, `MONGODB_DB=zorx_ms`
  - `JWT_SECRET` — **identical to Render**, or everyone is signed out at the cut-over
- Storage:
  - `BLOB_STORE_ID`, added automatically when the store is connected; or `BLOB_READ_WRITE_TOKEN`
  - `CLOUDINARY_URL` (or `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`); `CLOUDINARY_FOLDER` (optional, default `zorx_hrms`)
- Mail and links: `RESEND_API_KEY`, `MAIL_FROM` (or `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`); `APP_URL`; `CLIENT_ORIGIN` if Render has it
- Only if used: `ATTENDANCE_WIFI_ALLOWED_IPS` (production uses GPS today), `PERSONAL_MANAGER_INTEGRATION_TOKEN`, `PERSONAL_MANAGER_EMPLOYEE_ID`
- Optional, as on Render: `JWT_EXPIRES_IN`, `ACCESS_TOKEN_TTL`, `SESSION_MAX_DAYS`, `SESSION_COOKIE_SECURE`, `LEGACY_LOGIN_TOKENS`, `SETTINGS_CACHE_MS`, `TIMEZONE`, `WORKING_START_TIME`, `WORKING_END_TIME`, `BREAK_DURATION_MINUTES`, `LATE_THRESHOLD_MINUTES`, `HALF_DAY_THRESHOLD_MINUTES`, `OFFICE_LATITUDE`, `OFFICE_LONGITUDE`, `OFFICE_ATTENDANCE_RADIUS`
- New and optional (the defaults are right): `MONGO_MAX_POOL_SIZE`, `MONGO_MAX_IDLE_TIME_MS`, `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_AUTO_INDEX`, `PRINCIPAL_CACHE_MS` (leave unset on Vercel = off), `PRODUCTION_DB_NAMES`
- **Do not set:** `PORT`, `TRUST_PROXY` (ignored on Vercel), `TEST_USER_ENABLED`, `ALLOW_VIRTUAL_TEST_USER`, `TEST_USER_EMAIL`, `TEST_USER_PASSWORD`

**Preview** (staging and every branch). No production values at all:
- `MONGODB_URI` with the **staging** Atlas user; `MONGODB_DB=zorx_ms_staging`
- `JWT_SECRET`: a **different** secret, so tokens never cross between staging and production
- The staging Blob store, or none (uploads then answer "not available")
- Cloudinary: none, or `CLOUDINARY_FOLDER=zorx_hrms_staging`
- No mail key, or a test sender
- `CLIENT_ORIGIN=https://staging.zorxindia.online`

## 5. MongoDB Atlas [you]

- **Tier:** the cluster reports 500 connections, so it is Free (M0) or Flex. Free allows 100 operations per second and Flex 500. On Vercel each API request now reads the account and its session; that is a few more reads per request, fine for 19 staff. If Atlas reports throttling, move to Flex.
- **Network access:** Vercel functions have no fixed outbound IPs. Fixed IPs need Vercel Static IPs, a paid add-on at $100/month per project, which needs your approval. Without it, the Atlas IP access list must allow `0.0.0.0/0`. Check the current list first:
  - If it already has `0.0.0.0/0`, nothing gets weaker.
  - If it is limited to Render's ranges, opening it is a weakening. Compensate with the users below, or buy Static IPs.
- **Least-privilege users** (recommended in any case):
  - `hrms-prod-app`: `readWrite@zorx_ms` only, with a new long random password, used by Vercel Production (and Render).
  - `hrms-staging`: `readWrite@zorx_ms_staging` only, used by Vercel Preview. It **cannot read production data**, whatever the code does.
- **Staging data:** copy production into `zorx_ms_staging` (`mongodump --db zorx_ms` then `mongorestore --nsFrom 'zorx_ms.*' --nsTo 'zorx_ms_staging.*'`), or seed it with test data. Never run `npm run seed` against `zorx_ms`.

## 6. Staging deployment and validation

1. Do the §4 and §5 setup. Domains, both under `zorxindia.online` so the `SameSite=Strict` cookie works:
   - API project → Domains: `api-staging.zorxindia.online` → Git branch `infra/vercel-backend-migration`.
   - Frontend project `zorxindia.hrms` → Domains: `staging.zorxindia.online` → the same branch, with a branch-scoped Preview variable `VITE_API_URL=https://api-staging.zorxindia.online/api`.
   - Cloudflare: two **new** CNAME records, **DNS only**, to the targets Vercel shows. Existing records are not touched.
   - Deployment Protection: browser calls to a protected preview receive Vercel's login page. For the staging period, sign in to Vercel in the test browser, or exclude this project's previews from protection.
2. Push the branch [you].
3. Create the indexes in the **staging** database (the new `ratelimits` TTL index), from a shell with the staging values: `MONGODB_URI=… MONGODB_DB=zorx_ms_staging npm run db:indexes -- --apply`.
4. Validate:
   - `curl -s https://api-staging.zorxindia.online/api/version` → `"platform":"vercel"` and the branch commit.
   - `curl -sI https://api-staging.zorxindia.online/health` → `server: Vercel` and no `cf-ray` header (DNS-only).
   - In the browser at `https://staging.zorxindia.online`, as an employee and as HR:
     - sign in, reload (the session is kept), sign out, sign out everywhere;
     - check in and out, breaks;
     - leave with a supporting document, approval; WFH and onsite;
     - **upload a document, download it, try another employee's document (must fail)**;
     - **payslip upload, replace and download**;
     - profile picture: HR upload and employee self-upload;
     - reports with CSV and PDF export; notifications; forgot password.
   - Deactivate a test employee: their open browser is locked out at the next click.
   - 21 wrong passwords from one network within 15 minutes: the 21st gets "Too many login attempts", whichever instance answers.
   - Vercel Logs: `[server] ZORX INDIA API ready on Vercel (bom1)`, no errors. Atlas: the connection count stays low and drops when idle.

## 7. Production cut-over

1. Merge to `main` [you]. Render redeploys the same code, which is compatible. On its start, Render's automatic index build creates the `ratelimits` collection and its TTL index in production. That is the only database change, and it is additive. Vercel builds the production deployment, reachable at first only on its `*.vercel.app` URL. Check `/api/health` and `/api/version` there.
2. Confirm the indexes: `npm run db:indexes` (read-only) → `0 missing`.
3. Quiet hour. Note the current Cloudflare `api` record (type, target, proxied) for rollback.
4. API project → Domains: add `api.zorxindia.online`. In Cloudflare, point `api` to the target Vercel shows, **DNS only**.
5. Verify:
   - `/api/version` shows `"platform":"vercel"`, and `curl -sI` shows no `cf-ray`.
   - Sign in on `www.zorxindia.online` (existing sessions continue), check in, and download a document.
6. Keep Render running, with `BLOB_READ_WRITE_TOKEN` set, for at least a week.

The frontend needs no change; `VITE_API_URL` stays `https://api.zorxindia.online/api`.

## 8. Rollback

- **DNS:** set the Cloudflare `api` record back to Render's target and proxy state. Render runs the same `main`.
  - Sessions, rate-limit counters and documents are shared through MongoDB and the Blob store.
  - Blob files stay readable on Render only if `BLOB_READ_WRITE_TOKEN` is set there. Without it, those downloads answer a clear 503.
- **Code:** revert the merge commit on `main` and push. The new `storage` field and the `ratelimits` collection are additive; older code ignores them.

## 9. Estimated monthly cost

| Item | Estimate |
|---|---|
| Vercel Functions (bom1: ~0.5 M requests, ~3 CPU-h, ~600 GB-h memory) | ~$5–10 |
| Vercel Blob (≤ 0.2 GB, a few hundred operations, small transfer) | < $0.10 |
| MongoDB (`ratelimits` counters, a few KB) | $0 |
| Optional Vercel Static IPs (only if Atlas must stay allowlisted) | $100, **not included — needs approval** |
| **Total** | **~$5–10**, offset by the Pro monthly usage credit |

Check Vercel → Usage after a week on staging and after the cut-over.

## 10. Feature status on Vercel (nothing is silently disabled)

| Feature | On Vercel |
|---|---|
| All API routes and responses | unchanged (`/api/version` adds `platform`) |
| Documents and payslips (upload, download, approve, replace) | work with the Blob store; without one, an explicit 503 "not available" |
| Profile pictures | Cloudinary; without it, an explicit 503. Broken pictures show initials; employees can replace their own |
| Legacy `/uploads/profile-pictures/*` URLs | not served; already 404 on Render (files lost) |
| Forgot-password email | sent after the reply, kept alive with `waitUntil` |
| Login / signup / reset limits | shared across instances |
| General API limit (300 per 15 min per user) | per instance, intentionally: avoids a database write per request |
| Company Wi-Fi attendance | works with the DNS-only setup |
| Start-up content-calendar migration | not run; already applied, idempotent |
| Upload size | 4 MB, was 5 MB; the same on Render |
