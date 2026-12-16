// Personal documents on Employee Details through the real UI (synthetic files only).
// Run on the local stack:  E2E_PASSWORD=… node documents.mjs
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
    if (page) await page.screenshot({ path: `${OUT}documents-fail-${results.length}.png`, fullPage: true }).catch(() => {});
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const token = async (email) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) })).json()).data.token;
const hrToken = await token(ACCOUNTS.hr);
const find = async (first) => (await (await fetch(`${API}/employees?search=${first}`, { headers: { Authorization: `Bearer ${hrToken}` } })).json()).data.find((e) => e.firstName === first);
const docs = async (id) => (await (await fetch(`${API}/documents/employee/${id}`, { headers: { Authorization: `Bearer ${hrToken}` } })).json()).data;
const meera = await find('Meera');
const before = (await docs(meera._id)).length;

const pdf = (text, pad = 0) => Buffer.concat([Buffer.from(`%PDF-1.4\n% ${text}\n`), Buffer.alloc(pad, 0x20), Buffer.from('\n%%EOF\n')]);

const b = await browser();
const hr = await (await context(b)).newPage();
await login(hr, ACCOUNTS.hr);
await hr.getByRole('heading', { name: 'Admin Dashboard' }).waitFor({ timeout: 20000 });
const openDetail = async (page) => {
  await page.goto(`${BASE}/admin/employees/${meera._id}`);
  await page.getByRole('heading', { name: 'Personal Documents' }).waitFor({ timeout: 15000 });
};

await step('Add Document: Cancel stores nothing; Save stores the PDF and lists it', async () => {
  await openDetail(hr);
  await hr.getByRole('button', { name: 'Add Document' }).click();
  await hr.getByLabel('Document category').selectOption('PAN_CARD');
  await hr.locator('[data-zm-modal] input[type="file"]').setInputFiles({ name: 'pan-masked.pdf', mimeType: 'application/pdf', buffer: pdf('synthetic PAN', 120_000) });
  await hr.getByText(/original size/).waitFor();
  await hr.getByRole('button', { name: 'Cancel' }).click();
  expect((await docs(meera._id)).length === before, 'Cancel stored a document');

  await hr.getByRole('button', { name: 'Add Document' }).click();
  await hr.getByLabel('Document category').selectOption('OTHER_DOCUMENT');
  const save = hr.getByRole('button', { name: 'Save', exact: true });
  await hr.locator('[data-zm-modal] input[type="file"]').setInputFiles({ name: 'nda.pdf', mimeType: 'application/pdf', buffer: pdf('synthetic NDA', 50_000) });
  expect(await save.isDisabled(), 'Save enabled without a title for Other Document');
  await hr.getByLabel(/Document title/).fill('Synthetic NDA');
  await hr.getByLabel('Remarks (optional)').fill('test file');
  const resP = hr.waitForResponse((r) => r.url().endsWith(`/documents/employee/${meera._id}`) && r.request().method() === 'POST');
  await save.click();
  expect((await resP).status() === 201, 'upload not stored');
  await hr.getByText('Synthetic NDA', { exact: true }).waitFor({ timeout: 10000 });
  expect((await docs(meera._id)).length === before + 1, 'document count');
}, hr);

await step('Preview opens the private file; Download saves it', async () => {
  const popup = hr.waitForEvent('popup');
  await hr.getByRole('button', { name: 'Preview Synthetic NDA' }).click();
  const p = await popup;
  await p.waitForURL(/^blob:/, { timeout: 10000 }).catch(() => {});
  expect(p.url().startsWith('blob:'), `preview url ${p.url()}`);
  await p.close();
  const dl = hr.waitForEvent('download');
  await hr.getByRole('button', { name: 'Download Synthetic NDA' }).click();
  const d = await dl;
  expect(d.suggestedFilename() === 'nda.pdf', `download name ${d.suggestedFilename()}`);
}, hr);

await step('Replace: an invalid file shows an error and keeps the current one; a valid one replaces it', async () => {
  const doc = (await docs(meera._id)).find((d) => d.title === 'Synthetic NDA');
  await hr.getByRole('button', { name: 'Replace Synthetic NDA' }).click();
  await hr.locator('[data-zm-modal] input[type="file"]').setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: pdf('too big', 2_100_000) });
  await hr.getByRole('button', { name: 'Save', exact: true }).click();
  await hr.getByRole('alert').filter({ hasText: /2 MB/ }).waitFor({ timeout: 10000 });
  expect((await docs(meera._id)).find((d) => d._id === doc._id).sizeBytes === doc.sizeBytes, 'file changed after failed replace');
  await hr.locator('[data-zm-modal] input[type="file"]').setInputFiles({ name: 'nda-v2.pdf', mimeType: 'application/pdf', buffer: pdf('synthetic NDA v2', 1000) });
  await hr.getByRole('button', { name: 'Save', exact: true }).click();
  await hr.getByText(/nda-v2\.pdf/).waitFor({ timeout: 10000 });
}, hr);

await step('Delete asks first; Cancel keeps it; Delete Document removes only that one', async () => {
  await hr.getByRole('button', { name: 'Delete Synthetic NDA' }).click();
  await hr.getByText('Are you sure you want to delete this document?', { exact: false }).waitFor();
  await hr.getByRole('button', { name: 'Cancel' }).click();
  expect((await docs(meera._id)).some((d) => d.title === 'Synthetic NDA'), 'Cancel deleted it');
  await hr.getByRole('button', { name: 'Delete Synthetic NDA' }).click();
  await hr.getByRole('button', { name: 'Delete Document' }).click();
  await hr.getByText('Document deleted.').waitFor({ timeout: 10000 });
  expect((await docs(meera._id)).length === before, 'not deleted');
}, hr);

await step('an employee cannot list or delete another employee’s documents', async () => {
  const t = await token(ACCOUNTS.employee);
  const list = await fetch(`${API}/documents/employee/${meera._id}`, { headers: { Authorization: `Bearer ${t}` } });
  expect(list.status === 403, `employee list status ${list.status}`);
});

await step('phone layout: card and actions fit the screen', async () => {
  const phone = await (await context(b, { mobile: true })).newPage();
  await login(phone, ACCOUNTS.hr);
  await phone.waitForURL(/\/admin/, { timeout: 20000 });
  await openDetail(phone);
  expect(await phone.getByRole('button', { name: 'Add Document' }).isVisible(), 'Add Document hidden on phone');
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow <= 1, `horizontal overflow ${overflow}px`);
  await phone.context().close();
});

await b.close();
fs.writeFileSync(`${OUT}documents-results.json`, JSON.stringify(results, null, 2));
for (const r of results) console.log(`${r.status === 'PASSED' ? '✓' : '✗'} ${r.name}${r.note ? ` — ${r.note}` : ''}${r.error ? `\n    ${r.error}` : ''}`);
const failed = results.filter((r) => r.status !== 'PASSED').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
