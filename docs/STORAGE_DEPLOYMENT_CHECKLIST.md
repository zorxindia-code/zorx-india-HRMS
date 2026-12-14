# Permanent file storage (GridFS): deployment checklist

This covers branch `fix/gridfs-storage` (base `main` `a0c752d`, commits `a0b15c8` then `a7584ae`). **Deploy it before the performance release** (`perf/render-optimization`).

## 1. Before merging (all read-only)
- [ ] **Fresh verified backup.** Run `mongodump` of `zorx_ms` to a local folder, restore it into a local throwaway database, and compare the document counts per collection. Keep it until both releases are confirmed.
- [ ] **File inventory.** Check the `profiledocuments` count and its `documentType` split, the 0 still expected for GridFS (`documents.files`), and the profile-image URL kinds: Cloudinary, `/profile/…` bundled, and `/uploads/…` already lost.
  - If any documents exist, download them through the app *before* the deploy restarts the server, because the disk is wiped then. Re-upload them afterwards.
- [ ] **Capacity.** Check the cluster's total size (`listDatabases`) against the 400 MB guard and the 512 MB limit. Record one real payslip PDF's size.
- [ ] **Preview isolation.** Confirm the preview needs a ZORX Vercel login, and that the production API returns no `Access-Control-Allow-Origin` for a `*.vercel.app` origin. Neither was changed by this PR.
- [ ] **Approval for the new index** `one_payslip_per_employee_month` (unique, partial; built automatically on startup).
- [ ] **Cloudinary is set** on Render: `CLOUDINARY_URL`, or the three separate variables. Without it, picture uploads are refused with a clear 503. Never set it in preview environments.
- [ ] **Optional:** set `STORAGE_UPLOAD_LIMIT_MB` (default 400).

## 2. Deploy
1. Merge with **"Create a merge commit"**, not squash.
2. **Render:** deploy the merge commit. Wait until `/api/version` shows the new commit.
3. **Vercel:** no frontend change; the normal production build of `main` is enough.

## 3. Smoke tests right after
Use HR's account and one consenting employee, or test documents.
- [ ] HR uploads a payslip PDF for an employee; the employee downloads it, and the bytes open correctly.
- [ ] A different employee cannot open it (403); signed out, it can't be opened either (401).
- [ ] Restart the service on Render ("Restart service", not a redeploy) and download the payslip again. It must still be there.
- [ ] Replace the payslip; the new file is served. Uploading again without "Replace" is refused with a clear message.
- [ ] HR sets a profile picture. Its URL is `res.cloudinary.com/…`, and other employees' pictures don't change.
- [ ] The Render logs show no `[storage]` or `[documents]` errors.
- [ ] Delete the test documents and payslips if they were not real ones.

## 4. Rollback
- **Backend, preferred:** fix forward. Nothing stored in GridFS is ever deleted by a rollback.
- **Problem in the upload path:** redeploy **`a0b15c8`**. It reads every GridFS file but writes new uploads to the temporary disk again, so use it only briefly.
- **Never deploy a commit older than `a0b15c8`** once any GridFS file exists, including `a0c752d`. Those files would show "could not be found" until a GridFS-aware build is redeployed. They would not be lost.
- **Performance release problem** (deployed afterwards): roll back to the storage merge commit, not to `a0c752d`.
- **Frontend:** unaffected; Vercel Instant Rollback stays independent.
- **The index:** it can be dropped if ever needed (`db.profiledocuments.dropIndex('one_payslip_per_employee_month')`). It does not change any data.

## 5. Backups from now on
- `mongodump` of `zorx_ms` includes `documents.files` and `documents.chunks`; restore with `mongorestore`. Both were checked on staging, 3/3 files identical.
- Backup size ≈ the size of the stored files, plus about 3 MB of records.
