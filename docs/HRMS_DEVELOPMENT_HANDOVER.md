# ZORX HRMS: development handover

Last updated **14 Dec 2026 (evening)**. No credentials are recorded here. They live only in `server/.env` (production) and `~/.zorx-staging.env` (staging) on the owner's machine.

## Production status (14 Dec 2026, evening)

- **`main` on production:** `8b8b73f`, which contains the storage, performance and payroll/attendance releases.
  - Merged with merge commits: storage `400e924`, then performance `1fc3400`, then the feature `8b8b73f`.
  - Render and Vercel deploy automatically from `main`.
  - Pre-deploy backup: `~/Documents/zorx-backups/zorx_ms-20261214-1859-predeploy`.
- **Read-only checks:**
  - API health 200; preflight `max-age: 7200`.
  - Every payroll, attendance and payslip endpoint returns 401 without sign-in.
  - Indexes built: `one_payslip_per_employee_month`, `one_payroll_per_employee_month`, `period_1_status_1`, `period_1_createdAt_-1`.
  - 0 GridFS files and 0 payroll records yet.
- **Next release, prepared and pending a push to `main`:** branch `fix/approved-attendance-policy`. Check-in after 13:30 = **HALF_DAY** (never absent), as approved.

### Approved attendance policy (owner approval 14 Dec 2026, effective **15 Dec 2026** IST)

**Check-in:**

| Time | Result |
|---|---|
| ≤ 09:35 | Normal |
| 09:36–11:00 | LATE |
| 11:01–13:30 | HALF_DAY |
| After 13:30 | HALF_DAY |

**Check-out (regular employees):**

| Time | Result |
|---|---|
| Before 17:00 | HALF_DAY |
| 17:00–17:59 | EARLY_CHECKOUT (day = LATE) |
| ≥ 18:00 | Normal |

**Shijin P** (`_id 6aabba950573c80dc46eb6bc`):

| Time | Result |
|---|---|
| Before 17:00 | HALF_DAY |
| 17:00–17:19 | EARLY_CHECKOUT |
| ≥ 17:20 | Normal |

His check-in and overtime rules are unchanged.

**Calculations:** late minutes count from 09:35 (09:36 = 1, 09:45 = 10, 10:00 = 25). Early check-out minutes count against the employee's approved check-out time. No deductions, no offset against overtime, and nothing is recalculated historically.

### Activation (in the app, after the fix is deployed and before 09:00 IST on 15 Dec)

1. **Super Admin → Office Settings → Attendance Rules.**
   - Check the values: 09:35 / 11:00 / 13:30 / 17:00, "Early check-out", "From 09:35".
   - Set Effective from = **2026-12-15**, tick **Enable these rules**, then Save.
   - This is audited (`ATTENDANCE_POLICY_CHANGED`).
2. **HR or Super Admin → Employees → Shijin P → Approved check-out time.**
   - Enter **17:20**, from **2026-12-15**, with the note "Approved by management, 14 Dec 2026", then Add.
   - This is audited (`EMPLOYEE_CHECKOUT_OVERRIDE_SET`).
3. **Read-only check afterwards:** `officesettings.attendancePolicy.enabled = true` with `effectiveFrom 2026-12-15`, and Shijin P has a `checkoutOverrides` entry 17:20 / 2026-12-15.

### Manual HR tasks

- **Mohammed Ihsan's November 2026 payslip:** it was uploaded at 13:32 UTC under the old build, so the file was lost when the server was replaced.
  - The record is kept.
  - HR goes to Payroll & Payslips → **Upload PDF**, chooses Mohammed Ihsan and November 2026, selects the original PDF, then **Replace**.
  - Afterwards the record shows `storage: gridfs`.
- **Profile pictures:** 8 are lost and show initials until HR uploads replacements; 5 bundled ones are unchanged.
  - New uploads go to Cloudinary, or are refused with a clear message if Cloudinary isn't configured.
  - Cloudinary configuration can't be verified without the Render dashboard; the first HR upload confirms it.

## Accounts and employee eligibility (14 Dec 2026, late evening)

**Production changes (authorized, done with backups in `~/Documents/zorx-backups/account-cleanup-20261214/`; no password hashes or tokens saved):**
- **Dev Admin** (user `6aabb564e99e338e70bad163`, employee `6aabb564e99e338e70bad165`, ADMIN, ZX0002) was permanently removed.
  - Removed: the account, its employee profile and 75 of its own notifications. It had no sessions.
  - Kept: the 1 announcement it created and its audit entries, which now show "System" as author.
  - Audit action: `ACCOUNT_DELETED`.
- **Shamila Sherin K.P** (employee `6aabba940573c80dc46eb6ae`) was deactivated with reason RESIGNED.
  - Her account is INACTIVE and all her sessions are revoked.
  - Audit action: `EMPLOYEE_DEACTIVATED`. Her history is unchanged.
- **Mohammed Ihsan's November 2026 test payslip** was deleted earlier, audited as `PAYSLIP_DELETED`. His December 2026 payslip was kept, pending a decision.

