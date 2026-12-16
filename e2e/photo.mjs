// Profile photo upload and display through the real UI (synthetic accounts only).
// Run on the local stack after a fresh backend start:  E2E_PASSWORD=… node photo.mjs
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
    if (page) await page.screenshot({ path: `${OUT}photo-fail-${results.length}.png`, fullPage: true }).catch(() => {});
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const token = async (email) => (await (await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) })).json()).data.token;
const hrToken = await token(ACCOUNTS.hr);
const find = async (first) => (await (await fetch(`${API}/employees?search=${first}`, { headers: { Authorization: `Bearer ${hrToken}` } })).json()).data.find((e) => e.firstName === first);
const meera = await find('Meera');
const ravi = await find('Ravi');

const b = await browser();
const hr = await (await context(b)).newPage();
await login(hr, ACCOUNTS.hr);
await hr.getByRole('heading', { name: 'Admin Dashboard' }).waitFor({ timeout: 20000 });

// A "phone photo": 3000×2000 noisy JPEG, several MB (over the server's 2 MB limit).
const big = Buffer.from(
  await hr.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 3000;
    c.height = 2000;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(3000, 2000);
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = (i * 7) % 255;
      img.data[i + 1] = Math.random() * 255;
      img.data[i + 2] = (i >> 9) % 255;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.97));
    const dataUrl = await new Promise((r) => {
      const fr = new FileReader();
      fr.onload = () => r(fr.result);
      fr.readAsDataURL(blob);
    });
    return dataUrl.split(',')[1];
  }),
  'base64'
);
const bigFile = { name: 'IMG_2041.jpg', mimeType: 'image/jpeg', buffer: big };
const notImage = { name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('this is not an image at all') };

const openDetail = async (page, emp) => {
  await page.goto(`${BASE}/admin/employees/${emp._id}`);
  await page.getByRole('heading', { name: new RegExp(emp.firstName) }).first().waitFor({ timeout: 15000 });
};
const photoButton = (page) => page.getByRole('button', { name: /Upload photo|Change photo/ });
const modalInput = (page) => page.locator('[data-zm-modal] input[type="file"]');

await step(`a 3000×2000 phone photo (${(big.length / 1048576).toFixed(1)} MB) is previewed; Cancel stores nothing`, async () => {
  expect(big.length > 2 * 1024 * 1024, `test photo only ${big.length} bytes`);
  const before = (await find('Meera')).profileImage || null;
  await openDetail(hr, meera);
  let posted = false;
  hr.on('request', (r) => r.url().includes('/profile-picture') && r.method() === 'POST' && (posted = true));
  await photoButton(hr).click();
  await modalInput(hr).setInputFiles(bigFile);
  await hr.getByText('New', { exact: true }).waitFor({ timeout: 15000 });
  await hr.getByRole('button', { name: 'Cancel' }).click();
  await hr.waitForTimeout(500);
  expect(!posted, 'Cancel sent an upload');
  expect(((await find('Meera')).profileImage || null) === before, 'photo changed after Cancel');
}, hr);

await step('a file that is not an image is refused in the browser with a clear message', async () => {
  await photoButton(hr).click();
  await modalInput(hr).setInputFiles(notImage);
  await hr.getByRole('alert').filter({ hasText: /could not be read as an image/ }).waitFor({ timeout: 10000 });
  expect(await hr.getByRole('button', { name: 'Save photo' }).isDisabled(), 'Save enabled for a non-image');
  await hr.getByRole('button', { name: 'Cancel' }).click();
}, hr);

await step('Save uploads a reduced JPEG (< 2 MB), confirms only after the server stored it, and shows the photo at once', async () => {
  await photoButton(hr).click();
  await modalInput(hr).setInputFiles(bigFile);
  await hr.getByText('New', { exact: true }).waitFor({ timeout: 15000 });
  const reqP = hr.waitForRequest((r) => r.url().endsWith(`/employees/${meera._id}/profile-picture`) && r.method() === 'POST');
  const resP = hr.waitForResponse((r) => r.url().endsWith(`/employees/${meera._id}/profile-picture`));
  await hr.getByRole('button', { name: 'Save photo' }).click();
  const req = await reqP;
  const res = await resP;
  expect(res.status() === 200, `upload status ${res.status()}`);
  // Multipart file bodies are not captured by Playwright: the declared length is exact.
  const sent = Number((await req.allHeaders())['content-length'] || 0);
  expect(sent > 0 && sent < 2 * 1024 * 1024, `upload body ${sent} bytes`);
  await hr.getByText('Profile photo updated.').waitFor({ timeout: 10000 });
  const stored = (await find('Meera')).profileImage;
  expect(stored && new RegExp(`^/api/employees/${meera._id}/photo\\?v=\\d+$`).test(stored), `stored ${stored}`);
  await hr.locator(`img[alt^="Meera"]`).first().waitFor({ timeout: 10000 });
  await hr.waitForFunction(() => { const el = document.querySelector('img[alt^="Meera"]'); return el && el.complete && el.naturalWidth > 0; }, null, { timeout: 10000 });
  const img = await hr.locator(`img[alt^="Meera"]`).first().evaluate((el) => ({ src: el.src, w: el.naturalWidth, h: el.naturalHeight }));
  expect(img.src.startsWith('blob:'), `img src is not a private object URL: ${img.src}`);
  expect(Math.max(img.w, img.h) <= 512, `detail image ${JSON.stringify(img)}`);
  // The stored file itself: WebP, ≤ 50 000 bytes, only with a signed-in session.
  const t = await token(ACCOUNTS.hr);
  const r = await fetch(`${API}${stored.replace(/^\/api/, '')}`, { headers: { Authorization: `Bearer ${t}` } });
  const bytes = (await r.arrayBuffer()).byteLength;
  expect(r.status === 200 && r.headers.get('content-type') === 'image/webp' && bytes <= 50000, `served ${r.status} ${r.headers.get('content-type')} ${bytes} B`);
  const anon = await fetch(`${API}${stored.replace(/^\/api/, '')}`);
  expect(anon.status === 401, `anonymous photo request ${anon.status}`);
  return `selected ${(big.length / 1024).toFixed(0)} KB, sent ${(sent / 1024).toFixed(0)} KB, stored ${img.w}×${img.h} WebP ${(bytes / 1024).toFixed(1)} KB`;
}, hr);

