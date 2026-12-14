# Performance release: production deployment checklist

Branch `perf/render-optimization` into `main`, **after** the storage release (`fix/gridfs-storage`, see `docs/STORAGE_DEPLOYMENT_CHECKLIST.md`) is merged, deployed and verified. Backend on Render (US), frontend on Vercel project `zorxindia.hrms` (team ZORX), database Atlas M0 `Cluster0` / `zorx_ms`.

This release has **no schema or data migration**. Every API stays the same, so the old frontend works with the new backend and the new frontend works with the old backend. Either side can be deployed or rolled back on its own.

## 1. Before merging
- [ ] **Fresh backup**: a read-only `mongodump` of `zorx_ms` to a local folder. Record the document counts per collection and keep the dump until the release is confirmed.
- [ ] **Storage release verified**: payslip upload, download and service restart all passed its smoke tests.
- [ ] **Render settings**: auto-deploy from `main` (on or off), the plan, and that no new environment variables are needed. `MONGODB_MIN_POOL_SIZE` is optional and defaults to 10; set it to `0` to switch the pre-opened connections off.
- [ ] Choose a quiet time, outside the 09:30 check-in window.

## 2. Deploy order
1. Merge the PR into `main`, only after approval.
2. **Backend (Render)**: deploy the merge commit (automatically, or with "Manual Deploy"). Wait until `GET https://api.zorxindia.online/api/version` reports the new commit.
3. **Frontend (Vercel)**: the production build of the merge commit. Confirm that `www.zorxindia.online` serves it.

## 3. Checks right after deploy
- [ ] **CORS**: run `curl -si -X OPTIONS https://api.zorxindia.online/api/attendance/me/today -H "Origin: https://www.zorxindia.online" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: authorization"`.
  - Expect `204` with `access-control-allow-origin: https://www.zorxindia.online` and `access-control-max-age: 7200`.
  - Repeat with `Origin: https://example.com`. Expect no `access-control-allow-origin`.
- [ ] **Render logs**: no `[auth-cache] change stream unavailable` warning. If it appears, the app still works, with the old 15 s account cache.
- [ ] **Sign-in**: the admin lands on the admin dashboard, an employee on the employee dashboard, and a reload keeps the session.
- [ ] **Attendance**, with one real employee on site or the HR account's own punch station:
  - Check-in shows its time only after confirmation.
  - The record date is today's India date.
- [ ] **Leave**: open Leave, apply for leave and confirm the calendar updates at once. Cancel the test leave afterwards.
- [ ] **Permissions**: an employee opening `/admin/employees` is redirected.
- [ ] **Logout**: returns to the sign-in page, and other open tabs follow.

## 4. Live measurements (light, no load testing)
- [ ] Chrome DevTools from India with an admin and an employee account: sign-in to dashboard time, reload time, and the number of `OPTIONS` requests (should be about one per path per 2 h).
- [ ] Lighthouse: one run each on desktop and mobile of `/login`, plus the signed-in dashboard. Record CLS (target under 0.1).

## 5. Rollback
- **Backend**: redeploy the **storage merge commit** on Render, meaning `main` just before this PR. Never go older than `a0b15c8` once GridFS holds files: older builds can't read them.
- **Frontend**: use Vercel Instant Rollback to the production deployment that came before this PR's build.
- No data was changed, so no database restore is needed. The backup in step 1 is only a precaution.
- To switch off only the new pre-opened connections: set `MONGODB_MIN_POOL_SIZE=0` on Render and restart.