**Accounts now:** 18 in total.
- **Administrative-only (SUPER_ADMIN), excluded from every employee operation:** Ihsan SuperAdmin, Ajzal, Sameel, Salman.
- **Active eligible employees:** 12, including Safna (ADMIN = HR, who is an employee).
- **Inactive:** 2, Arun and Shamila.
- **Note:** "Ajmal" (Mohammed Ajmal M) is ACTIVE in production, not deactivated as the brief assumed. He was left unchanged; the owner needs to decide.

**Eligibility rule:** `server/src/services/employeeEligibility.js` is the only definition. An employee is eligible when the profile is ACTIVE and the account is ACTIVE and not SUPER_ADMIN. It is used by:
- the employee pickers (`GET /api/employees?eligible=true`)
- the dashboard totals and absent count
- the admin attendance list, totals and CSV
- the attendance calendar report
- payroll: list, prepare, Excel matching (EXCLUDED rows get a clear error), row choice, re-map, publish
- manual payslip upload
- leave management
- task assignment

Employees Management still lists inactive employees (All / Active / Inactive) with a Resigned badge, and never lists admins. Deactivation accepts an optional reason (`RESIGNED`, `TERMINATED` or `OTHER`), which is cleared on reactivation.

## HR signature on payslips, 17 Dec 2026: branch `feature/hr-signature` (not deployed)

A reviewer's OWN handwritten signature, added only to payslips that this same person reviews and explicitly chooses to sign.

