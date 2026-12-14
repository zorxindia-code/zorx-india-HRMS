# ZORX HRMS backend migration: Render Free → Vercel Pro

Branch `infra/vercel-backend-migration`. **Nothing has been deployed.**
Render stays the production backend until the DNS cut-over (§8). Steps marked
**[you]** need a dashboard, an account or a decision.

## 1. Final architecture

| Layer | Service |
|---|---|
| Frontend | Vercel Pro, existing project `zorxindia.hrms`, unchanged |
| Backend | Vercel Pro: Express preset, one Vercel Function, **Mumbai (`bom1`)**, **Fluid compute** |
| Database | existing MongoDB Atlas cluster (Mumbai) |
| Employee documents and payslips | **MongoDB GridFS**, bucket `documents`, in the app's own database |
| Profile pictures | Cloudinary, existing account |
| Rollback target | Render Free, same code on `main`, same database |

There is **no Vercel Blob, no Static IPs and no new paid storage**.

| | Render (rollback) | Vercel |
|---|---|---|
| Entry | `npm start` → `src/server.js` | `server/index.js` → `src/serverless.js` (same `src/app.js`) |
| MongoDB connection | opened at start | opened by an instance's first API request, then shared by all requests (pool of 10, idle close after 10 s, `attachDatabasePool`) |
| Start-up housekeeping | collections, indexes, content-calendar migration | no migration. Indexes are still built automatically in the background (cheap no-ops when they exist; they enforce one attendance record per day). Collections are created on first write. `npm run db:indexes` reports status |
| Documents and payslips | GridFS; older records from disk | GridFS. Older disk records answer 404 (none exist in production) |
| Profile pictures | Cloudinary | Cloudinary only. Never any disk |
| Auth limits (login, signup, reset, integration) | shared MongoDB counters, fail closed | same |
| Account and session checks | every request (account cached 15 s) | every request, no cache |
| Client IP | `TRUST_PROXY` | Vercel's `x-vercel-forwarded-for` and one trusted hop |

Vercel picks the first of `app.js`, `index.js`, `server.js`, `src/app.js`,
`src/index.js` or `src/server.js` that imports `express`. `server/index.js`
exists for that reason. **Never add `server/app.*`**; a test guards this.

## 2. Private file storage: MongoDB GridFS

- **Reuses the app's connection and pool.** There is one bucket object per connection and no connection per file (a test checks this).
- **Private.** GridFS has no URL. A file is reached only through `GET /api/documents/:id/download`, after the existing check: owner or back office.
- **Same routes and responses as before.** Records gain `storage: 'gridfs'`; older records without it are disk files.
- **Uploads are validated before anything is stored:**
  - at most **4 MB**, or 2 MB for a profile photo;
  - type PDF, JPG or PNG; payslips PDF only;
  - the **file's first bytes must match its type**, so an .exe or HTML page posing as a PDF or PNG is refused;
  - the stored name is random; the display name is cleaned of paths, control characters and quotes, and capped at 150 characters.
- **Failure safety:**
  - A failed write removes its partial chunks.
  - A refused upload (validation, duplicate payslip) is never stored, or its file is removed again.
  - **Replacement:** the new file is saved first. The record is then pointed at it only if it still points at the old file. Only after that is the old file deleted. Two replacements at once cannot orphan or lose a file.
  - One payslip per employee and month, guaranteed by a unique partial index `one_payslip_per_employee_month`.
  - `npm run db:document-orphans` reports any file no record points at (read-only). `-- --apply` deletes such files older than one hour. An orphan can only appear if a process dies between storing a file and saving its record.
- **Limits:** a 4 MB file plus its multipart framing is about 4.19 MB, under Vercel's 4.5 MB request limit. Downloads are at most 4 MB and streamed.

### Required GridFS and new indexes
| Collection | Index |
|---|---|
| `documents.files` | `{ filename: 1, uploadDate: 1 }` |
| `documents.chunks` | `{ files_id: 1, n: 1 }` **unique** |
| `profiledocuments` | `{ employeeId: 1, payslipPeriod: 1 }` unique, partial (`documentType: 'PAYSLIP'`) |
| `ratelimits` | `{ resetAt: 1 }`, TTL `expireAfterSeconds: 0` |

