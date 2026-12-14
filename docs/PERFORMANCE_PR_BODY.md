Performance work on the existing setup: Vercel frontend, Render US backend, Atlas M0 Mumbai. No new services, no plan changes, no database index changes, **$0 added cost**.

The numbers below come from a local lab, not production. The lab runs the real app against synthetic data, with 250 ms added to each API round trip and 200 ms to each database round trip. Both columns used the same script: "Before" is `main` (`a0c752d`), "After" is this branch.

## What changes

**Fewer round trips**
- CORS preflight is cached for 2 h (`Access-Control-Max-Age: 7200`). Preflight requests in the lab tour: 78 → 39.
- Sign-in seeds the account cache, so the first requests after it don't re-read the account.
- Parallel database reads in `leaves/me` (4 → 1 round trip) and the admin dashboard (3 → 1).
- `minPoolSize` (default 10, override with `MONGODB_MIN_POOL_SIZE`). The first parallel burst after a cold start drops from 1050 to 420 ms in the lab.

**Faster screens**
- Pages you return to show the last data at once while fresh data loads. These copies are in memory only, per user, cleared on logout, and never used for attendance, payroll or permissions.
- Notification polling pauses while the tab is hidden.

**Layout stability**
- Skeletons reserve the loaded height and mount as separate elements.
- 512 px logo variants via `srcset` (13 KiB less on the sign-in page).

**Safety**
- **Account cache across instances.** A MongoDB change stream on `users` and `employees` clears the cache whenever a user changes on any instance or in the Atlas console. The 90 s cache applies only while that stream is confirmed live, meaning a heartbeat arrived within the last 5 s; otherwise it falls back to the 15 s used before. On Atlas M0 the heartbeat arrives about once a second.
- **Client cache races.** A response is stored only if the same user is still signed in and nothing of that kind was changed since the request started. No stale or other-account data after a logout, an account switch or a write.

## Measured results (lab)

| | Before | After |
|---|---|---|
| Admin sign-in → dashboard | 4427 ms | 3016 ms |
| Admin reload (session restore) | 3469 ms | 2325 ms |
| Employee sign-in (desktop / mobile) | 3063 / 2833 ms | 2888 / 2603 ms |
| Pages on revisit, average (employee desktop) | 1168 ms | 840 ms |
| CLS: employee desktop / admin / mobile | 0.402 / 0.442 / 0.046 | **0.000 / 0.023 / 0.046** |
| Admin LCP | 2352 ms | 1936 ms |
| Database round trips in the tour | 166 | 131 |
| Duplicate requests | 1 | 0 |

Lighthouse on the lab build (performance score):
- Sign-in page, first visit: 100 on desktop, 98 on mobile.
- Signed-in dashboards, return visit: 98–100.

## Tests
- Server: 49 suites, 694/694 pass. New: change stream on a replica set, cross-instance deactivation, role change, sign-out everywhere, fallback, stalled-stream fallback, employee-list filters.
- Client: 168/168 pass, plus lint and production build. New: tests for responses that arrive after a logout, an account switch or a write.
- Browser E2E (`e2e/`): 37/37 pass, against two local Render-entry instances sharing one replica set.
- Change streams checked on Atlas M0 using the **staging** cluster only.

## Before deploying: file storage (unchanged by this PR)
Read-only production check on 14 Dec 2026:
- **0** documents and payslips (`profiledocuments`), so a redeploy loses no document today.
- The Render service has **no persistent disk**. All 8 profile pictures stored on its disk (`/uploads/profile-pictures/`, last one from 30 Sep) already return **404**; the instance restarted at 07:52 UTC that day. The app shows initials for them.
- Any document or payslip uploaded in production is therefore lost at the next sleep/wake or deploy. Recommended follow-up, as a separate PR: move documents and payslips to MongoDB GridFS, ported from the paused migration branch.

## Rollback
- Production is `a0c752d`. The backend `/api/version` reports `a0c752d`, and the frontend is the Vercel deployment of 23 Nov in project `zorxindia.hrms`, team ZORX.
- **Frontend:** use Vercel's Instant Rollback to that deployment.
- **Backend:** redeploy commit `a0c752d` on Render, or revert the merge commit.
- No data migrations or schema changes, so rollback is safe at any time.
- To turn off only the new pre-opened connections without a code change, set `MONGODB_MIN_POOL_SIZE=0` on Render.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