- **Storage:** collection `staffsignatures` (model `StaffSignature`), one per login account (unique index `one_signature_per_user`): transparent PNG ≤ 150 KB, name and designation printed under it, `version` bumped on replacement. Counts against the 400 MB storage guard. Not in Git, not in the frontend bundle, no public URL.
- **Owner-only API** (`/api/payroll/signature/me`, back office only; there is no route to anyone else's): `GET` details, `GET /image` (own preview, `no-store`), `PUT` multipart upload (PNG/WebP with transparency only, 1 MB max), `DELETE`. Audit actions `SIGNATURE_UPLOADED`, `SIGNATURE_REPLACED`, `SIGNATURE_REMOVED`.
- **Review:** `POST /payroll/:id/review` takes `applySignature: true` (UI: a separate tick box under the verification tick box, never pre-ticked, enabled only after verifying). Stores `review.signature` (signature id + version, name, title, time). Any edit, re-map or correction resets the review and the signature. Another admin can never apply someone else's signature.
- **Publish:** embeds the reviewer's signature (bottom-right: signature, name, "<title> | Authorized Signatory", "Verified & Approved <review time IST>"). If the reviewer replaced or removed their signature after reviewing, publishing that record is refused until it is reviewed again. Published PDFs keep their embedded signature; revisions record `signedByName`, `signedByTitle`, `signedAt`. The approval box still says "not a digital signature".
- **PDF:** `simplePdf.js` gained transparent images (RGB + alpha soft mask). One A4 page with the maximum 10+10 lines; about 30–50 KB with a signature.
- **Safna's signature:** prepared from her photo (paper removed, blue ink kept, cropped, 229 × 271 px, 38 KB) and kept only at `~/Documents/zorx-backups/signatures/safna-hr-signature.png` on the developer machine (owner-only permissions). NOT uploaded to production: Safna uploads it herself from her account (Payroll & Payslips → "Add my signature"), which is her authorization.
- **Tests:** `server/tests/hrSignature.test.js` 9/9; full server suite 851/851; client 181/181, lint clean, build OK; browser `e2e/signature.mjs` 4/4 and `e2e/excel-payroll.mjs` 7/7 (synthetic drawn signature only).

## Christmas & New Year theme, 16 Dec 2026: branch `feature/seasonal-themes` (deployed 16 Dec, `main` 4136aee)

Frontend only (no backend, database or API change). Temporary; switches itself on and off by date.

- **Schedule** (`client/src/features/seasonal/seasonalSchedule.js`, the one rule): Christmas 16–30 Dec 2026, New Year's Eve 31 Dec, New Year 1 Jan 2027, normal theme from 2 Jan 2027 forever. Dates are the viewer's local dates: Asia/Dubai for the two UAE-office employees (same Employee ids as `server/src/config/employeeTimeZones.js`, mirrored because the sign-in payload has no time zone), Asia/Kolkata for everyone else, including admins and the login page.
- **Switching:** `SeasonalThemeProvider` (in `main.jsx`) re-checks at local midnight and whenever the tab becomes visible again, and sets `data-season` on `<html>`; `seasonal.css` styles hang off that attribute only.
- **Where it shows:** employee, HR and Super Admin dashboards (desktop and phone), the login page, the sidebar logo (Santa hat), sidebar and bottom-nav active items, primary buttons (thin gold ring). Other pages get only the nav/button accents. Attendance status colours, payslip PDFs, reports and exports are untouched.
- **Controls:** the greeting card's X turns all festive effects off for that browser (`localStorage` key `zorx_seasonal_effects_off`, a display preference only); a "Show festive theme" pill turns them back on. The 1 Jan confetti plays once per browser that day (`zorx_newyear_celebrated_<date>`).
- **Performance:** CSS animations and inline SVG only, no new dependency, no extra requests. Animations pause in hidden tabs, are off under `prefers-reduced-motion`, and snow/fireworks are hidden on low-power devices or with Data Saver. Main bundle +4.3 KB gzip JS, +1.2 KB gzip CSS.
- **Previews (dev/preview builds only, ignored in production):** `?season=christmas|newYearsEve|newYear|none` or `?seasonDate=YYYY-MM-DD`. Browser checks: `e2e/seasonal.mjs` (needs a `vite build --mode preview` bundle).
- **Tests:** `seasonalSchedule.test.js` 8/8 (date boundaries, India/Dubai midnights, countdown target); client 181/181, lint clean, build OK; `e2e/seasonal.mjs` 32/32 (desktop and phone, login and dashboards, all four themes, CLS < 0.1, no horizontal overflow, effects off/on, celebration once, reduced motion, decorations never block clicks).
- **After 2 Jan 2027:** nothing to do; the code stays dormant. It can be removed in a later cleanup.

## Personal documents, 16 Dec 2026: branch `feature/personal-documents` (deployed 16 Dec, `main` 41a77c8)

Already existed and kept: employees upload their own documents (HR approves), private
GridFS storage (bucket `documents`), authenticated download (owner or HR/Super Admin).
Added for HR / Super Admin on Employee Details → **Personal Documents**:

- **Categories:** Aadhaar Card, PAN Card, Passport, Emirates ID, UAE Visa, Work Permit,
  Driving Licence, Educational/Experience Certificate, Appointment Letter, Employment
  Contract, Resignation Letter, Other Document (title required). Optional title, issue and
  expiry date, remarks. Stored on the existing `ProfileDocument` (new optional fields
  `category`, `title`, `issueDate`, `expiryDate`, `remarks`, `originalSizeBytes`); each
  category maps to an existing `documentType`, so older screens keep working. No new index.
- **Routes (back office only):** `GET/POST /api/documents/employee/:employeeId`,
  `PUT /api/documents/:id/file` (replace), `DELETE /api/documents/:id`,
  `GET /api/documents/storage` (sizes per employee, documents, payslips, photos, database
  usage vs the 400 MB guard). Payslips are excluded from replace/delete here.
- **Limits and optimisation (`services/documentOptimizer.js`):** originals up to 15 MB;
  stored file at most 2,000,000 bytes. JPG/PNG/WEBP scans: orientation, white background,
  fit within 2200 / 1800 / 1500 px, JPEG (mozjpeg) quality 85→60, first result ≤ 500 KB
  else best ≤ 2 MB, metadata removed, nothing cropped. **PDFs are stored unchanged** (text,
  vectors, pages and digital signatures intact); a PDF over 2 MB is refused with an
  explanation (signed PDFs: never altered). There is no PDF re-compression: it would need
  a PDF library or Ghostscript, which this stack does not have.
- **Replace:** new file stored first, record swapped only if it still points at the old
  file, then the old file removed; any failure keeps the current file. **Delete:**
  confirmation modal, removes the record then its file, audited
  (`PERSONAL_DOCUMENT_UPLOADED/REPLACED/DELETED`; descriptions use the title, never the
  file name or ID numbers). Administrative accounts cannot be given documents.
- **Employee view:** unchanged policy — employees see their own documents in Profile →
  Documents (including ones HR added) and nobody else's.
- **Backups:** `profiledocuments` plus `documents.files` / `documents.chunks` are ordinary
  collections in `zorx_ms`; a normal `mongodump` includes them.
- **Tests:** server `personalDocuments.test.js` 16/16; with documentStorage, payslips,
  payslipDelete, documentReadCompat, payroll (3 suites), profile photo, Cloudinary,
  RBAC and eligibility: 174/174. Client 173/173, lint clean, build OK. Browser
  `documents.mjs` 6/6, `flows.mjs` 27/27, `photo.mjs` 9/9 (on a fresh local stack).
- **Deploy:** backend and frontend together; no data migration. Rollback: redeploy the
  previous `main`; documents added meanwhile stay stored and remain downloadable (the old
  build lists and serves them; it just has no replace/delete buttons).

## Profile photos stored in MongoDB, 16 Dec 2026: branch `fix/photo-mongodb` (deployed 16 Dec, `main` c574e0e)

Why: production uploads failed with 503 "Profile picture storage is not configured" because
Render has no Cloudinary variables. New photos no longer need Cloudinary.

- **Storage:** collection `profilephotos`, one document per employee (unique index
  `one_photo_per_employee`): WebP binary, `sizeBytes` ≤ 50 000, `width`/`height` ≤ 512,
  `version`. Replacing overwrites the document in place (atomic upsert, `$inc` version), so
  the collection never grows. The employee record keeps only
  `profileImage = /api/employees/<id>/photo?v=<version>`; no binary in list responses.
- **Processing (server, `services/profilePhotoService.js`, sharp 0.35):** real image check
  (JPG/PNG/WEBP, no animation, ≤ 40 MP) → EXIF orientation → fit within 512 × 512 (never
  enlarged) → WebP, quality 90 down to 46, then 448/384/320 px if needed → first result
  ≤ 45 KB, else ≤ 50 KB, else 422 and the current photo stays. All metadata dropped.
  Upload limit for the original file is 10 MB (the browser already sends a ≤ 1024 px JPEG).
- **Delivery:** `GET /api/employees/:id/photo`: HR/Super Admin any, an employee only their
  own (others get 404, anonymous 401); `Cache-Control: private, no-store`, nosniff. The
  client (`client/src/services/privatePhotos.js`) loads it with the session header and keeps
  in-memory object URLs per version; cleared on logout and account switch.
- **Kept:** the 5 bundled photos, initials fallback, the 400 MB storage guard (photos count
  toward it), audit entry `EMPLOYEE_PROFILE_PICTURE_UPDATED`. An older own Cloudinary or
  disk photo is removed best-effort after a replacement; shared or bundled images never.
- **Sizes measured (local):** bundled real photos 57 KB–1.6 MB → 15–34 KB WebP at ≤ 512 px,
  about 30 ms each. Browser test: 6.6 MB phone photo → 284 KB upload → 41.5 KB stored.
  Database impact: at most 50 KB × 19 ≈ 950 KB plus index overhead.
- **Backups:** `profilephotos` is an ordinary collection, so a normal `mongodump` of
  `zorx_ms` includes it.
- **Tests:** server `profilePhotoStorage.test.js` 14/14 and `cloudinary.test.js` 13/13
  (the old disk/Cloudinary upload tests were replaced); related auth/RBAC/employee suites
  84/84; client 173/173, lint clean, build OK; browser `photo.mjs` 9/9, `flows.mjs` 27/27.
- **Security branch note:** its report-only CSP already allows `img-src blob:`, which these
  object URLs need. Merging it later touches `employeeController.js` near this code.
- **Deploy:** backend (Render) and frontend (Vercel) together. Rollback: redeploy the
  previous `main` on both; photos uploaded meanwhile would show initials on the old build
  but stay in the database.

## Profile photos, 16 Dec 2026: branch `fix/profile-photos` (deployed 16 Dec, `main` d66c21b)

**Root cause (read-only production inventory):**
- **5 photos work:** they are bundled with the website (`client/public/profiles`): Mishab, Ajmal, Nahida, Neethu, Shijin.
- **8 point to files that no longer exist:** they were saved on Render's temporary disk before the Cloudinary release, and the files are gone (404): Arun, Aysha Hiba, Goutham, Krishna Kumar, Mohammed Ihsan, Safna, Shamila, Vinaya.
- **6 never had a photo:** Rifan, Nidal and the 4 Super Admins.
- **0 photos were ever uploaded to Cloudinary.** The Cloudinary folder holds only 1×1 test images from staging.

**Why nobody re-uploaded:**
- Employee Details showed "Change Photo" only on mouse hover, so it was invisible on phones.
- Phone photos (3–6 MB) exceed the server's 2 MB limit, so uploads from phones were refused.
- The employee list kept showing initials after an upload until its in-memory copy expired.

**Fix:**
- A visible photo button opens a dialog with the current and new photo, Select, Save (with progress) and Cancel.
- Photos are shrunk in the browser to at most 1024 px JPEG, which also removes location data. The server's checks are unchanged.
- The list, dashboards and profile caches are cleared only after the server confirms the upload.
- The Employees page photo tile retries when a photo changes.

**Tests:**
- Client: 172 pass.
- Server photo and Cloudinary tests: 27/27.
- Browser: `e2e/photo.mjs` 8/8 and `flows.mjs` 27/27.
- A real Cloudinary round trip in the `zorx_hrms_staging` folder worked; the test image was deleted.

**Recoverable:** `client/public/profiles` also has `shamila.png` and `ihsan.jpeg`. They are not linked because the production records point to the lost Render files. Linking them needs HR to confirm who each photo shows (`ihsan.jpeg` could be the employee Mohammed Ihsan or the Ihsan SuperAdmin account).

**HR re-upload needed:** Arun, Aysha Hiba, Goutham Krishna, Krishna Kumar, Mohammed Ihsan, Safna, Shamila Sherin K.P and Vinaya A. Arun and Shamila are inactive, so their photos are optional.

**Cloudinary:** the credentials in the local `.env` are valid (Free plan, 1.3 % used). The Render setting is confirmed only by the startup log line `[images] Cloudinary (cloud …)` or by the first real upload.

## Production data change, 16 Dec 2026: all payroll data cleared

HR accidentally imported **November 2026** salaries under **December 2026**. On the owner's instruction ("no payrolls for now"), every payroll record was removed from production. No code changed.

- **Removed (all period 2026-12):**
  - 13 payroll records: 12 drafts and 1 published.
  - 2 Excel imports: `payrolfrmat.xlsx` and `PAYROL STATEMENT-NOV26.xlsx`.
  - 2 payslips, including Mohammed Ihsan's December test payslip, together with their 2 GridFS PDFs.
  - 2 `PAYSLIP_PUBLISHED` notifications.
- **Result:** payroll entries, payroll imports, payslips, GridFS files and those notifications all count **0**.
- **Untouched:** employees, attendance, leave and salary settings.
- **Audit:** one `PAYROLL_DATA_CLEARED` audit entry.
- **Backup:** `~/Documents/zorx-backups/payroll-cleanup-20261216/` on the owner's Mac. It holds EJSON of every removed document, including the PDF chunks, so it can be fully restored.
- **Next step for HR:** re-import the November Excel with **November 2026** selected.
  - Format BANK ACC as Text in Excel.
  - Shamila's row will show as Excluded, because she is inactive.

## Deployed 14 Dec 2026 (night): `main` 704d74f

- **Employee eligibility rule:** `fix/employee-eligibility`, merged and live.
- **Nidal's Dubai display time:** `config/nidal-dubai-time`, merged and live.
- **New employee NIDAL ALI NAJEEB:** employee `6b20078451cae0be11eaf4ac`, user `6b20078451cae0be11eaf4aa`, EMPLOYEE, ACTIVE. He must change his password at first sign-in.
  - Designation: Video Editor. Employee code: blank.
  - Copied from Rifan: schedule 11:30–19:30 IST (10:00–18:00 Dubai), 420 min daily target, overtime cut-off 20:30 IST, the Dubai Emarat Atrium attendance site (200 m), and Dubai display time.
  - Not copied: Rifan's onsite-work permission and his leave-start exception (owner to decide).
  - Joining date 14 Dec 2026 is a placeholder; HR to confirm.
  - HR to fill in department, contact details, salary and bank details.
- **Owner decisions pending:**
  - Mohammed Ajmal M is still active. Keep him active?
  - ~~Delete Mohammed Ihsan's December 2026 test payslip?~~ Done 16 Dec (all payroll cleared).
  - Give Nidal onsite work?
- **Super Admin:** turn on the attendance rules (effective 2026-12-15).
- **HR:** add Shijin P's 17:20 check-out time.

## Architecture (keep unchanged)

| Part | Where | Notes |
|---|---|---|
| Frontend | Vercel Pro, team **ZORX**, project `zorxindia.hrms` | https://www.zorxindia.online |
| Backend | Render US, Express (`server/src/server.js`) | https://api.zorxindia.online/api. Free tier: sleeps, restarts on wake, **no persistent disk**. |
| Database | Atlas **M0** `Cluster0` (Mumbai), database `zorx_ms` | The 512 MB limit is shared by every database on the cluster. |
| Files | GridFS for documents and payslips; Cloudinary for profile pictures | Hostinger is the DNS provider. |

About 19 employees. Added subscription cost: **$0**.

## Live production (verified read-only, 14 Dec 2026)

- **Version:** both the backend (`/api/version`) and the frontend (Vercel deployment of 23 Nov) run `main` **`a0c752d`**.
- **Files:**
  - 0 documents and 0 payslips (`profiledocuments`).
  - There is no GridFS bucket yet.
  - 8 profile pictures are already lost: their URLs point to the old Render disk and return 404, so the app shows initials.
  - 5 profile pictures are bundled with the frontend.
- **Cluster0 usage: 162.4 MB.**
  - `sample_mflix` (Atlas sample dataset): 153.8 MB
  - `halima`, probably another app: 3.7 MB
  - `zorx_ms`: 2.8 MB
  - `zorx_ms_staging`, old: 2.1 MB
  - Nothing was deleted. Whether `sample_mflix` is unused can't be proven: the `top` command is not authorized on M0.
- **Shijin P:** exactly one employee record, `_id 6aabba950573c80dc46eb6bc`. His `employeeCode` is empty, so he is identified by `_id`. His approved check-out override is **not** configured yet (see Pending).
- **Backup:** a read-only `mongodump` of `zorx_ms` is at `~/Documents/zorx-backups/zorx_ms-20261214-1606` (gzip, 264 KB).
  - It was restored into a throwaway `mongod`: 22 collections, 1970 documents, 0 failed.
  - Two collections differ by +1 live document (audit log and notifications): normal activity after the dump.
  - **Take a fresh backup before any deploy.**

## Branches (nothing merged to `main`, nothing deployed)

| Merge order | Branch | Head | Base | PR body | Checklist |
|---|---|---|---|---|---|
| 1 | `fix/gridfs-storage` | `67766e9` | `main` | `docs/STORAGE_PR_BODY.md` | `docs/STORAGE_DEPLOYMENT_CHECKLIST.md` |
| 2 | `perf/render-optimization` | `6cdc4e0` | `main` | `docs/PERFORMANCE_PR_BODY.md` | `docs/PERFORMANCE_DEPLOYMENT_CHECKLIST.md` |
| 3 | `feature/payroll-attendance-updates` | see `git log` | merge of 1 + 2 (`dad871c`) | section below | section below |

- **Merge method:** always **"Create a merge commit"**, never squash. Storage commit `a0b15c8` (GridFS read support) is the backend rollback floor.
- **Opening PRs:** `gh` is not installed. Open each from https://github.com/zorxindia-code/zorx-india-HRMS/compare/main...BRANCH?expand=1 and paste the body file.
- **Preserve:** the Vercel backend migration is **paused**. Keep `infra/vercel-backend-migration` and `infra/vercel-migration-integration` for cherry-picks only, and never merge them.
- **Local-only branch:** `local/integration-check` is stale and was never pushed; ignore it.

### Feature branch commits (on top of `dad871c`)

| Commit | Content |
|---|---|
| `9a7e555` | Central attendance policy (inactive until approved), personal check-out overrides, calendar details and monthly totals |
| `b39598c` | Admin attendance: server-side filters, pagination (10/20/50), totals for all matches, CSV export |
| `9401edf` | Payroll: drafts, publish, revisions, single-page PDF payslip (no new dependency) |
| `4a3d8f7` | UI: payroll, payslip filters, attendance-rule and check-out settings; Salary tab consolidated |
| `a6d9fd4` | Labels always linked to their fields; payroll editor layout; E2E for payroll and attendance |
| `dde93e6` | Excel payroll import, validation, matching, retry-safe publishing, new payslip layout |
| (next) | Docs: this handover and the sample payslip |

## Feature: attendance rules (inactive until a Super Admin enables them)

Code: `server/src/services/attendancePolicyService.js`. Settings: **Office Settings → Attendance Rules**, editable by Super Admin only. The effective date must be today or later, and recorded days are never reclassified.

**Check-in (IST, minute precision):**

| Time | Result |
|---|---|
| Up to 09:35 | On time |
| 09:36–11:00 | LATE |
| 11:01–13:30 | HALF_DAY |
| After 13:30 | **Pending decision:** the original rule applies (LATE, then half day if under 4 h worked) |

**Check-out, against the employee's scheduled check-out:**

| Time | Result |
|---|---|
| Before 17:00 | HALF_DAY |
| Exactly 17:00 | **Pending decision.** Setting is "Early check-out" by default (proposal); it can be set to "Half day". |
| 17:01 up to the scheduled time | EARLY_CHECKOUT, so the day is LATE, with the early minutes recorded |
| At or after the scheduled time | Normal |

**How the results combine:**
- Half day takes priority over late.
- A normal check-out never erases a late or half-day arrival.
- Late-arrival and early-checkout flags are stored separately.

**Late minutes:** counted from **09:35**, the end of the grace period, which matches today's behaviour. **Pending decision:** whether to count from 09:30 before any salary use; there is a setting for it.

**Unchanged:** overtime rules, leave, holidays, weekly off, WFH and onsite work, and incomplete-day handling.

**Personal check-out (Shijin P):** set it on **Employee page → Approved check-out time** (HR or Super Admin).
- Value: time `17:20`, starting today or later, with an approval note.
- It is effective-dated and audited.
- It is used **only** for early-checkout classification, never for overtime.

## Feature: attendance screens

- **Attendance Report calendar** (the only source for attendance figures):
  - Colours: present green, late amber, half day orange, absent red, leave blue family, holiday purple, weekly off grey. Incomplete days have a dashed border.
  - Clicking a day shows check-in/out, worked time, late and early minutes, leave, overtime and the policy that applied.
  - Monthly totals include worked time, late time, early check-out time, lost time (late + early, never offset by overtime) and overtime.
- **Admin Attendance:**
  - Filters: today, specific date, month, all time, employee search, status, mode, clear.
  - Pagination is server-side: 10/20/50 per page, stable sort by date then id.
  - Totals cover all matching records, and the CSV export (`/api/attendance/export`) uses the same filters.

## Feature: payroll (Payroll & Payslips → Monthly payroll)

- **Who:** Super Admin and HR (ADMIN) only. Every response is `private, no-store`.
- **Workflow:** choose the month → "Prepare drafts" → Edit each draft → Preview → select → Publish (confirmation required) → Correct if needed.
  - **Edit** covers earnings and deductions lines, payable days, payment status and date, and a note.
  - **Preview** is a PDF that is not stored.
  - **Correct** creates an audited revision; the employee keeps the old payslip until the correction is published.
- **Values:** HR enters every amount; the app only adds them up, storing whole paise. No tax or formula is invented. "Payable days" is HR input.
  - Attendance figures (working, present, late, half days, absent, leave, LOP days, overtime) come from the Attendance Report service and are **frozen at publish**.
- **Storage:** the PDF goes to GridFS as the employee's single `PAYSLIP` record for the month (unique index unchanged).
  - A revision replaces the file. Earlier files stay in GridFS for audit (`PayrollEntry.revisions[].fileId`).
  - The employee gets an in-app notification (`PAYSLIP_PUBLISHED`).
- **PDF:** about 13 KB, A4, one page, selectable Helvetica text, and the ZORX logo (`server/assets/zorx-logo-payslip.jpg`).
  - Generated by `server/src/services/pdf/simplePdf.js`; no new dependency.
  - Sample with synthetic data: `docs/samples/sample-payslip-synthetic.pdf` and `.png`.
- **Employees:** they see only their own payslips, filter by year and month, and can preview or download.
- **Salary Report:** the tab is removed. It contained only check-in/out and overtime, which are now in the Attendance Report and the attendance export. The `/api/reports/salary` endpoint is kept for compatibility.

## Feature: Excel payroll → PDF payslips (Payroll & Payslips → Monthly payroll → Import payroll Excel)

- **Format:** HR's existing sheet, unchanged: `SL NO., NAME, BASIC SALARY, W.D, LEAVE, NP, GROSS SALARY, OT(hour), OT ALLOWANCE, PUNCHING FINE, OTHER FINE, TOTAL DEDUCTION, NET SALARY, BANK NAME, BANK ACC, IFSC CODE, BRANCH`.
  - An optional `EMPLOYEE CODE` column is supported.
  - The template download uses this order.
  - The header row is found below title rows; totals rows are skipped.
  - Column names are matched ignoring case, spaces and punctuation.
- **Reader:** `server/src/utils/xlsx.js`, in-repo, no dependency.
  - Values are read as stored text, so `00123…` keeps its leading zeros.
  - Formula results are used; formulas saved without a result are reported.
  - Size-bounded.
- **Matching:** each row resolves to ONE employee, by `EMPLOYEE CODE` if present, otherwise by full name (case, spaces and dots ignored).
  - Several matches = AMBIGUOUS; none = UNMATCHED. Neither is ever guessed: HR picks the employee in the import table.
  - Duplicate rows for one employee are flagged and get no draft.
  - A month already published is refused for that row; use **Correct**, and the next import revises it.
- **Validation:** flagged, **never corrected**. Errors block publishing.
  - Rules for this format: TOTAL DEDUCTION = PUNCHING FINE + OTHER FINE, and NET = GROSS + OT ALLOWANCE − TOTAL DEDUCTION.
  - Also checked: missing, text or negative amounts; more than 2 decimals (warning); a bank number lost to scientific notation; IFSC shape (warning).
  - BASIC SALARY is reference only and never added. NP is kept exactly as written; its label stays "NP" until HR confirms its meaning.
- **Bank account:** only `XXXX…1234` and the last 4 digits are stored. The full number is never persisted or printed.
- **Publishing (retry-safe):**
  - Sequence: claim → PDF → GridFS → the employee's one `PAYSLIP` record → PUBLISHED → notification.
  - Any failure restores the employee's previous file (for example an uploaded PDF) and returns the entry to DRAFT with `lastPublishError`.
  - Publishing again reports "already published".
  - Published PDFs are stored once and never regenerated on download.
- **PDF:** about 13 KB, one A4 page, brand colours, logo.
  - Sections: employee, attendance (W.D, leave, NP, OT hours), earnings and deductions, net, bank (masked), approval, private and confidential.
  - Approval shows the prepared-by HR user, the actual publisher, and the date/time in IST, marked "Approved electronically… (not a digital signature)". No signature image is configured.
  - Samples (synthetic): `docs/samples/sample-excel-payslip-synthetic.pdf` and `.png`.
- **Employees:** they see only their own payslips, with net salary, published date and publisher, preview and download. Responses are `no-store`.

## Feature: mandatory payroll review (before any payslip is published)

- **NP = Net Present.** It is labelled "Net Present (NP)" in the import, review table, editor and PDF.
- **Review states:** Pending Review, Requires Correction, Reviewed (with notes or an approved adjustment), Ready to Publish, Published, Failed (last publish failed).
  - Extraction never marks a record reviewed.
- **The review rule, enforced on the server:** `POST /api/payroll/:id/review` needs the explicit confirmation ("I have verified the employee mapping, attendance details and salary information.") and the current `version`.
  - Every save bumps `version` and resets the review.
  - Publishing atomically claims only the exact reviewed version, so a concurrent edit can never publish an unreviewed version.
  - A stale editor (old `version` in PATCH) is refused.
- **Totals mismatch:** HR either corrects it, or approves it as an **adjustment with a reason**. The adjustment is audited (`PAYROLL_ADJUSTMENT_APPROVED`) and stored in the revision history. Missing or invalid values cannot be adjusted.
- **Original values:** `excelOriginal` and `bankOriginal` keep exactly what was extracted. The editor shows "Imported: …" next to any corrected value.
- **Wrong match:** `POST /api/payroll/:id/remap` moves a first draft to another employee. The review starts again and the move is audited.
- **Edit modal:** mapping, every field, automatic totals (can be switched off for manual correction), and the adjustment reason. Buttons: Cancel, Save Draft, Save & Mark as Reviewed, Preview Payslip (saves first).
- **Review table:** every column in the spec, scrolling horizontally. Summary: employees, imported, requires correction, pending, reviewed, published, total net.
  - Publish is disabled when the selection includes an unreviewed or invalid record.
  - The final confirmation shows the month, selected, reviewed, invalid/pending and total net, then asks "Have you verified…".
- **PDF:**
  - The draft preview carries a DRAFT watermark, "not issued" and "Approved on: Not approved (draft)".
  - The final PDF has no watermark and shows Prepared by, Reviewed by, Published by, and the approval date and time.
  - Samples: `docs/samples/sample-excel-payslip-synthetic.pdf` and `…-DRAFT-preview-synthetic.pdf`.

## Tests (14 Dec 2026, feature branch)

| | Result |
|---|---|
| Server, full run | **797/797** (56 suites, latest run) |
| Server, focused | `payrollImport` 15/15, `payroll` 9/9, `payslips`, `documentStorage` |
| Client | **168/168**, ESLint clean, production build OK |
| Browser E2E | **51/51**: `cache-session` 10, `flows` 27, `payroll-attendance` 7, `excel-payroll` 7, on two local Render-entry backends sharing one replica set |

New server suites:
- `attendancePolicy`: boundary table for a normal employee and a 17:20 override, real punches, totals
- `adminAttendanceList`
- `payroll`: permissions, sums, one-page PDF, bulk publish, isolation, revisions, restart persistence, races

**Known intermittent test failure** (seen in 3 of 5 full runs; the affected suites always pass alone).
- **Latest evidence (14 Dec):** `MongoNetworkTimeoutError: connection <monitor> … timed out`, followed by `PoolClearedOnNetworkError`. The test's own in-memory `mongod` stopped answering for over 10 s, and one suite took 128 s.
- **Host state at the time:** swap activity on the machine. No orphaned test databases were found.
- **Conclusion:** a test-environment problem, not application logic.

Earlier observations:
- **Symptoms:** a few sign-ins return no data and existing routes answer 404 in one or two consecutive suites (`defaultWfh`, `persistentSession`, `onsiteWork`; earlier `sickLeaveEligibility`).
- **Interpretation:** the test's in-memory database briefly returning no data. It is not reproducible as an authentication defect.
- **Still open:** the root cause is not diagnosed.

## Deploy plan (needs owner approval at each step)

1. **Storage PR.** Follow `docs/STORAGE_DEPLOYMENT_CHECKLIST.md`: fresh backup, file inventory, capacity check, approval of the index `one_payslip_per_employee_month`.
2. **Performance PR.** Follow `docs/PERFORMANCE_DEPLOYMENT_CHECKLIST.md`.
3. **Feature PR**, opened after 1 and 2 are merged, so the diff shows only the feature commits.
   - **New collections and indexes** (built on startup; need approval): `payrollentries` with unique `one_payroll_per_employee_month` and `period_1_status_1`; `payrollimports` with `period_1_createdAt_-1`.
   - **New fields:** Attendance, Employee (`checkoutOverrides`) and OfficeSettings (`attendancePolicy`). They are additive; older builds ignore them.
   - **No behaviour change until enabled:** the attendance rules stay off until a Super Admin enables them with a date.
   - **Smoke tests:**
     - as HR, prepare a draft for one consenting employee, preview it, then delete nothing
     - check the Admin Attendance filters and the CSV export
     - check the Attendance Report calendar
   - **Never create test payroll for real employees in production.**
4. **Rollback.**
   - Backend: go back to the previous `main` merge commit, never below `a0b15c8`. Published payslips stay readable, because they are ordinary GridFS `PAYSLIP` records. Payroll entries and the new fields are ignored.
   - Frontend: Vercel Instant Rollback.

## Pending decisions and tasks

1. **Approvals needed:**
   - Is exactly 17:00 a half day or an early check-out?
   - What happens to arrivals after 13:30?
   - Are late minutes counted from 09:30 or 09:35?
   - The rules' effective date.
2. **After deploy:** HR sets Shijin P's 17:20 override (record `_id 6aabba950573c80dc46eb6bc`). It is effective from a date the owner chooses.
3. **Open the three PRs, in order;** owner approval is needed for merges and deploys.
4. **Measure one real payslip PDF's size** for capacity planning. Generated payslips are about 13 KB, so 19 × 12 ≈ 3 MB a year.
6. **HR to check the sample payslip** (`docs/samples/sample-excel-payslip-synthetic.pdf`) and try one real Excel export on a local or staging stack before the first live month. Never upload real salaries to production before deploy approval.
7. **HR re-uploads the 8 lost profile pictures** after the storage release.
8. **Optional, owner's call:** delete `sample_mflix` and the old `zorx_ms_staging` from Cluster0, which frees about 156 MB.
9. **Find the cause of the intermittent server-test failure** (see Tests).
10. **Later:** remove `API_RATE_LIMIT=20000` from the paused staging API project.
