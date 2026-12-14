// Extra staging checks (synthetic accounts only; re-seed first): concurrency, mobile,
// uploads near the 4 MB limit, connection load, shared rate limit, timezone, isolation.
//   E2E_BASE_URL=… E2E_API_URL=… E2E_PASSWORD=… [E2E_PRODUCTION_API=https://api.zorxindia.online/api] node staging-extra.mjs
import fs from 'node:fs';
import { browser, context, login, BASE, API, PASSWORD, ACCOUNTS } from './lib.mjs';

process.on('unhandledRejection', () => {});
const OUT = new URL('./artifacts/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    const note = await fn();
    results.push({ name, status: 'PASSED', ms: Date.now() - t0, note });
  } catch (err) {
    results.push({ name, status: 'FAILED', ms: Date.now() - t0, error: String(err.message || err).split('\n')[0].slice(0, 240) });
  }
}
const expect = (c, m) => { if (!c) throw new Error(m); };
const json = (r) => r.json().catch(() => ({}));
let stagingSignIns = 0; // the login limit counts every attempt from this IP, successful ones too
async function token(email) {
  stagingSignIns += 1;
  const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  const t = (await json(r)).data?.token;
  if (!t) throw new Error(`login failed for ${email} (${r.status})`);
  return t;
}
const auth = (t, extra = {}) => ({ Authorization: `Bearer ${t}`, ...extra });
const OFFICE = { latitude: 10.991401, longitude: 76.442772 };
const pdfOf = (n) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(n - 9, 0x20)]);
async function upload(t, buf, name = 'big.pdf') {
  const form = new FormData();
  form.append('documentType', 'OTHER');
  form.append('file', new Blob([buf], { type: 'application/pdf' }), name);
  return fetch(`${API}/documents`, { method: 'POST', headers: auth(t), body: form });
}
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

// ---- Mobile workflow (phone layout) ----
await step('Mobile: employee signs in and checks in on a phone-sized screen', async () => {
  const b = await browser();
  const page = await (await context(b, { mobile: true })).newPage();
  try {
    stagingSignIns += 1; // a browser sign-in counts against the same per-IP login limit
    await login(page, ACCOUNTS.employee);
    await page.getByRole('button', { name: /CHECK IN/i }).first().waitFor({ timeout: 20000 });
    await page.screenshot({ path: `${OUT}mobile-home.png` });
    await page.getByRole('button', { name: /CHECK IN/i }).first().click();
    await page.getByText('Checked in successfully').waitFor({ timeout: 15000 });
    return 'phone layout 390×844';
  } finally {
    await b.close();
  }
});

// ---- Timezone ----
await step("Timezone: today's record is keyed to the India date and times are IST", async () => {
  const t = await token(ACCOUNTS.employee);
  const body = await json(await fetch(`${API}/attendance/me/today`, { headers: auth(t) }));
  const rec = body.data?.attendance ?? body.data;
  expect(rec?.checkIn, `no check-in today: ${JSON.stringify(body).slice(0, 120)}`);
  const recordDate = new Date(rec.date).toISOString().slice(0, 10);
  expect(recordDate === todayIST(), `record date ${recordDate} ≠ India date ${todayIST()}`);
  const ist = new Date(rec.checkIn.timestamp).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  return `record date ${recordDate}, check-in ${ist} IST`;
});

// ---- Concurrency ----
await step('Concurrency: 12 simultaneous check-ins for one employee record exactly one', async () => {
  const t = await token(ACCOUNTS.other);
  const res = await Promise.all(Array.from({ length: 12 }, () => fetch(`${API}/attendance/check-in`, { method: 'POST', headers: auth(t, { 'Content-Type': 'application/json' }), body: JSON.stringify(OFFICE) })));
  const codes = res.map((r) => r.status);
  expect(codes.filter((c) => c === 200).length === 1, `200s: ${codes.join(',')}`);
  expect(codes.filter((c) => c === 409).length === 11, `409s: ${codes.join(',')}`);
  const hist = await json(await fetch(`${API}/attendance/me/today`, { headers: auth(t) }));
  expect((hist.data?.attendance ?? hist.data)?.checkIn, 'no record');
  return codes.sort().join(',');
});

await step('Sessions: 40 simultaneous authenticated requests (several function instances) all succeed', async () => {
  const t = await token(ACCOUNTS.hr);
  const ids = new Set();
  const res = await Promise.all(Array.from({ length: 40 }, () => fetch(`${API}/auth/me`, { headers: auth(t) })));
  res.forEach((r) => ids.add((r.headers.get('x-vercel-id') || '').split('::').slice(0, -1).join('::')));
  const bad = res.filter((r) => r.status !== 200).map((r) => r.status);
  expect(!bad.length, `non-200: ${bad.join(',')}`);
  return `40/40 × 200, edge/function regions: ${[...ids].join(' ')}`;
});

