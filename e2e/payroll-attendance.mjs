// Payroll publishing and attendance screens through the real UI (synthetic accounts only).
// Run after cache-session.mjs and flows.mjs on a fresh local-backend:  E2E_PASSWORD=… node payroll-attendance.mjs
import fs from 'node:fs';
import { browser, context, login, BASE, API, PASSWORD, ACCOUNTS } from './lib.mjs';

const OUT = new URL('./artifacts/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
process.on('unhandledRejection', () => {});
const results = [];
async function step(name, fn, page) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, status: 'PASSED', ms: Date.now() - t0, note });
  } catch (err) {
    results.push({ name, status: 'FAILED', ms: Date.now() - t0, error: String(err.message || err).split('\n')[0].slice(0, 240) });
    if (page) await page.screenshot({ path: `${OUT}pa-fail-${results.length}.png`, fullPage: true }).catch(() => {});
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const token = async (email) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) })).json()).data.token;
const period = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7);

const b = await browser();
const hr = await (await context(b)).newPage();
const asha = await (await context(b)).newPage();

await step('HR prepares this month\'s payroll drafts', async () => {
  await login(hr, ACCOUNTS.hr);
  await hr.getByRole('heading', { name: 'Admin Dashboard' }).waitFor({ timeout: 15000 });
  await hr.goto(`${BASE}/admin/payslips`);
  await hr.getByRole('button', { name: 'Prepare manual drafts' }).click();
  await hr.getByText(/draft\(s\) prepared|already has an entry/).first().waitFor({ timeout: 15000 });
  await hr.getByRole('cell', { name: /Asha Tester/ }).first().waitFor({ timeout: 10000 });
}, hr);

await step('HR enters Asha\'s amounts; totals are sums only', async () => {
  const row = hr.getByRole('row', { name: /Asha Tester/ });
  await row.getByRole('button', { name: 'Edit' }).click();
  await hr.getByRole('button', { name: 'Add line' }).first().click();
  await hr.getByLabel('Earnings label 1').fill('Basic salary');
  await hr.getByLabel('Earnings amount 1').fill('25000');
  await hr.getByRole('button', { name: 'Add line' }).first().click();
  await hr.getByLabel('Earnings label 2').fill('House rent allowance');
  await hr.getByLabel('Earnings amount 2').fill('10000.50');
  await hr.getByRole('button', { name: 'Add line' }).nth(1).click();
  await hr.getByLabel('Deductions label 1').fill('Salary advance recovery');
  await hr.getByLabel('Deductions amount 1').fill('2000');
  await hr.getByLabel('Payable days').fill('24.5');
  await hr.getByText('₹33,000.50').first().waitFor({ timeout: 5000 });
  await hr.getByLabel('I have verified the employee mapping, attendance details and salary information.').check();
  await hr.getByRole('button', { name: 'Save & Mark as Reviewed' }).click();
  await hr.getByText('Saved and marked as reviewed.').first().waitFor({ timeout: 10000 });
  await hr.getByRole('row', { name: /Asha Tester.*₹33,000\.50.*Ready to Publish/ }).waitFor({ timeout: 10000 });
}, hr);

await step('HR previews the draft PDF (single A4 page)', async () => {
  const t = await token(ACCOUNTS.hr);
  const rows = (await (await fetch(`${API}/payroll?period=${period}`, { headers: { Authorization: `Bearer ${t}` } })).json()).data;
  const entry = rows.find((r) => r.employee.firstName === 'Asha').entry;
  const res = await fetch(`${API}/payroll/${entry._id}/preview`, { headers: { Authorization: `Bearer ${t}` } });
  const pdf = Buffer.from(await res.arrayBuffer());
  expect(res.status === 200 && pdf.subarray(0, 5).toString() === '%PDF-', `preview ${res.status}`);
  expect(/\/Count 1/.test(pdf.toString('latin1')), 'not a single page');
  fs.writeFileSync(`${OUT}payslip-preview.pdf`, pdf);
  return `${pdf.length} bytes`;
});

