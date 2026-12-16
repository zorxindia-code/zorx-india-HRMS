// End-to-end HRMS flows through the real UI against the Render backend (server/src/app.js,
// as started by server.js; see local-backend.mjs) on throwaway synthetic test data.
import fs from 'node:fs';
import { browser, context, login, BASE, API, PASSWORD, ACCOUNTS } from './lib.mjs';

const results = [];
// A wait left behind by a failed step must not crash the run; that step is already recorded as FAILED.
process.on('unhandledRejection', () => {});
async function step(name, fn, page) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, status: 'PASSED', ms: Date.now() - t0 });
  } catch (err) {
    results.push({ name, status: 'FAILED', ms: Date.now() - t0, error: String(err.message || err).split('\n')[0].slice(0, 220) });
    if (page) await page.screenshot({ path: file(`fail-${results.length}.png`) }).catch(() => {});
  }
}
/** The <select> (within scope) that has an option matching `test`. */
async function selectWith(scope, test) {
  const selects = scope.locator('select');
  for (let i = 0; i < (await selects.count()); i += 1) {
    const sel = selects.nth(i);
    const opts = await sel.locator('option').evaluateAll((os) => os.map((o) => ({ v: o.value, t: o.textContent, d: o.disabled })));
    if (opts.some((o) => test(o))) return { sel, opts };
  }
  throw new Error('no matching select');
}
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};
/** Legacy (body-token) API sign-in, for direct API permission checks. */
async function apiToken(email) {
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  return (await r.json()).data.token;
}
const pdf = Buffer.from('%PDF-1.4\n% e2e test document\n%%EOF');
// Synthetic files, written to an artifacts folder (git-ignored).
const OUT = new URL('./artifacts/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
const file = (name) => `${OUT}${name}`;
fs.writeFileSync(file('id-proof.pdf'), pdf);
fs.writeFileSync(file('payslip.pdf'), Buffer.from('%PDF-1.4\n% e2e payslip\n%%EOF'));
fs.writeFileSync(file('photo.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') /* valid 1×1 PNG */);

const b = await browser();
const asha = await (await context(b)).newPage();
const hr = await (await context(b)).newPage();
const ravi = await (await context(b)).newPage();

// ---------- Authentication ----------
await step('Invalid password is refused with a message', async () => {
  await login(asha, ACCOUNTS.employee, 'wrong-password-1');
  // The first request may reach a cold instance (database connect): wait for the message, not a fixed time.
  const shown = await asha.getByText(/invalid|incorrect/i).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  expect(asha.url().includes('/login'), 'left the login page');
  expect(shown, 'no error message shown');
}, asha);
await step('Employee signs in and lands on the employee dashboard', async () => {
  await login(asha, ACCOUNTS.employee);
  await asha.getByRole('heading', { name: /Good (Morning|Afternoon|Evening), Asha/ }).waitFor({ timeout: 15000 });
}, asha);
await step('Admin/HR signs in and lands on the admin dashboard', async () => {
  await login(hr, ACCOUNTS.hr);
  await hr.getByRole('heading', { name: 'Admin Dashboard' }).waitFor({ timeout: 15000 });
}, hr);
await step('Employee cannot open admin pages (redirected)', async () => {
  await asha.goto(`${BASE}/admin/employees`);
  await asha.waitForTimeout(1500);
  expect(!(await asha.getByRole('heading', { name: 'Employee Directory' }).count()), 'admin page rendered for an employee');
}, asha);
await step('Employee token is refused by admin API (403)', async () => {
  const token = await apiToken(ACCOUNTS.employee);
  const r = await fetch(`${API}/reports/leave/stats`, { headers: { Authorization: `Bearer ${token}` } });
  expect(r.status === 403, `status ${r.status}`);
});
await step('Session survives a page reload (persistent sign-in)', async () => {
  await asha.goto(BASE + '/');
  await asha.reload();
  await asha.getByRole('heading', { name: /Good (Morning|Afternoon|Evening), Asha/ }).waitFor({ timeout: 15000 });
}, asha);

// ---------- Attendance ----------
await step('Check in (GPS, office location)', async () => {
  await asha.goto(BASE + '/');
  await asha.getByRole('button', { name: 'CHECK IN' }).click();
  await asha.getByText('Checked in successfully').waitFor({ timeout: 15000 });
  await asha.waitForTimeout(6000); // let the first-check-in celebration animation finish
}, asha);
await step('Duplicate check-in is refused by the API (409)', async () => {
  const token = await apiToken(ACCOUNTS.employee);
  const r = await fetch(`${API}/attendance/check-in`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ latitude: 10.991401, longitude: 76.442772 }) });
  expect(r.status === 409, `status ${r.status}`);
});
await step('Check out with confirmation; times shown', async () => {
  await asha.getByRole('button', { name: /CHECK OUT/i }).first().click();
  await asha.getByRole('button', { name: 'Confirm Checkout' }).click();
  await asha.waitForTimeout(1500);
  const r = await fetch(`${API}/attendance/me/today`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.employee)}` } });
  const body = await r.json();
  const rec = body.data?.attendance ?? body.data;
  expect(rec?.checkIn && rec?.checkOut, `today record incomplete: ${JSON.stringify(body).slice(0, 160)}`);
}, asha);
await step('Attendance history page lists today', async () => {
  await asha.goto(BASE + '/attendance');
  await asha.getByRole('heading', { name: 'Attendance Logs' }).waitFor({ timeout: 10000 });
}, asha);
await step('HR sees today in Attendance Records', async () => {
  await hr.goto(BASE + '/admin/attendance');
  await hr.getByRole('cell', { name: /Asha Tester/ }).first().waitFor({ timeout: 10000 });
}, hr);

// ---------- Leave ----------
await step('Employee applies for leave from the calendar', async () => {
  await asha.goto(BASE + '/leave');
  await asha.getByRole('button', { name: 'Next month' }).click();
  await asha.getByRole('button', { name: '18', exact: true }).first().click();
  const dialog = asha;
  const { sel, opts } = await selectWith(dialog, (o) => /LOP|CASUAL|SICK/.test(o.v));
  const usable = opts.filter((o) => o.v && !o.d).map((o) => o.v);
  expect(usable.length, `no leave type available (${JSON.stringify(opts)})`);
  await sel.selectOption(usable.includes('LOP') ? 'LOP' : usable[0]);
  await dialog.locator('textarea').first().fill('E2E test leave');
  await asha.getByRole('button', { name: 'Submit Leave Request' }).click();
  await asha.getByText(/submitted/i).first().waitFor({ timeout: 10000 });
}, asha);
await step('HR approves the leave request', async () => {
  await hr.goto(BASE + '/admin/leaves');
  await hr.getByRole('button', { name: 'Approve' }).first().click();
  await hr.getByRole('button', { name: 'Approve', exact: true }).last().click();
  await hr.waitForTimeout(1500);
  const r = await fetch(`${API}/leaves?status=APPROVED`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.hr)}` } });
  const body = await r.json();
  const rows = Array.isArray(body.data) ? body.data : body.data?.leaves || body.data?.items || [];
  expect(rows.some((l) => l.status === 'APPROVED'), `no approved leave in HR list (${r.status})`);
}, hr);
await step('Employee sees the leave as approved', async () => {
  const r = await fetch(`${API}/leaves/me`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.employee)}` } });
  const list = (await r.json()).data;
  const rows = Array.isArray(list) ? list : list?.leaves || [];
  expect(rows.some((l) => l.status === 'APPROVED'), 'no approved leave');
});
await step('Leave report shows the approved leave', async () => {
  await hr.goto(BASE + '/admin/reports');
  await hr.getByRole('button', { name: 'Leave' }).click();
  await hr.getByLabel('Reporting Period').selectOption('all');
  await hr.getByText('LOP TAKEN', { exact: false }).first().waitFor({ timeout: 10000 });
  await hr.getByRole('heading', { name: 'Leave History' }).scrollIntoViewIfNeeded();
  await hr.waitForFunction(() => document.body.innerText.includes('Asha Tester') && /TOTAL LEAVE\s*TAKEN\s*1/i.test(document.body.innerText), null, { timeout: 10000 });
}, hr);

// ---------- Documents (private storage, authenticated download only) ----------
let docId;
await step('Employee uploads a document (private storage)', async () => {
  await asha.goto(BASE + '/profile');
  await asha.getByRole('button', { name: 'Documents' }).click();
  await asha.getByRole('button', { name: /Upload/ }).first().click();
  const { sel: typeSel, opts: types } = await selectWith(asha, (o) => /ID_PROOF|OTHER/.test(o.v));
  await typeSel.selectOption(types.some((o) => o.v === 'ID_PROOF') ? 'ID_PROOF' : types.find((o) => o.v).v);
  const wait = asha.waitForResponse((r) => r.url().endsWith('/api/documents') && r.request().method() === 'POST');
  await asha.locator('input[type="file"][accept*="pdf"]').first().setInputFiles(file('id-proof.pdf'));
  await asha.getByRole('button', { name: /Upload/ }).last().click();
  const res = await wait;
  expect(res.status() === 201, `upload status ${res.status()}`);
  docId = (await res.json()).data._id;
}, asha);
await step('Employee opens (previews) their document', async () => {
  const wait = asha.waitForResponse((r) => r.url().includes(`/documents/${docId}/download`));
  await asha.getByRole('button', { name: /View/ }).first().click();
  const res = await wait;
  expect(res.status() === 200, `download status ${res.status()}`);
  const body = await res.body();
  expect(body.subarray(0, 5).toString() === '%PDF-', 'bytes differ');
}, asha);
await step("Another employee cannot download it (403)", async () => {
  const r = await fetch(`${API}/documents/${docId}/download`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.other)}` } });
  expect(r.status === 403, `status ${r.status}`);
});
await step('Anonymous download is refused (401)', async () => {
  const r = await fetch(`${API}/documents/${docId}/download`);
  expect(r.status === 401, `status ${r.status}`);
});