`npm run db:indexes` checks them all (read-only). `npm run db:indexes -- --apply`
creates the missing ones and never drops any. The driver also creates the two
GridFS indexes on the first upload into an empty bucket.

### Capacity (production, measured read-only on 28 Nov 2026)
| | Now | Expected growth |
|---|---|---|
| Data / on disk incl. indexes | 0.56 MB / 2.7 MB | app data ≈ 1–3 MB a year |
| GridFS files | none yet | year 1 ≈ 110 MB (onboarding documents ≈ 4 × 19 × ~1 MB, plus 12 payslips × 19 × ~150 KB); then ≈ 45 MB a year |
| Connections | 16 of 500 | Vercel ≤ 10 per instance (typically 1–3 instances) + Render ≤ 100 |
| Tier | 500-connection limit → **Free (M0) or Flex** | Free: **512 MB storage, 100 operations per second, no automated backups**. Flex: 5 GB, 500 ops/s, daily snapshot |

On Free, the documents fit for several years (512 MB − 3 MB ≈ 509 MB free).
**But Free has no backups**, and GridFS documents and payslips would then exist
in only one place. Decide one of these [you]:
- **Flex tier:** a paid Atlas tier with daily snapshots.
- **Scheduled `mongodump`:** a free, manual or scheduled export kept somewhere safe.
- **Accept the risk explicitly.**

## 3. Profile pictures: Cloudinary

- **Uploads:** held in memory, checked against their type, then uploaded straight to Cloudinary. They are **resized to at most 512×512** (never upscaled), compressed with `q_auto:good` and **stored as WebP**, typically tens of KB.
- **No orphaned images:** the record is swapped only if it still holds the picture that was read. The losing upload of two at once, or one whose record save fails, is deleted from Cloudinary again. The replaced image is deleted only if it is one of ours (our cloud and folder), never a seed or other image.
- **No disk on Vercel:** with Cloudinary missing there, uploads answer a clear 503. Disk is used only in local development without Cloudinary.
- **Self-service:** employees replace their own picture from their profile page (`POST /api/employees/me/profile-picture`) and can never change anyone else's. HR keeps `POST /api/employees/:id/profile-picture`.
- **Fallback:** missing or broken pictures show the employee's initials everywhere (the shared avatar helper, with tests).
- **Fixed:** `PATCH /api/employees/me/profile` no longer accepts `profileImage`, so it can't be set to an arbitrary URL. Other fields save as before.
- **Existing records and images are not touched.** Production today: 0 Cloudinary pictures, 8 legacy disk URLs that already return 404 (they show initials), 5 static seed images.

## 4. Security (verified in code and tests)

- **Auth rate limits fail closed:** if the attempt counter cannot be written, sign-in answers **503 before any password is checked**. A database fault can never turn into unlimited guessing.
- **Virtual test account:** production refuses it unless `TEST_USER_ENABLED=true` **and** `ALLOW_VIRTUAL_TEST_USER=true` **and** the password is at least 16 characters, mixes letters and digits, and does not contain the email name. An unsafe configuration cannot sign in, and start-up logs the rule that failed, never the value. The example values have been removed from `.env.example`.
- **Revocation is immediate on every instance:**
  - deactivation, role and permission changes;
  - signing out one device; "sign out everywhere"; refresh-token reuse.
  - Persistent 30-day login and legacy 8-hour tokens keep working.