await step('the Employees list shows the new photo without a reload, and after a reload', async () => {
  await hr.getByRole('link', { name: /Back|Employees/ }).first().click();
  await hr.getByRole('heading', { name: /Employees/ }).first().waitFor({ timeout: 15000 });
  await hr.locator('img[alt^="Meera"]').first().waitFor({ timeout: 10000 });
  await hr.reload();
  await hr.locator('img[alt^="Meera"]').first().waitFor({ timeout: 15000 });
}, hr);

await step('a failed replacement shows an error and keeps the current photo', async () => {
  const before = (await find('Meera')).profileImage;
  await openDetail(hr, meera);
  await hr.route('**/profile-picture', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'Could not store the image right now. Please try again.' }) }));
  await photoButton(hr).click();
  await modalInput(hr).setInputFiles(bigFile);
  await hr.getByText('New', { exact: true }).waitFor({ timeout: 15000 });
  await hr.getByRole('button', { name: 'Save photo' }).click();
  await hr.getByRole('alert').filter({ hasText: /Could not store the image/ }).waitFor({ timeout: 10000 });
  await hr.unroute('**/profile-picture');
  await hr.getByRole('button', { name: 'Cancel' }).click();
  expect((await find('Meera')).profileImage === before, 'photo changed after a failed upload');
  await hr.locator('img[alt^="Meera"]').first().waitFor();
}, hr);

await step('phone layout: the photo button is visible without hover, and a PNG uploads', async () => {
  const phone = await (await context(b, { mobile: true })).newPage();
  await login(phone, ACCOUNTS.hr);
  await phone.waitForURL(/\/admin/, { timeout: 20000 });
  await openDetail(phone, ravi);
  expect(await photoButton(phone).isVisible(), 'photo button hidden on phone');
  const png = Buffer.from(await phone.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 800;
    c.height = 800;
    const x = c.getContext('2d');
    x.fillStyle = '#3a7';
    x.fillRect(0, 0, 800, 800);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }));
  await photoButton(phone).click();
  await modalInput(phone).setInputFiles({ name: 'ravi.png', mimeType: 'image/png', buffer: png });
  await phone.getByText('New', { exact: true }).waitFor({ timeout: 15000 });
  const resP = phone.waitForResponse((r) => r.url().endsWith(`/employees/${ravi._id}/profile-picture`));
  await phone.getByRole('button', { name: 'Save photo' }).click();
  expect((await resP).status() === 200, 'phone upload failed');
  await phone.locator('img[alt^="Ravi"]').first().waitFor({ timeout: 10000 });
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow <= 1, `horizontal overflow ${overflow}px`);
  await phone.context().close();
});

await step('an employee cannot upload any photo (403), not even their own through the admin endpoint', async () => {
  const t = await token(ACCOUNTS.employee);
  const me = (await (await fetch(`${API}/employees/me/profile`, { headers: { Authorization: `Bearer ${t}` } })).json()).data;
  for (const id of [meera._id, me?._id || me?.employee?._id]) {
    const fd = new FormData();
    fd.append('file', new Blob([big.subarray(0, 1000)], { type: 'image/jpeg' }), 'x.jpg');
    const r = await fetch(`${API}/employees/${id}/profile-picture`, { method: 'POST', headers: { Authorization: `Bearer ${t}` }, body: fd });
    expect(r.status === 403, `employee upload status ${r.status}`);
  }
  expect((await find('Meera')).profileImage, 'photo lost');
});

await step("an employee sees their own photo, never a colleague's", async () => {
  const page = await (await context(b)).newPage();
  await login(page, ACCOUNTS.other); // Ravi: photo uploaded in the phone step
  await page.waitForFunction(() => [...document.querySelectorAll('img[alt^="Ravi"]')].some((el) => el.complete && el.naturalWidth > 0 && el.src.startsWith('blob:')), null, { timeout: 20000 });
  const t = await token(ACCOUNTS.other);
  const stored = (await find('Meera')).profileImage;
  const r = await fetch(`${API}${stored.replace(/^\/api/, '')}`, { headers: { Authorization: `Bearer ${t}` } });
  expect(r.status === 404, `colleague photo status ${r.status}`);
  await page.context().close();
});

await step('employees without a photo still show initials', async () => {
  await hr.goto(`${BASE}/admin/employees`);
  await hr.getByText('HT', { exact: true }).first().waitFor({ timeout: 15000 }); // Hema Tester (HR), no photo
}, hr);

await b.close();
fs.writeFileSync(`${OUT}photo-results.json`, JSON.stringify(results, null, 2));
for (const r of results) console.log(`${r.status === 'PASSED' ? '✓' : '✗'} ${r.name}${r.note ? ` — ${r.note}` : ''}${r.error ? `\n    ${r.error}` : ''}`);
const failed = results.filter((r) => r.status !== 'PASSED').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
