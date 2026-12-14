# ZORX HRMS: development handover

Last updated **14 Dec 2026**. No credentials are recorded here: they live in the `server/.env` (production) and `~/.zorx-staging.env` (staging) files on the owner's machine.

## Architecture (keep unchanged)
- **Frontend**: Vercel Pro, team **ZORX**, project `zorxindia.hrms`, at https://www.zorxindia.online.
- **Backend**: Render, US region, at https://api.zorxindia.online/api.
  - Express, starting from `server/src/server.js`.
  - Free tier: the service sleeps and restarts on wake, and **has no persistent disk**.
- **Database**: Atlas **M0** `Cluster0` (Mumbai), database `zorx_ms`. The 512 MB limit is shared by every database on the cluster.
- **Other services**:
  - Cloudinary for profile pictures
  - Hostinger for DNS
- About 19 employees. Added subscription cost: **$0**.

## Live production (verified 14 Dec 2026)
- **Code:** both the backend (`/api/version`) and the frontend (Vercel deployment of 23 Nov) run `main` **`a0c752d`**.
- **Files:**
  - 0 documents or payslips.
  - Of 19 employees: 8 profile pictures already lost (old Render-disk URLs, now 404, shown as initials), 5 bundled frontend pictures, 6 with none.
- **Cluster0 usage:** 162.4 MB in total.
  - `sample_mflix` (Atlas sample dataset): 153.8 MB
  - `halima`: 3.7 MB
  - `zorx_ms`: 2.8 MB
  - an old `zorx_ms_staging` database: 2.1 MB

## Open pull requests (not merged, nothing deployed)
`gh` is not installed on this machine. Open each PR from GitHub's compare page and paste the body from the file named below.

| Order | Branch | Base | Head | Description file | Compare URL |
|---|---|---|---|---|---|
| **1st** | `fix/gridfs-storage` | `main` | `67766e9` | `docs/STORAGE_PR_BODY.md` | https://github.com/zorxindia-code/zorx-india-HRMS/compare/main...fix/gridfs-storage?expand=1 |
| **2nd** | `perf/render-optimization` | `main` | see `git log` | `docs/PERFORMANCE_PR_BODY.md` | https://github.com/zorxindia-code/zorx-india-HRMS/compare/main...perf/render-optimization?expand=1 |

- Merge both with **"Create a merge commit"**, never squash. Storage commit `a0b15c8` is the backend rollback floor and must stay reachable.
- The two branches merge cleanly together; this was checked with the local-only branch `local/integration-check`, which was never pushed.

### Storage branch commits
- `a0b15c8`: GridFS **read** compatibility. This is the rollback floor.
- `a7584ae`: GridFS **writes**, content validation, storage guard, profile-picture hardening.
- `67766e9`: PR description and checklist.

### Performance branch commits
- `77e676e`: fewer round trips: 2 h CORS preflight cache, account-cache seeding, parallel queries, page snapshots, polling pause.
- `2668e88`: desktop CLS fix, logo `srcset`, `minPoolSize`, change-stream account-cache invalidation, client cache race fixes, Render E2E suite.
- `8f8b88d`: change-stream heartbeat required for the 90 s cache TTL; PR body and checklist.
- Later commit: docs only (merge order, rollback targets, this handover).

## Test status
| | Result |
|---|---|
| Server, performance branch | 694/694 |
| Server, storage branch | 709/709 |
| Server, both combined | 726/726 (second full run) |
| Client | 168/168, ESLint clean, build OK |
| Browser E2E (combined, `e2e/`, two local backend instances) | 37/37 |

- **Intermittent failures:** occasionally a full server run has a few sign-in failures in one suite (`defaultWfh` and `persistentSession`, earlier `sickLeaveEligibility`). They pass alone and on re-run. The cause is not yet diagnosed and existed before this work.
- **Staging checks (Atlas M0, isolated `HRMS-Staging` cluster):**
  - change streams work, heartbeat about every 1.0 s
  - GridFS reads back byte-for-byte
  - `mongodump` → `mongorestore` of GridFS: 3/3 files identical

## Key decisions
- **No Vercel backend migration.** Paused, not cancelled. Keep the branches `infra/vercel-backend-migration` and `infra/vercel-migration-integration`, the Vercel projects `zorx-hrms-api` and `zorx-hrms-web-staging`, and the Atlas project `ZORX-HRMS-STAGING`. Use them only for cherry-picks, never merge them.
- **Account cache:** 90 s only while the change stream is live with a heartbeat in the last 5 s; otherwise 15 s. Deactivation, role changes and sign-out everywhere apply on the next request on any instance.
- **Client page snapshots:** memory only, per user, ticket-checked against logouts, account switches and writes. Never used for attendance, payroll or permissions.
- **Documents and payslips:** stored in GridFS with a 5 MB limit. Uploads stop at 400 MB of cluster usage (`STORAGE_UPLOAD_LIMIT_MB`).
- **Profile pictures:** Cloudinary only in production, set only through the upload endpoint.
- **Production database:** read-only checks only. No writes, no keep-alive traffic, no load testing.

## Pending
1. Open both PRs.
2. Get the owner's approval for:
   - merging and deploying, storage first
   - the new index `one_payslip_per_employee_month`
3. Follow `docs/STORAGE_DEPLOYMENT_CHECKLIST.md`, then `docs/PERFORMANCE_DEPLOYMENT_CHECKLIST.md`. These cover the backup, inventory, capacity check, smoke tests, live measurements and rollback.
4. Measure one real payslip PDF's size (capacity planning).
5. HR to re-upload the 8 lost profile pictures, once the storage release is live.
6. Optional, owner's call: delete `sample_mflix` and the old `zorx_ms_staging` from Cluster0 to free about 156 MB.
7. Later: remove `API_RATE_LIMIT=20000` from the paused staging API project.