- **Client IP on Vercel:** taken only from Vercel's header. A client-supplied `X-Forwarded-For` is ignored.
- **CORS:** only the frontend origins plus `CLIENT_ORIGIN`, with credentials.
- **Cookies:** the refresh cookie is `HttpOnly; Secure; SameSite=Strict; Path=/api/auth`, host-only on the API domain.
- **Preview isolation:** a non-production Vercel deployment refuses to connect when `MONGODB_DB` is `zorx_ms` (`PRODUCTION_DB_NAMES` can add names). The real boundary is the staging database user (§6).
- **Repository: currently PUBLIC on GitHub** [you]: Settings → General → Danger Zone → Change visibility → Private. Vercel's Git integration works with private repositories.
- **Secret scan:** the full history and tracked files contain none of the real values in `server/.env`.

## 5. Vercel project settings [you]

Create a **new** project in the ZORX (Pro) team.

| Setting | Value |
|---|---|
| Project name | `zorx-india-hrms-api` |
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

### Environment variables (names only)

**Production:**
- Required:
  - `NODE_ENV=production`
  - `MONGODB_URI` (production app user, §6), `MONGODB_DB=zorx_ms`
  - `JWT_SECRET` — **identical to Render**, or everyone is signed out at the cut-over
- Profile pictures: `CLOUDINARY_URL` (or `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`), `CLOUDINARY_FOLDER` (optional, default `zorx_hrms`)
- Mail and links: `RESEND_API_KEY`, `MAIL_FROM` (or `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`), `APP_URL`, `CLIENT_ORIGIN` if Render has it
- Only if used: `ATTENDANCE_WIFI_ALLOWED_IPS`, `PERSONAL_MANAGER_INTEGRATION_TOKEN`, `PERSONAL_MANAGER_EMPLOYEE_ID`
- Optional, as on Render: `JWT_EXPIRES_IN`, `ACCESS_TOKEN_TTL`, `SESSION_MAX_DAYS`, `SESSION_COOKIE_SECURE`, `LEGACY_LOGIN_TOKENS`, `SETTINGS_CACHE_MS`, `TIMEZONE`, `WORKING_START_TIME`, `WORKING_END_TIME`, `BREAK_DURATION_MINUTES`, `LATE_THRESHOLD_MINUTES`, `HALF_DAY_THRESHOLD_MINUTES`, `OFFICE_LATITUDE`, `OFFICE_LONGITUDE`, `OFFICE_ATTENDANCE_RADIUS`
- Optional tuning (the defaults are right): `MONGO_MAX_POOL_SIZE`, `MONGO_MAX_IDLE_TIME_MS`, `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_AUTO_INDEX`, `PRINCIPAL_CACHE_MS` (leave unset on Vercel = off), `PRODUCTION_DB_NAMES`
- **Do not set:** `PORT`, `TRUST_PROXY` (ignored on Vercel), and none of `TEST_USER_ENABLED`, `ALLOW_VIRTUAL_TEST_USER`, `TEST_USER_EMAIL`, `TEST_USER_PASSWORD`

**Preview** (staging and every branch). No production values at all:
- `NODE_ENV=production`
- `MONGODB_URI` with the **staging** user; `MONGODB_DB=zorx_ms_staging`. GridFS files are then stored in the staging database automatically.
- `JWT_SECRET`: a **different** secret
- `CLIENT_ORIGIN=https://staging.zorxindia.online`
- Cloudinary: none (uploads answer "not configured"), or the same account with `CLOUDINARY_FOLDER=zorx_hrms_staging`
- No mail key, or a test sender

## 6. MongoDB Atlas [you]

1. **Database users, least privilege:**
   - `hrms-prod-app`: `readWrite@zorx_ms` only, with a new long random password. Use it for Vercel Production, and for Render after updating Render's `MONGODB_URI` in a quiet moment.
   - `hrms-staging`: `readWrite@zorx_ms_staging` only. It **cannot read production data**, whatever the code does.
2. **Network access:** Vercel functions have no fixed outbound IPs (fixed ones would need paid Static IPs, not used here). Check Atlas → Network Access:
   - If `0.0.0.0/0` is already present, nothing gets weaker.
   - If access is limited to Render's ranges, adding `0.0.0.0/0` is a real weakening. It is then mitigated only by the least-privilege users, their strong passwords, and TLS, which Atlas enforces.
