// Excel payroll through the real UI (synthetic accounts and synthetic salary data only).
// Run after flows.mjs on the local stack:  E2E_PASSWORD=… node excel-payroll.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import { browser, context, login, BASE, API, PASSWORD, ACCOUNTS } from './lib.mjs';
import { writeXlsx, readXlsx } from '../server/src/utils/xlsx.js';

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
    if (page) await page.screenshot({ path: `${OUT}xl-fail-${results.length}.png`, fullPage: true }).catch(() => {});
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const token = async (email) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) })).json()).data.token;
const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const PERIOD = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;

// HR's sheet: title row, header, 3 employees (one unknown name), totals row. Formulas carry saved results.
const HEADER = ['SL NO.', 'NAME', 'BASIC SALARY', 'W.D', 'LEAVE', 'NP', 'GROSS SALARY', 'OT(hour)', 'OT ALLOWANCE', 'PUNCHING FINE', 'OTHER FINE', 'TOTAL DEDUCTION', 'NET SALARY', 'BANK NAME', 'BANK ACC', 'IFSC CODE', 'BRANCH'];
const line = (sl, name, gross, ot, pf, of, acct) => {
  const r = sl + 2;
  return [sl, name, gross, 26, 0, '0', gross, 3, ot, pf, of, { formula: `J${r}+K${r}`, result: pf + of }, { formula: `G${r}+I${r}-L${r}`, result: Math.round((gross + ot - pf - of) * 100) / 100 }, 'State Bank of India', acct, 'SBIN0001234', 'Palakkad'];
};
const sheet = writeXlsx({
  rows: [['ZORX INDIA SALARY (SYNTHETIC)'], HEADER, line(1, 'Asha Tester', 25000, 1125.5, 100, 0, '00123456789'), line(2, 'Meera Tester', 30000, 0, 0, 50, '00099988877'), line(3, 'Hema T.', 40000, 0, 0, 0, '000111222333'), ['', 'TOTAL', 95000]],
  textColumns: [14],
});
const xlsxPath = `${OUT}synthetic-payroll.xlsx`;
fs.writeFileSync(xlsxPath, sheet);

const b = await browser();
const hr = await (await context(b)).newPage();

await step('HR downloads the Excel template (exact column order)', async () => {
  await login(hr, ACCOUNTS.hr);
  await hr.getByRole('heading', { name: 'Admin Dashboard' }).waitFor({ timeout: 15000 });
  await hr.goto(`${BASE}/admin/payslips`);
  await hr.getByLabel('Salary month').fill(PERIOD);
  const dl = hr.waitForEvent('download', { timeout: 15000 });
  await hr.getByRole('button', { name: 'Template' }).click();
  const headers = readXlsx(fs.readFileSync(await (await dl).path()))[0].rows[0].map((c) => c.value);
  expect(headers.join('|') === ['SL NO.', 'NAME', 'EMPLOYEE CODE', ...HEADER.slice(2)].join('|'), headers.join('|'));
}, hr);

await step('HR imports the sheet: 2 matched drafts, the unknown name waits for a choice', async () => {
  await hr.locator('input[type="file"][accept*=".xlsx"]').setInputFiles(xlsxPath);
  await hr.getByRole('button', { name: 'Import', exact: true }).click();
  await hr.getByText(/2 draft\(s\) prepared from 3 row\(s\)/).first().waitFor({ timeout: 15000 });
  await hr.getByRole('cell', { name: 'Hema T.', exact: true }).waitFor();
  await hr.getByText('No match').first().waitFor();
}, hr);

await step('HR chooses the employee for the unknown name; a third draft is prepared', async () => {
  const sel = hr.getByLabel('Employee for row 5');
  const v = await sel.locator('option', { hasText: 'Hema Tester' }).first().getAttribute('value');
  await sel.selectOption(v);
  await hr.getByText('Row matched; draft prepared.').first().waitFor({ timeout: 10000 });
  await hr.getByRole('row', { name: /Hema Tester.*EXCEL/ }).waitFor({ timeout: 10000 });
}, hr);

await step('Unreviewed drafts cannot be published: selecting one disables Publish', async () => {
  await hr.getByText('Net Present (NP)', { exact: true }).first().waitFor();
  await hr.getByRole('row', { name: /Asha Tester.*Pending Review/ }).getByRole('checkbox').check();
  expect(await hr.getByRole('button', { name: /Publish selected \(1\)/ }).isDisabled(), 'publish enabled for an unreviewed record');
  await hr.getByRole('button', { name: 'Clear selection' }).click();
}, hr);