await step('Connection load: 10 concurrent database-backed requests, no errors (do NOT raise on a shared free cluster)', async () => {
  const t = await token(ACCOUNTS.hr);
  const paths = ['/auth/me', '/attendance/me/today', '/leaves/me', '/notifications?limit=10', '/employees?limit=5'];
  const t0 = Date.now();
  const res = await Promise.all(Array.from({ length: 10 }, (_, i) => fetch(`${API}${paths[i % paths.length]}`, { headers: auth(t) }).then((r) => r.status).catch(() => 'ERR')));
  const errors = res.filter((s) => s === 'ERR' || s >= 500);
  expect(!errors.length, `errors: ${errors.join(',')}`);
  return `10 requests in ${Date.now() - t0} ms; statuses ${[...new Set(res)].join(',')}`;
});

// ---- Uploads near the limit ----
let bigDocId;
await step('Upload: exactly 4 MB is accepted and downloads byte-for-byte', async () => {
  const t = await token(ACCOUNTS.employee);
  const buf = pdfOf(4 * 1024 * 1024);
  const t0 = Date.now();
  const r = await upload(t, buf);
  const up = Date.now() - t0;
  expect(r.status === 201, `status ${r.status}`);
  bigDocId = (await json(r)).data._id;
  const t1 = Date.now();
  const dl = await fetch(`${API}/documents/${bigDocId}/download`, { headers: auth(t) });
  const bytes = Buffer.from(await dl.arrayBuffer());
  expect(dl.status === 200 && bytes.equals(buf), `download ${dl.status}, ${bytes.length} bytes`);
  return `upload ${up} ms, download ${Date.now() - t1} ms`;
});
await step('Upload: 4 MB + 1 byte is refused by the app with a clear message', async () => {
  const r = await upload(await token(ACCOUNTS.employee), pdfOf(4 * 1024 * 1024 + 1));
  const body = await json(r);
  expect(r.status === 400 && /4MB/.test(body.message), `${r.status} ${body.message}`);
  return body.message;
});
await step('Upload: 4.8 MB is stopped by the platform before the app (413)', async () => {
  const r = await upload(await token(ACCOUNTS.employee), pdfOf(4_800_000));
  expect(r.status === 413, `status ${r.status}`);
  return `413 ${(await r.text()).slice(0, 40).replace(/\s+/g, ' ')}`;
});
await step('Multipart overhead of a maximum-size upload stays under 4.5 MB', async () => {
  const form = new FormData();
  form.append('documentType', 'OTHER');
  form.append('file', new Blob([pdfOf(4 * 1024 * 1024)], { type: 'application/pdf' }), 'a-fairly-long-document-file-name-2026.pdf');
  const size = (await new Response(form).arrayBuffer()).byteLength;
  expect(size < 4_500_000, `${size} bytes`);
  return `${size} bytes (${size - 4 * 1024 * 1024} bytes overhead)`;
});
await step('Unauthorized: another employee cannot download the 4 MB document (403)', async () => {
  const r = await fetch(`${API}/documents/${bigDocId}/download`, { headers: auth(await token(ACCOUNTS.other)) });
  expect(r.status === 403, `status ${r.status}`);
});

// ---- Isolation ----
await step('Isolation: a staging token is rejected by the production API', async () => {
  const prod = process.env.E2E_PRODUCTION_API || 'https://api.zorxindia.online/api';
  const r = await fetch(`${prod}/auth/me`, { headers: auth(await token(ACCOUNTS.hr)) });
  expect(r.status === 401, `production answered ${r.status}`);
  return `production ${r.status} (different signing secret)`;
});
await step('Isolation: synthetic accounts do not exist in production (login refused)', async () => {
  const prod = process.env.E2E_PRODUCTION_API || 'https://api.zorxindia.online/api';
  // One attempt only: production counts sign-in attempts per IP.
  const r = await fetch(`${prod}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: ACCOUNTS.hr, password: PASSWORD }) });
  expect(r.status === 401, `production answered ${r.status}`);
});

// ---- Shared rate limit (run last: blocks sign-in from this IP on staging for 15 min; re-seed clears it) ----
await step('Rate limit: 20 sign-in attempts per 15 min per IP (successful ones count too), then refused', async () => {
  const allowed = Math.max(0, 20 - stagingSignIns); // attempts left after this script's own sign-ins
  const codes = [];
  for (let i = 0; i < allowed + 1; i += 1) {
    const r = await fetch(`${API}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nobody@e2e.test', password: 'wrong-password' }) });
    codes.push(r.status);
  }
  expect(codes.slice(0, allowed).every((c) => c === 401) && codes[allowed] === 429, `${allowed} expected 401s: ${codes.join(',')}`);
  return `${stagingSignIns} sign-ins + ${allowed}×401, then 429`;
});

const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status.padEnd(6)} ${String(r.ms).padStart(6)}ms  ${r.name}${r.note ? `  — ${r.note}` : ''}${r.error ? `  — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed  (target: ${BASE} / ${API})`);
fs.writeFileSync(`${OUT}extra-results.json`, JSON.stringify(results, null, 2));
process.exitCode = passed === results.length ? 0 : 1;
