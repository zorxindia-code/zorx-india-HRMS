// HR payslip signature through the real UI (synthetic accounts and a SYNTHETIC drawn
// signature only — never a real person's). Local stack:  E2E_PASSWORD=… node signature.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import { browser, context, login, BASE, API, PASSWORD, ACCOUNTS } from './lib.mjs';

const OUT = new URL('./artifacts/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
process.on('unhandledRejection', () => {});
const PERIOD = '2026-10';
const results = [];
async function step(name, fn, page) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, status: 'PASSED', ms: Date.now() - t0, note });
  } catch (err) {
    results.push({ name, status: 'FAILED', ms: Date.now() - t0, error: String(err.message || err).split('\n')[0].slice(0, 240) });
    if (page) await page.screenshot({ path: `${OUT}signature-fail-${results.length}.png`, fullPage: true }).catch(() => {});
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const token = async (email) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) })).json()).data.token;
const call = async (t, method, path, body) => (await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
const hasSig = (pdf) => pdf.toString('latin1').includes('/SMask');

const hrT = await token(ACCOUNTS.hr);
const ashaT = await token(ACCOUNTS.employee);
const asha = (await call(hrT, 'GET', '/employees?search=Asha')).data.find((e) => e.firstName === 'Asha');
await call(hrT, 'POST', '/payroll/prepare', { period: PERIOD, employeeIds: [asha._id] });
const entry = (await call(hrT, 'GET', `/payroll?period=${PERIOD}`)).data.find((r) => String(r.employee._id) === String(asha._id)).entry;
await call(hrT, 'PATCH', `/payroll/${entry._id}`, { version: entry.version, earnings: [{ label: 'Basic salary', amount: 30000 }], deductions: [], payableDays: 26 });

const b = await browser();
const hr = await (await context(b)).newPage();
// A synthetic "signature": strokes drawn on a transparent canvas.
const sigPath = `${OUT}synthetic-signature.png`;

await step('HR adds their own signature (preview, save); a non-transparent image is refused', async () => {
  await login(hr, ACCOUNTS.hr);
  await hr.getByRole('heading', { name: 'Admin Dashboard' }).waitFor({ timeout: 15000 });
  await hr.goto(`${BASE}/admin/payslips`);
  await hr.getByLabel('Salary month').fill(PERIOD);
  const b64 = await hr.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 240;
    c.height = 120;
    const x = c.getContext('2d');
    x.strokeStyle = '#1d2a8a';
    x.lineWidth = 4;
    x.beginPath();
    x.moveTo(10, 90);
    x.bezierCurveTo(60, 10, 90, 10, 120, 70);
    x.bezierCurveTo(150, 120, 200, 100, 230, 30);
    x.stroke();
    return c.toDataURL('image/png').split(',')[1];
  });
  fs.writeFileSync(sigPath, Buffer.from(b64, 'base64'));
  await hr.getByRole('button', { name: 'Add my signature' }).click();
  await hr.getByText('My payslip signature').waitFor();
  // A JPEG photo of paper is refused with a clear message.
  const jpgB64 = await hr.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 50;
    c.height = 20;
    c.getContext('2d').fillRect(0, 0, 50, 20);
    return c.toDataURL('image/jpeg').split(',')[1];
  });
  await hr.locator('input[type="file"][accept*="image/png"]').setInputFiles({ name: 'paper.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(jpgB64, 'base64') });
  await hr.getByRole('button', { name: 'Save signature' }).click();
  await hr.getByText(/PNG/).first().waitFor({ timeout: 8000 });
  await hr.locator('input[type="file"][accept*="image/png"]').setInputFiles(sigPath);
  await hr.getByAltText('New signature').waitFor();
  await hr.getByRole('button', { name: 'Save signature' }).click();
  await hr.getByText(/Signature saved/).first().waitFor({ timeout: 8000 });
  await hr.getByRole('button', { name: /^My signature: Hema/ }).waitFor();
}, hr);

await step('Signing is a separate opt-in: disabled until the record is verified; HR signs and reviews', async () => {
  await hr.getByRole('row').filter({ has: hr.getByText('Asha Tester', { exact: true }) }).getByRole('button', { name: 'Edit' }).click();
  const consent = hr.getByLabel(/Add my signature to this payslip/);
  await consent.waitFor();
  expect(await consent.isDisabled(), 'signature choice enabled before verification');
  await hr.getByLabel('I have verified the employee mapping, attendance details and salary information.').check();
  expect(!(await consent.isChecked()), 'signature pre-ticked');
  await consent.check();
  await hr.getByRole('button', { name: 'Save & Mark as Reviewed' }).click();
  await hr.getByText('Saved and marked as reviewed.').first().waitFor({ timeout: 10000 });
  await hr.getByText(/by Hema Tester · signed/).first().waitFor({ timeout: 10000 });
}, hr);

await step('Publish; Asha downloads her one-page payslip carrying the signature; it is not marked DRAFT', async () => {
  await hr.getByRole('row').filter({ has: hr.getByText('Asha Tester', { exact: true }) }).getByRole('button', { name: 'Publish' }).click();
  await hr.getByRole('button', { name: 'Yes, publish' }).click();
  await hr.getByText(/1 of 1 payslip\(s\) published/).first().waitFor({ timeout: 20000 });
  const mine = (await call(ashaT, 'GET', '/documents/payslips/me')).data.find((p) => p.payslipPeriod === PERIOD);
  const pdf = Buffer.from(await (await fetch(`${API}/documents/${mine._id}/download`, { headers: { Authorization: `Bearer ${ashaT}` } })).arrayBuffer());
  expect(pdf.subarray(0, 5).toString() === '%PDF-' && /\/Count 1\b/.test(pdf.toString('latin1')), 'not a one-page PDF');
  expect(hasSig(pdf), 'signature missing from the published PDF');
  const i = pdf.indexOf('/FlateDecode');
  const content = zlib.inflateSync(pdf.subarray(pdf.indexOf('stream\n', i) + 7, pdf.indexOf('\nendstream', i))).toString('latin1');
  expect(content.includes('Authorized Signatory') && content.includes('Verified & Approved'), 'signature caption missing');
  expect(!/DRAFT/.test(content), 'published PDF marked DRAFT');
  fs.writeFileSync(`${OUT}signature-payslip-synthetic.pdf`, pdf);
  return `${(pdf.length / 1024).toFixed(1)} KB`;
}, hr);

await step('Privacy: the employee cannot read or use any signature; anonymous is refused', async () => {
  const r1 = await fetch(`${API}/payroll/signature/me/image`, { headers: { Authorization: `Bearer ${ashaT}` } });
  const r2 = await fetch(`${API}/payroll/signature/me/image`);
  expect(r1.status === 403 && r2.status === 401, `got ${r1.status}/${r2.status}`);
});

await b.close();
fs.writeFileSync(`${OUT}signature-report.json`, JSON.stringify(results, null, 2));
const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status === 'PASSED' ? '✔' : '✘'} ${r.name}${r.note ? ` (${r.note})` : ''}${r.error ? ` — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
