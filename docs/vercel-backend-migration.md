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
| Start-up housekeeping | collections, indexes, content-calendar migration | none. Indexes: `npm run db:indexes` |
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
   - Cloudflare: two **new** CNAME records, **DNS only**, to the targets Vercel shows. Existing records are not touched.
   - Deployment Protection: for the staging period, sign in to Vercel in the test browser, or exclude this project's previews.
2. Push the branch [you].
3. Check:
   - `curl -s https://api-staging.zorxindia.online/api/version` → `"platform":"vercel"`.
   - `curl -sI https://api-staging.zorxindia.online/health` → `server: Vercel`, no `cf-ray`.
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
4. Quiet hour. Note the current Cloudflare `api` record (type, target, proxied) for rollback.
5. API project → Domains: add `api.zorxindia.online`. In Cloudflare, point `api` to Vercel's target, **DNS only**.
6. Verify:
   - `/api/version` → `"platform":"vercel"`, and no `cf-ray` header.
   - Sign in on `www.zorxindia.online` (existing sessions continue), check in, upload and download a document.
7. Keep Render running for at least a week.

The frontend needs no change; `VITE_API_URL` stays `https://api.zorxindia.online/api`.

## 9. Rollback

- **DNS:** set the Cloudflare `api` record back to Render's target and proxy state. Render runs the same `main` against the same database. GridFS documents, sessions and rate-limit counters all live there, so everything stays available with no extra variables.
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
| Attendance (GPS, Wi-Fi, duplicate protection) | unchanged; Wi-Fi requires DNS-only |
| Start-up content-calendar migration | not run; already applied, idempotent |
| Upload size | 4 MB (was 5 MB), the same on Render |
| `PATCH /employees/me/profile` `profileImage` | ignored (security fix); pictures are changed by upload |