3. **Staging database:**
   - Fill it with test data, or a copy: `mongodump --db zorx_ms` then `mongorestore --nsFrom 'zorx_ms.*' --nsTo 'zorx_ms_staging.*'`. The copy includes any GridFS files.
   - Then create its indexes: `MONGODB_URI=… MONGODB_DB=zorx_ms_staging npm run db:indexes -- --apply`.
   - Never run `npm run seed` against `zorx_ms`.
4. **Backups:** decide per §2.

## 7. Staging deployment and validation

1. Do §5 and §6. Domains, both under `zorxindia.online` so the `SameSite=Strict` cookie works:
   - API project → Domains: `api-staging.zorxindia.online` → Git branch `infra/vercel-backend-migration`.
   - Frontend project → Domains: `staging.zorxindia.online` → the same branch, with a branch-scoped Preview variable `VITE_API_URL=https://api-staging.zorxindia.online/api`.
   - **Hostinger DNS** (hPanel → Domains → zorxindia.online → DNS records): two **new** CNAME records, `api-staging` and `staging` → `cname.vercel-dns.com`, plus the `_vercel` TXT verification records Vercel shows. Existing records are not touched. *(Done 11 Dec 2026; both domains verified, Let's Encrypt certificates issued.)*
   - Deployment Protection: for the staging period, sign in to Vercel in the test browser, or exclude this project's previews.
2. Push the branch [you].
3. Check:
   - `curl -s https://api-staging.zorxindia.online/api/version` → `"platform":"vercel"`.
   - `curl -sI https://api-staging.zorxindia.online/health` → `server: Vercel`.
4. In the browser, as an employee and as HR:
   - sign in, reload, sign out, sign out everywhere;
   - check in and out, breaks;
   - leave with a supporting document; WFH and onsite requests;
   - **document upload and download, and another employee's document (must fail)**;
   - **payslip upload, a duplicate (must say "already exists"), replace, download**;
   - profile picture by HR and by the employee themselves; a broken picture shows initials;
   - reports with CSV and PDF export, notifications, forgot password;
   - deactivate a test employee: their open browser is locked out at the next click;
   - 21 wrong passwords within 15 minutes: the 21st says "Too many login attempts".
5. `npm run db:indexes` and `npm run db:document-orphans` against staging: `0 missing`, `0 orphan(s)`.
6. Vercel Logs: `ready on Vercel (bom1)` and no errors. Atlas Metrics: connections stay low.

## 8. Production cut-over

1. Make the repository private, and finish §6 [you].
2. Merge to `main` [you].
   - Render redeploys the same code; its start-up index build adds the `ratelimits` TTL index and the payslip unique index (additive; production has 0 payslips).
   - The GridFS collections appear with the first upload.
   - Vercel builds production, at first reachable only on its `*.vercel.app` URL. Check `/api/health` and `/api/version` there.
3. `npm run db:indexes` against production (read-only) → `0 missing` (or GridFS missing until the first upload; `-- --apply` creates them).
4. Quiet hour. Note the current Hostinger `api` record for rollback: today `CNAME api → zorx-india-hrms.onrender.com`, TTL 300.
5. API project → Domains: add `api.zorxindia.online` (Vercel shows a `_vercel` TXT record to add first, for verification). In **Hostinger**, change the `api` CNAME target to `cname.vercel-dns.com`. Hostinger has no proxy, so nothing sits between users and Vercel.
6. Verify:
   - `/api/version` → `"platform":"vercel"`, and `server: Vercel` in the response headers. Render's responses carry `x-render-origin-server`.
   - Sign in on `www.zorxindia.online` (existing sessions continue), check in, upload and download a document.
7. Keep Render running for at least a week.

The frontend needs no change; `VITE_API_URL` stays `https://api.zorxindia.online/api`.

## 9. Rollback

- **DNS:** in Hostinger, set the `api` CNAME back to `zorx-india-hrms.onrender.com` (TTL 300, so about 5 minutes to spread). Render runs the same `main` against the same database. GridFS documents, sessions and rate-limit counters all live there, so everything stays available with no extra variables.
- **Code:** revert the merge commit on `main` and push.
  - The `storage` field, the `documents.*` GridFS collections and the new indexes are additive.
  - Caveat: pre-migration code cannot serve GridFS documents uploaded in the meantime. Prefer the DNS rollback, which keeps the new code.

## 10. Estimated monthly cost

| Item | Estimate |
|---|---|
| Vercel Functions, bom1 (~0.5 M requests, ~3 CPU-h, ~600 GB-h) | ~$5–10, offset by the Pro usage credit |
| GridFS storage | $0 on the existing tier (≈ 110 MB in year 1) |
| Cloudinary | existing account; optimized pictures stay small |
| MongoDB rate-limit counters | $0 (a few KB) |
| Vercel Blob / Static IPs | **not used** |
| Optional: Atlas Flex, for backups and headroom | Atlas Flex pricing; only if you choose it (§2) |

## 11. Feature status on Vercel (nothing silently disabled)

| Feature | On Vercel |
|---|---|
| All API routes and responses | unchanged (`/api/version` adds `platform`) |
| Documents and payslips (upload, download, approve, replace) | work (GridFS) |
| Profile pictures | Cloudinary; without it, an explicit 503. Initials fallback; employee self-replace |
| Legacy `/uploads/profile-pictures/*` URLs | not served; already 404 on Render, now shown as initials |
| Forgot-password email | sent after the reply, kept alive with `waitUntil` |
| Login / signup / reset limits | shared, fail closed |
| General API limit (300 per 15 min per user) | per instance, intentionally (avoids a write per request) |
| Attendance (GPS, Wi-Fi, duplicate protection) | unchanged; Wi-Fi works because no proxy sits in front of Vercel |
| Start-up content-calendar migration | not run; already applied, idempotent |
| Upload size | 4 MB (was 5 MB), the same on Render |
| `PATCH /employees/me/profile` `profileImage` | ignored (security fix); pictures are changed by upload |

## DNS provider

`zorxindia.online` is hosted on **Hostinger DNS** (nameservers `nebula.dns-parking.com`, `aurora.dns-parking.com`), **not Cloudflare**. Earlier versions of this guide said Cloudflare, because the `cf-ray` / `server: cloudflare` headers seen on the API come from **Render's** own Cloudflare edge, not from an account of ours. Every DNS step in this guide is done in Hostinger hPanel. There is no proxy in front of the API: the `api` record is a plain CNAME, TTL 300.

## 12. Resume status (11 Dec 2026)

### Architecture decision: a separate Vercel project for the API
The backend becomes a **second project in the same ZORX Pro team**: root `server`, Express preset, `bom1`, Fluid compute. The frontend project `zorxindia.hrms` (root `client`) stays exactly as it is.
- **Separate deploys:** a backend fix doesn't redeploy the website, and the reverse. Each project rolls back on its own.
- **Domain unchanged:** the API keeps its own domain, `api.zorxindia.online`. The frontend's `VITE_API_URL` and the session cookie stay as they are, so nobody has to sign in again.
- **Unchanged frontend config:** merging the backend into the frontend project would mean rewrites and a new build setup there, plus one project for unrelated deploys.
- **Cost:** the same either way, since Vercel bills function usage, not projects.
- **Build skipping:** `server/vercel.json` has `"ignoreCommand": "git diff --quiet HEAD^ HEAD -- ."`, so the API project builds only when `server/` changes. The same rule can be set for the frontend in its dashboard (Settings → Build and Deployment → Ignored Build Step, run inside `client`). That is optional and not changed here.

### Environment variable inventory (names only)
The actual values on Render and Vercel cannot be read from here: copy them from the Render dashboard.

| Variable | Purpose | Vercel Production | Vercel Preview |
|---|---|---|---|
| `NODE_ENV` | `production` | required | required (`production`) |
| `MONGODB_URI` | Atlas connection (least-privilege user, §6) | required | required (staging user) |
| `MONGODB_DB` | database name | `zorx_ms` | `zorx_ms_staging` |
| `JWT_SECRET` | signs access tokens | required, **same as Render** | required, **different** |
| `CLIENT_ORIGIN` | extra allowed frontend origins (CORS) | if Render has it | `https://staging.zorxindia.online` |
| `APP_URL` | links in emails | required | staging URL |
| `RESEND_API_KEY`, `MAIL_FROM` | password-reset email (or `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`) | required | unset (no real emails) |
| `CLOUDINARY_URL` (or `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`), `CLOUDINARY_FOLDER` | profile pictures | required | unset, or folder `zorx_hrms_staging` |
| `ATTENDANCE_WIFI_ALLOWED_IPS` | Company Wi-Fi attendance | only if used | only if used |
| `PERSONAL_MANAGER_INTEGRATION_TOKEN`, `PERSONAL_MANAGER_EMPLOYEE_ID` | read-only integration | only if used | unset |
| `JWT_EXPIRES_IN`, `ACCESS_TOKEN_TTL`, `SESSION_MAX_DAYS`, `SESSION_COOKIE_SECURE`, `LEGACY_LOGIN_TOKENS` | session tuning | as on Render | as on Render |
| `TIMEZONE`, `WORKING_START_TIME`, `WORKING_END_TIME`, `BREAK_DURATION_MINUTES`, `LATE_THRESHOLD_MINUTES`, `HALF_DAY_THRESHOLD_MINUTES`, `OFFICE_LATITUDE`, `OFFICE_LONGITUDE`, `OFFICE_ATTENDANCE_RADIUS` | defaults for a first office-settings record | as on Render | as on Render |
| `PRINCIPAL_CACHE_MS`, `SETTINGS_CACHE_MS`, `MONGO_MAX_POOL_SIZE`, `MONGO_MAX_IDLE_TIME_MS`, `MONGO_SERVER_SELECTION_TIMEOUT_MS`, `MONGO_AUTO_INDEX`, `PRODUCTION_DB_NAMES` | tuning; defaults are right | leave unset | leave unset |
| `TEST_USER_ENABLED`, `ALLOW_VIRTUAL_TEST_USER`, `TEST_USER_EMAIL`, `TEST_USER_PASSWORD` | virtual test account | **leave unset** | leave unset |
| `PORT`, `TRUST_PROXY` | not used on Vercel | do not set | do not set |
| `VERCEL`, `VERCEL_ENV`, `VERCEL_REGION`, `VERCEL_GIT_*` | set by Vercel automatically | — | — |
| Frontend `VITE_API_URL` | API base URL | **unchanged**, `https://api.zorxindia.online/api` | branch-scoped staging value (§7) |

There are no scheduled jobs, so no cron secret is needed.

### Test results
- **Server:** the full suite (see the readiness report), including tests for the serverless entry, GridFS, shared fail-closed limits, revocation, the Render rollback smoke test and Cloudinary.
- **Browser end-to-end (Playwright, real UI against the Vercel-mode backend on throwaway data): 27/27 passed.**
  - Sign-in for admin and employee, a wrong password, admin pages blocked for employees, session kept on reload.
  - GPS check-in, a duplicate check-in refused, checkout with confirmation, attendance history, HR attendance list.
  - Leave applied from the calendar, approved by HR, shown in the leave report.
  - Document upload, preview and download; refused for another employee and for anonymous requests.
  - Payslip upload by HR; download by the employee; refused for others.
  - Profile picture refused clearly without Cloudinary; initials shown.
  - Attendance CSV export; employee list.
  - Deactivated employee locked out; logout.
- **Fixed during these tests:**
  - Duplicate check-in protection depends on a unique index. A brand-new database on Vercel had no indexes, because index builds were off. Index builds are now on everywhere (regression test added).
  - A malformed id in a URL returned 500; it now returns 400.

### Performance (measured 11 Dec 2026)
| | Render, today | Vercel `bom1`, expected |
|---|---|---|
| Network round trip from India (measured `/health`, `/api/version`) | ~250 ms median | not measurable until staging exists |
| Server time, simulated database distance (230 ms Render→Mumbai vs 2 ms in-region): session restore + today | 720 ms | 11 ms |
| Check-in / check-out (same simulation) | 720 ms | 11 ms |
| Sign-in (password hashing dominates) | 920 ms | 213 ms |

After staging is up, compare for real, read-only:
`node server/scripts/perf/compareBackends.mjs https://api.zorxindia.online https://api-staging.zorxindia.online`.
Optionally set `PERF_TOKEN_1` / `PERF_TOKEN_2` to access tokens for authenticated read-only calls.

### Cut-over facts
- **Users stay signed in:** the API domain, the cookie, the database sessions and `JWT_SECRET` are all unchanged.
- **Downtime: near zero, not guaranteed zero.**
  - While the Hostinger record change spreads (TTL 300 s, about 5 minutes), some users still reach Render and some reach Vercel. Both serve the same database, so both work.
  - The one risk is the few seconds to minutes Vercel needs to issue the `api.zorxindia.online` certificate after the record points to it. Requests arriving at Vercel in that window can fail TLS.
  - Mitigation: switch at a quiet hour, and roll back by restoring the old record if the certificate does not appear.
- **Rollback URL:** Render's own `*.onrender.com` address (Render dashboard) stays working throughout, and the old Hostinger `api` record can be restored at any time.

## 13. Staging results (14 Dec 2026)

**Staging setup:**
- Vercel team ZORX (Pro). The API project `zorx-hrms-api` runs at `https://api-staging.zorxindia.online`: Mumbai `bom1`, Fluid compute, `DEPLOYMENT_ROLE=staging`.
- The website project `zorx-hrms-web-staging` runs at `https://staging.zorxindia.online`.
- Both are CLI-deployed (no Git link) and behind a firewall rule allowing only the office network.
- Database `zorx_ms_staging`, user `hrms-staging` (`readWrite@zorx_ms_staging` only; verified that `zorx_ms` reads and writes are refused).

**Results:**
- **Browser suite against the deployed stack: 27/27 passed.**
- **Extra checks, all passed:** concurrent check-ins (12 → exactly 1), mobile check-in, IST date keys, 4 MB upload and byte-exact download, 4 MB + 1 refused with the app message, 4.8 MB refused by the platform (413), multipart overhead 304 bytes, cross-employee download 403, staging token rejected by production.
- **Latency measured from the office:**
  - Vercel staging: `/health` 55–67 ms; authenticated database calls 58–75 ms median, of which 6–19 ms is server time.
  - Render production: `/health` 255–269 ms median (network only; database-backed calls on production cannot be measured without a production sign-in).

**Finding: the free M0 cluster is the capacity limit and is SHARED with production.**
- **Throughput:** the API sustained about 13–15 requests/s; latency grew with concurrency (10 concurrent: 0.44 s median; 80 concurrent: 5.2 s). That matches M0's limit of 100 operations per second.
- **Connections:** bursts of 150 concurrent requests made Vercel start many instances. Each held database sockets (pool plus replica-set monitoring). The cluster reached **432/500 connections** and refused new TLS handshakes; staging returned 500s. It took about 11 minutes to drain back to normal.
- **Production impact:** the live Render API and the cluster stayed up and answered every probe (~40 ms). But a cluster at 500 connections would also refuse the production backend.

**Before cut-over:**
1. Move staging to its **own free M0** (a separate Atlas project), so staging tests can never use production's connection budget.
2. Protect production's budget on Vercel:
   - a per-IP rate-limit rule in the Vercel Firewall (check Pro pricing first);
   - fewer sockets per instance (driver `serverMonitoringMode: 'poll'`), tested on the separate staging cluster;
   - or an Atlas tier with more headroom (paid; needs approval).
3. Real staff traffic is far below these levels: ~19 users, polling once a minute, ≤10 concurrent at the morning peak, which measured fast. The risk is bursts (bots, scripts, retries), not normal use.
