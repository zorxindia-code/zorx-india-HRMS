# ZORX HRMS — browser end-to-end tests

Drives the real web app (Playwright, Chromium) through sign-in, attendance, leave,
documents, payslips, profile pictures, reports, deactivation and logout. Uses only
**synthetic accounts** (`hr@e2e.test`, `asha@e2e.test`, `ravi@e2e.test`) — never real employees.

Setup: `cd e2e && npm install`. Browser: set `E2E_CHROME` to a Chrome/Chromium binary,
or run `npx playwright-core install chromium` once.

## Local (throwaway in-memory database, Vercel-mode backend)
```bash
E2E_PASSWORD='<any strong test password>' npm run backend:local           # API on :5055
cd ../client && VITE_API_URL=http://localhost:5055/api npx vite --port 5173  # web on :5173
cd ../e2e && E2E_PASSWORD='<same>' npm test
```

## Staging
1. Seed/reset the synthetic accounts in the **staging** database (refuses production names):
   `MONGODB_URI='<staging user URI>' MONGODB_DB=zorx_ms_staging E2E_PASSWORD='<pw>' E2E_CONFIRM_STAGING=yes npm run seed:staging`
2. Run against the staging site and API:
   `E2E_BASE_URL=https://staging.zorxindia.online E2E_API_URL=https://api-staging.zorxindia.online/api E2E_PASSWORD='<pw>' npm test`

Re-seed before each staging run (the suite deactivates `ravi@e2e.test` and creates leave,
attendance and documents for the synthetic accounts). Results and failure screenshots go to
`e2e/artifacts/` (git-ignored). Exit code 0 = all steps passed.

| Variable | Default | Meaning |
|---|---|---|
| `E2E_BASE_URL` | `http://localhost:5173` | web app |
| `E2E_API_URL` | `http://localhost:5055/api` | API |
| `E2E_PASSWORD` | — (required) | synthetic accounts' password |
| `E2E_HR_EMAIL` / `E2E_EMPLOYEE_EMAIL` / `E2E_OTHER_EMAIL` | the three `@e2e.test` accounts | accounts used |
| `E2E_CHROME` | Playwright's Chromium | browser binary |
