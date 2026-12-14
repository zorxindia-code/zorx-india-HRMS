Keeps employee documents and payslips permanently in MongoDB GridFS instead of on the Render server's disk, which is wiped whenever the service restarts. No new services, $0 added cost.

**Base:** `main` (`a0c752d`). **Merge first**, before the performance PR (`perf/render-optimization`). Use **"Create a merge commit"**, not squash: commit `a0b15c8` must stay reachable as the backend rollback floor.

## Why
A read-only production check on 14 Dec 2026 found:
- **The Render disk does not persist.** All 8 profile pictures stored on it (`/uploads/profile-pictures/`) already return 404. The service restarts when the free tier wakes it, and on every deploy. The app shows initials for those 8 employees.
- **No documents are at risk yet.** There are 0 documents and payslips today. Any uploaded now would be lost at the next restart.

## Changes
Two commits, in this order:

1. **`a0b15c8`: read compatibility (the rollback floor).** Downloads and payslip replacement work for both GridFS records and older disk records. Uploads still go to disk in this commit.
2. **`a7584ae`: GridFS writes.**
   - Documents and payslips are stored in GridFS (bucket `documents`), so they survive sleep, restarts and deploys.
   - Uploads are held in memory and stored only after validation:
     - The file content must match its declared type (PDF, PNG or JPEG signature).
     - Display names are sanitized and stored names are random.
     - The 5 MB limit is unchanged.
   - Files and records stay consistent:
     - A failed write removes its partial data.
     - A replacement deletes the old file only after the new one is stored and referenced.
     - A unique index allows one payslip per employee per month, even when two uploads race.
   - **Storage guard:** uploads are refused with 507 ("Document storage is full…") before the shared M0 cluster passes `STORAGE_UPLOAD_LIMIT_MB` (default 400 of 512 MB). Attendance and every other write are unaffected.
   - **Profile pictures:**
     - Uploads go from memory straight to Cloudinary, resized to at most 512 px WebP (`q_auto`).
     - Nothing is ever written to disk in production; if Cloudinary is missing, uploads are refused with 503.
     - A picture swap is race-safe and touches only that one employee.
     - An image still used by another employee is never deleted.
     - `profileImage` can no longer be set through profile updates. Before, an employee could point it at someone else's image, which the next replacement would then delete.

Ported selectively from `infra/vercel-migration-integration`; no serverless code.

## Not changed
- Downloads still require sign-in plus ownership or an HR/Admin role. They are sent with `Cache-Control: private, no-store` and never through a public URL.
- The 5 frontend-bundled profile pictures are untouched.
- The 8 lost pictures keep showing initials until HR uploads replacements. Nothing is recreated automatically.
- The client and API are unchanged.

## Tests
- **Server, this branch:** 709/709 pass. New:
  - GridFS storage (20 tests): byte-for-byte, ownership 403/401, restart persistence, partial-write cleanup, races, size and type validation, capacity guard
  - read compatibility (4 tests)
  - profile-picture replacement safety (8 tests)
- **Combined with the performance PR (local merge, clean):**
  - Server: 726/726 on the second full run. The first run had 4 intermittent sign-in failures in 2 suites; both pass alone and on re-run.
  - Browser E2E: 37/37 on two backend instances. A document uploaded on instance A downloaded byte-for-byte from instance B; another employee got 403, anonymous 401.
- **Staging Atlas M0 (isolated cluster):**
  - 80 KB, 1 MB and 5 MB files were stored and read back byte-for-byte (5 MB: 0.8 s to store, 0.56 s to read).
  - `mongodump` → `mongorestore` of the GridFS collections: 3/3 files identical.
  - The test files were removed afterwards.
- **GridFS overhead:** 2.4% on disk, measured with incompressible files on WiredTiger.

## Capacity (Cluster0, read-only, 14 Dec 2026)
| | MB |
|---|---|
| Used, whole cluster | 162.4 (`sample_mflix` 153.8, `halima` 3.7, `zorx_ms` 2.8, `zorx_ms_staging` 2.1) |
| Free before the 512 MB hard limit | ~350 |
| Free before the 400 MB upload guard | ~237 |

Payslips: 19 employees × 12 = 228 a year. Real payslip PDF sizes are **not measured yet**, since production has none:

| Typical payslip | Per year | Years until the guard |
|---|---|---|
| 100 KB (generated PDF) | ~23 MB | ~10 |
| 300 KB | ~68 MB | ~3.5 |
| 1 MB (scanned) | ~230 MB | ~1 |

Check one real payslip's size before relying on these. Removing the unused Atlas sample dataset `sample_mflix` would free 154 MB, but that is a deletion and is left to you.

## Deploy and rollback
See `docs/STORAGE_DEPLOYMENT_CHECKLIST.md`.
- **Index change:** `one_payslip_per_employee_month` (unique, partial, on `profiledocuments`) is built on startup. It is safe with 0 payslips, but needs approval.
- **Backend rollback:** never below `a0b15c8` once any file has been uploaded to GridFS. Older builds can't read GridFS records. The files are not lost, but they can't be downloaded until a GridFS-aware build is back.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