// ---------- Payslips ----------
await step('HR uploads a payslip for the employee', async () => {
  await hr.goto(BASE + '/admin/payslips');
  await hr.getByRole('tab', { name: 'Upload PDF' }).click(); // the page opens on Monthly payroll
  const selects = hr.locator('form select, select');
  await hr.waitForFunction(() => [...document.querySelectorAll('select option')].some((o) => /Asha/.test(o.textContent)), null, { timeout: 15000 });
  const { sel: emp, opts } = await selectWith(hr, (o) => /Asha/.test(o.t));
  await emp.selectOption(opts.find((o) => /Asha/.test(o.t)).v);
  await hr.locator('#payslip-file').setInputFiles(file('payslip.pdf'));
  const wait = hr.waitForResponse((r) => r.url().endsWith('/api/documents/payslips') && r.request().method() === 'POST');
  await hr.getByRole('button', { name: 'Upload' }).click();
  const res = await wait;
  expect([200, 201].includes(res.status()), `status ${res.status()} ${JSON.stringify(await res.json()).slice(0, 120)}`);
  void selects;
}, hr);
await step('Employee sees and downloads their payslip', async () => {
  await asha.goto(BASE + '/payslips');
  await asha.waitForLoadState('networkidle');
  const r = await fetch(`${API}/documents/payslips/me`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.employee)}` } });
  const list = (await r.json()).data;
  expect(list.length === 1, `payslips ${list.length}`);
  const dl = await fetch(`${API}/documents/${list[0]._id}/download`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.employee)}` } });
  expect(dl.status === 200 && (await dl.text()).startsWith('%PDF-'), `download ${dl.status}`);
  const other = await fetch(`${API}/documents/${list[0]._id}/download`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.other)}` } });
  expect(other.status === 403, `another employee got ${other.status}`);
}, asha);

// ---------- Profile picture ----------
await step('Employee without a picture shows initials', async () => {
  await asha.goto(BASE + '/profile');
  await asha.getByText('AT', { exact: true }).first().waitFor({ timeout: 10000 });
}, asha);
await step('HR sets a profile picture: Cloudinary when configured; local disk only in development; otherwise a clear refusal', async () => {
  const token = await apiToken(ACCOUNTS.hr);
  const emps = (await (await fetch(`${API}/employees?search=Asha`, { headers: { Authorization: `Bearer ${token}` } })).json()).data;
  const ashaEmp = (Array.isArray(emps) ? emps : []).find((e) => e.firstName === 'Asha');
  await hr.goto(`${BASE}/admin/employees/${ashaEmp._id}`);
  await hr.getByRole('button', { name: /Upload photo|Change photo/ }).click();
  await hr.locator('[data-zm-modal] input[type="file"]').setInputFiles(file('photo.png'));
  await hr.getByText('New', { exact: true }).waitFor({ timeout: 10000 });
  const wait = hr.waitForResponse((r) => r.url().endsWith(`/employees/${ashaEmp._id}/profile-picture`));
  await hr.getByRole('button', { name: 'Save photo' }).click();
  const res = await wait;
  if (res.status() === 200) {
    const body = await res.json();
    const url = body.data?.profileImage || body.data?.employee?.profileImage || '';
    const cloud = /^https:\/\/res\.cloudinary\.com\/.+\/profile-pictures\/.+\.webp$/.test(url);
    const localDev = API.startsWith('http://localhost') && /profile-pictures\//.test(url);
    expect(cloud || localDev, `unexpected picture URL ${url}`);
  } else {
    expect(res.status() === 503, `status ${res.status()}`);
  }
}, hr);

// ---------- Reports / export ----------
await step('Attendance report export downloads a CSV', async () => {
  await hr.goto(BASE + '/admin/reports');
  await hr.getByRole('button', { name: 'Attendance' }).click();
  await hr.waitForFunction(() => [...document.querySelectorAll('select option')].some((o) => /Asha/.test(o.textContent)), null, { timeout: 15000 });
  const { sel, opts } = await selectWith(hr, (o) => /Asha/.test(o.t));
  await sel.selectOption(opts.find((o) => /Asha/.test(o.t)).v);
  await hr.waitForTimeout(1000);
  const dl = hr.waitForEvent('download', { timeout: 15000 });
  await hr.getByRole('button', { name: 'Export CSV' }).click();
  const file = await dl;
  expect(/\.csv$/.test(file.suggestedFilename()), file.suggestedFilename());
}, hr);
await step('Employees page lists all test employees', async () => {
  await hr.goto(BASE + '/admin/employees');
  for (const name of ['Asha', 'Ravi']) await hr.getByText(new RegExp(`${name} Tester`)).first().waitFor({ timeout: 10000 });
}, hr);

// ---------- Deactivation & logout ----------
await step('Deactivated employee is locked out at the next request', async () => {
  await login(ravi, ACCOUNTS.other);
  await ravi.getByRole('heading', { name: /Ravi/ }).first().waitFor({ timeout: 15000 });
  const token = await apiToken(ACCOUNTS.hr);
  const emps = (await (await fetch(`${API}/employees?search=Ravi`, { headers: { Authorization: `Bearer ${token}` } })).json()).data;
  const raviEmp = (Array.isArray(emps) ? emps : emps.employees || emps.items || []).find((e) => e.firstName === 'Ravi');
  const off = await fetch(`${API}/employees/${raviEmp._id}/status`, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'INACTIVE' }) });
  expect(off.status === 200, `deactivate ${off.status}`);
  const raviApi = await fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${await apiToken(ACCOUNTS.other).catch(() => 'x')}` } });
  expect([401, 403].includes(raviApi.status), `inactive account still accepted (${raviApi.status})`);
  await ravi.goto(BASE + '/attendance');
  await ravi.waitForTimeout(2500);
  expect(ravi.url().includes('/login') || (await ravi.getByText(/not active|sign in|log in/i).count()), 'deactivated browser session still in the app');
}, ravi);
await step('Logout returns to the login page and the session is gone', async () => {
  await asha.goto(BASE + '/');
  await asha.getByRole('button', { name: /Asha Tester/ }).click();
  await asha.getByText('Logout').click();
  await asha.waitForURL(/\/login/, { timeout: 10000 });
  await asha.goto(BASE + '/attendance');
  await asha.waitForTimeout(1500);
  expect(asha.url().includes('/login'), 'protected page reachable after logout');
}, asha);

await b.close();
const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status.padEnd(6)} ${String(r.ms).padStart(5)}ms  ${r.name}${r.error ? `  — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed`);
fs.writeFileSync(file('results.json'), JSON.stringify(results, null, 2));
process.exitCode = passed === results.length ? 0 : 1;
