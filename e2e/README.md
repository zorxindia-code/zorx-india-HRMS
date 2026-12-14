# ZORX HRMS: browser end-to-end tests

These tests drive the real web app (Playwright with Chrome or Chromium) against the **Render backend**. The backend is `server/src/app.js`, started the same way `server.js` starts it. They use only **synthetic accounts**: `hr@e2e.test`, `asha@e2e.test`, `ravi@e2e.test` and `meera@e2e.test`. They never touch real employees or the production database.

| Suite | Covers |
|---|---|
| `cache-session.mjs` | Client cache invalidation after writes. No leak when another user signs in on the same tab. Logout across tabs. Deactivation and sign-out-everywhere across **two backend instances**. Check-in never shown before the server confirms it (phone layout). India-time dates. 12 simultaneous check-ins record exactly one. Concurrent requests. |
| `payroll-attendance.mjs` | Payroll: prepare, enter amounts, preview (one A4 page), confirmed publish, employee download and notification, cross-employee refusal. Admin attendance filters, page size and totals. Attendance Report day details and monthly totals. Phone layout without horizontal overflow. |
| `excel-payroll.mjs` | Excel payroll: template download, upload through the UI (title row, formulas, totals row), unknown name resolved by HR, confirmed bulk publish, employee sees net and publisher, one-page PDF without the full bank number, another employee refused. Uses the previous month. |
| `flows.mjs` | Sign-in and permissions. Attendance check-in and check-out. Leave apply, approve and report. Documents and payslips (owner only; 403 for others, 401 anonymous). Profile picture. CSV export. Deactivation. Logout. |

## Setup

```bash
cd e2e && npm install
```

Set `E2E_CHROME` to a Chrome or Chromium binary, or run `npx playwright-core install chromium` once.

## Run locally

The local stack uses a throwaway in-memory replica set with two backend instances, A on :5055 and B on :5056.

```bash
E2E_PASSWORD='<any strong test password>' npm run backend:local
cd ../client && VITE_API_URL=http://localhost:5055/api npx vite build --outDir /tmp/zorx-e2e-web \
  && npx vite preview --outDir /tmp/zorx-e2e-web --port 5173
cd ../e2e && E2E_PASSWORD='<same>' node cache-session.mjs && E2E_PASSWORD='<same>' npm test && E2E_PASSWORD='<same>' node payroll-attendance.mjs && E2E_PASSWORD='<same>' node excel-payroll.mjs
```

Run in this order: `cache-session.mjs`, `flows.mjs` (it deactivates `ravi@e2e.test` at the end), then `payroll-attendance.mjs` (it needs the attendance the first two create), then `excel-payroll.mjs`. Restart the backend for a clean database before running again.

Results and failure screenshots go to `e2e/artifacts/`, which is git-ignored. Exit code 0 means every step passed.

| Variable | Default | Meaning |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:5173` | Web app |
| `E2E_API_URL` / `E2E_API_URL_B` | `http://localhost:5055/api` / `:5056/api` | Backend instances A and B |
| `E2E_PASSWORD` | none (required) | Password of the synthetic accounts |
| `E2E_CHROME` | Playwright's Chromium | Browser binary |

Never point these tests at production. They create attendance, leave and documents, and they deactivate an account.