await step('HR publishes after confirming; the employee is notified and downloads only their own PDF', async () => {
  const row = hr.getByRole('row', { name: /Asha Tester/ });
  await row.getByRole('checkbox').check();
  await hr.getByRole('button', { name: /Publish selected \(1\)/ }).click();
  await hr.getByText('Have you verified the payroll details and approved these payslips for publication?').waitFor();
  await hr.getByRole('button', { name: 'Yes, publish' }).click();
  await hr.getByText(/1 of 1 payslip\(s\) published/).first().waitFor({ timeout: 15000 });
  await login(asha, ACCOUNTS.employee);
  await asha.getByRole('heading', { name: /Good (Morning|Afternoon|Evening), Asha/ }).waitFor({ timeout: 15000 });
  await asha.goto(`${BASE}/payslips`);
  const dl = asha.waitForEvent('download', { timeout: 15000 });
  await asha.getByRole('button', { name: /^Download .* payslip$/ }).first().click();
  const file = await dl;
  const bytes = fs.readFileSync(await file.path());
  expect(bytes.subarray(0, 5).toString() === '%PDF-', 'not a PDF');
  const mine = (await (await fetch(`${API}/documents/payslips/me`, { headers: { Authorization: `Bearer ${await token(ACCOUNTS.employee)}` } })).json()).data;
  const other = await fetch(`${API}/documents/${mine[0]._id}/download`, { headers: { Authorization: `Bearer ${await token('meera@e2e.test')}` } }); // ravi is deactivated by flows.mjs
  expect(other.status === 403 || other.status === 401, `another employee got ${other.status}`);
  const notes = (await (await fetch(`${API}/notifications?limit=10`, { headers: { Authorization: `Bearer ${await token(ACCOUNTS.employee)}` } })).json()).data;
  expect(JSON.stringify(notes).includes('Payslip available'), 'no notification');
  return `${bytes.length} bytes`;
}, asha);

await step('Admin attendance: month filter, page size, totals for all matches', async () => {
  await hr.goto(`${BASE}/admin/attendance`);
  await hr.getByLabel('Period').selectOption('all');
  await hr.getByText(/Records:/).first().waitFor({ timeout: 10000 });
  await hr.getByLabel('Rows per page').selectOption('20');
  await hr.getByText(/Page 1 of \d+/).first().waitFor({ timeout: 10000 });
  await hr.getByLabel('Status').selectOption('PRESENT');
  await hr.getByRole('button', { name: 'Clear filters' }).click();
  await hr.getByLabel('Period').waitFor();
  expect((await hr.getByLabel('Period').inputValue()) === 'today', 'filters not cleared');
}, hr);

await step('Attendance Report: clicking a day shows its details; monthly totals shown', async () => {
  await hr.goto(`${BASE}/admin/reports`);
  await hr.getByLabel('Employee', { exact: true }).selectOption({ label: 'Asha Tester' }).catch(async () => {
    const sel = hr.locator('select[aria-label="Employee"]');
    const v = await sel.locator('option', { hasText: 'Asha Tester' }).first().getAttribute('value');
    await sel.selectOption(v);
  });
  await hr.getByLabel('Monthly totals').waitFor({ timeout: 15000 });
  const cell = hr.locator('[role="cell"][data-status="PRESENT"], [role="cell"][data-status="LATE"]').first();
  await cell.click();
  await hr.getByRole('region', { name: /Details for/ }).waitFor({ timeout: 5000 }).catch(() => hr.locator('section[aria-label^="Details for"]').waitFor({ timeout: 5000 }));
  await hr.getByText('Worked').first().waitFor();
}, hr);

await step('Phone layout: admin attendance and payroll render without horizontal overflow', async () => {
  const ctx = await context(b, { mobile: true });
  const p = await ctx.newPage();
  try {
    await login(p, ACCOUNTS.hr);
    await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
    for (const path of ['/admin/attendance', '/admin/payslips']) {
      await p.goto(`${BASE}${path}`);
      await p.waitForTimeout(1500);
      const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      await p.screenshot({ path: `${OUT}mobile-${path.split('/').pop()}.png` });
      expect(overflow <= 1, `${path} overflows by ${overflow}px`);
    }
  } finally {
    await ctx.close();
  }
});

await b.close();
const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status.padEnd(6)} ${String(r.ms).padStart(6)}ms  ${r.name}${r.note ? `  — ${r.note}` : ''}${r.error ? `  — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed`);
process.exitCode = passed === results.length ? 0 : 1;