await step('HR edits a value (totals recalculate; the imported value stays visible) and marks each record reviewed', async () => {
  const reviewRow = async (who, edit) => {
    await hr.getByRole('row').filter({ has: hr.getByText(who, { exact: true }) }).getByRole('button', { name: 'Edit' }).click(); // exact name (not 'reviewed by …')
    await hr.getByText(/^Review payroll/).waitFor();
    if (edit) await edit();
    await hr.getByLabel('I have verified the employee mapping, attendance details and salary information.').check();
    await hr.getByRole('button', { name: 'Save & Mark as Reviewed' }).click();
    await hr.getByText('Saved and marked as reviewed.').first().waitFor({ timeout: 10000 });
  };
  await reviewRow('Asha Tester', async () => {
    await hr.getByLabel('Punching fine', { exact: true }).fill('150');
    expect((await hr.getByLabel('Total deductions', { exact: true }).inputValue()) === '150', 'total deductions not recalculated');
    expect((await hr.getByLabel('Net salary', { exact: true }).inputValue()) === '25975.5', 'net not recalculated');
    expect((await hr.getByText('Imported: ₹100.00').count()) === 2, 'imported values not shown'); // punching fine and total deductions
  });
  await reviewRow('Meera Tester');
  await reviewRow('Hema Tester');
  await hr.getByRole('row', { name: /Asha Tester.*₹25,975\.50.*Ready to Publish/ }).waitFor({ timeout: 10000 });
}, hr);

await step('Final confirmation shows the month, counts and total; HR publishes all reviewed records', async () => {
  await hr.getByRole('button', { name: 'Select all reviewed (3)' }).click();
  await hr.getByRole('button', { name: /Publish selected \(3\)/ }).click();
  await hr.getByText('Have you verified the payroll details and approved these payslips for publication?').waitFor();
  await hr.getByText('₹95,925.50').first().waitFor(); // 25,975.50 + 29,950.00 + 40,000.00
  await hr.getByRole('button', { name: 'Yes, publish' }).click();
  await hr.getByText(/3 of 3 payslip\(s\) published/).first().waitFor({ timeout: 20000 });
}, hr);

await step('Meera sees her payslip with net salary and publisher, and downloads a one-page PDF; Asha cannot open it', async () => {
  const meera = await (await context(b)).newPage();
  await login(meera, 'meera@e2e.test');
  await meera.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await meera.goto(`${BASE}/payslips`);
  await meera.getByText('Net ₹29,950.00').first().waitFor({ timeout: 10000 });
  await meera.getByText(/by Hema Tester/).first().waitFor();
  const dl = meera.waitForEvent('download', { timeout: 15000 });
  await meera.getByRole('button', { name: /^Download .* payslip$/ }).first().click();
  const pdf = fs.readFileSync(await (await dl).path());
  expect(pdf.subarray(0, 5).toString() === '%PDF-' && /\/Count 1/.test(pdf.toString('latin1')), 'not a one-page PDF');
  expect(!pdf.toString('latin1').includes('00099988877'), 'full bank account number in the PDF');
  expect(!/DRAFT/.test(zlib.inflateSync(pdf.subarray(pdf.indexOf('stream\n', pdf.indexOf('/FlateDecode')) + 7, pdf.indexOf('\nendstream', pdf.indexOf('/FlateDecode')))).toString('latin1')), 'published PDF still marked DRAFT');
  fs.writeFileSync(`${OUT}excel-payslip-meera.pdf`, pdf);
  const mine = (await (await fetch(`${API}/documents/payslips/me`, { headers: { Authorization: `Bearer ${await token('meera@e2e.test')}` } })).json()).data;
  const doc = mine.find((p) => p.payslipPeriod === PERIOD);
  const other = await fetch(`${API}/documents/${doc._id}/download`, { headers: { Authorization: `Bearer ${await token(ACCOUNTS.employee)}` } });
  expect(other.status === 403, `Asha got ${other.status}`);
  return `${pdf.length} bytes`;
});

await b.close();
const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status.padEnd(6)} ${String(r.ms).padStart(6)}ms  ${r.name}${r.note ? `  — ${r.note}` : ''}${r.error ? `  — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed`);
process.exitCode = passed === results.length ? 0 : 1;
