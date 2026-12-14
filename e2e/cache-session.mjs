// Cache, session and attendance-accuracy checks through the real UI (synthetic accounts only),
// plus API checks spread over BOTH backend instances (local-backend.mjs: A :5055, B :5056).
// Run before flows.mjs (flows deactivates ravi@e2e.test at the end).
//   E2E_PASSWORD=… node cache-session.mjs
import fs from 'node:fs';
import { browser, context, login, BASE, API, PASSWORD, ACCOUNTS } from './lib.mjs';

const API_B = (process.env.E2E_API_URL_B || 'http://localhost:5056/api').replace(/\/+$/, '');
const MEERA = process.env.E2E_FOURTH_EMAIL || 'meera@e2e.test';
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
    if (page) await page.screenshot({ path: `${OUT}cache-fail-${results.length}.png` }).catch(() => {});
  }
}
const expect = (c, m) => {
  if (!c) throw new Error(m);
};
const json = (r) => r.json().catch(() => ({}));
async function token(email, api = API) {
  const r = await fetch(`${api}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD }) });
  const t = (await json(r)).data?.token;
  if (!t) throw new Error(`login failed for ${email} (${r.status})`);
  return t;
}
const auth = (t, extra = {}) => ({ Authorization: `Bearer ${t}`, ...extra });
const OFFICE = { latitude: 10.991401, longitude: 76.442772 };
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const dayInIST = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Holds every response matching `test` for `ms`; reports whether `bad(page)` was ever true BEFORE the answer was released. */
async function holdAndWatch(page, test, ms, bad) {
  let seen = false;
  let released = false;
  await page.route(test, async (route) => {
    const res = await route.fetch();
    await new Promise((r) => setTimeout(r, ms));
    released = true;
    await route.fulfill({ response: res });
  });
  const poll = setInterval(async () => {
    if (released) return;
    const hit = await bad(page).catch(() => false);
    if (hit && !released) seen = true;
  }, 50);
  return async () => {
    clearInterval(poll);
    await page.unroute(test);
    return seen;
  };
}
const hasText = (...texts) => async (page) => {
  const txt = await page.evaluate(() => document.body.innerText);
  return texts.some((t) => txt.includes(t));
};
/** Leave-calendar days that carry a leave (the cell shows a type label under the date). */
const markedDays = (page) => page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => /^\d{1,2}\s*\n\s*\S/.test(b.innerText.trim())).map((b) => b.innerText.trim().split(/\s/)[0]));
const navigate = (page, path) => page.evaluate((p) => {
  history.pushState({}, '', p);
  dispatchEvent(new PopStateEvent('popstate'));
}, path);
async function signOutUI(page, name) {
  await page.goto(BASE + '/');
  await page.getByRole('button', { name: new RegExp(`${name} Tester`) }).click();
  await page.getByText('Logout').click();
  await page.waitForURL(/\/login/, { timeout: 10000 });
}

const b = await browser();

// ---------- Client cache: writes and account switches ----------
const meeraCtx = await context(b);
const meera = await meeraCtx.newPage();
// Both leaves in the current India month (shown on the calendar the page opens on).
const sameMonth = (d) => d.slice(0, 7) === todayIST().slice(0, 7);
const firstDay = [3, 4, 5, 6, 7].map(dayInIST).find(sameMonth) || dayInIST(1);
const secondDay = [8, 9, 10, 11].map(dayInIST).find((d) => sameMonth(d) && d !== firstDay) || dayInIST(2);
await step('Setup: Meera has one leave (API) and opens Leave (snapshot kept in memory)', async () => {
  const t = await token(MEERA);
  const r = await fetch(`${API}/leaves`, { method: 'POST', headers: auth(t, { 'Content-Type': 'application/json' }), body: JSON.stringify({ leaveType: 'LOP', startDate: firstDay, endDate: firstDay, reason: 'MEERA-FIRST-LEAVE' }) });
  expect(r.status === 201, `create leave ${r.status} ${JSON.stringify(await json(r)).slice(0, 120)}`);
  await login(meera, MEERA);
  await meera.getByRole('heading', { name: /Good (Morning|Afternoon|Evening), Meera/ }).waitFor({ timeout: 15000 });
  await navigate(meera, '/leave');
  await meera.waitForFunction(() => document.body.innerText.includes('Leave Requests'), null, { timeout: 15000 });
  await meera.waitForTimeout(1500);
  const days = await markedDays(meera);
  expect(days.length === 1, `marked days ${JSON.stringify(days)}`);
  return `calendar shows leave on day ${days[0]} (${firstDay})`;
}, meera);

await step('After applying for leave in the app, Leave never shows the old calendar (cache invalidated)', async () => {
  if (!sameMonth(secondDay)) await meera.getByRole('button', { name: 'Next month' }).click();
  await meera.getByRole('button', { name: String(Number(secondDay.slice(8))), exact: true }).first().click();
  const selects = meera.locator('select');
  for (let i = 0; i < (await selects.count()); i += 1) {
    const vals = await selects.nth(i).locator('option').evaluateAll((os) => os.map((o) => (o.disabled ? '' : o.value)));
    if (vals.includes('LOP')) await selects.nth(i).selectOption('LOP');
  }
  await meera.locator('textarea').first().fill('MEERA-SECOND-LEAVE');
  await meera.getByRole('button', { name: 'Submit Leave Request' }).click();
  await meera.getByText(/submitted/i).first().waitFor({ timeout: 10000 });
  await navigate(meera, '/notifications');
  await meera.waitForTimeout(800);
  // Back to Leave with the server's answer held for 2 s: the old calendar (one leave) must not appear meanwhile.
  const stop = await holdAndWatch(meera, '**/api/leaves/me', 2000, async (p) => (await markedDays(p)).length === 1);
  await navigate(meera, '/leave');
  await meera.waitForTimeout(1800);
  const staleShown = await stop();
  expect(!staleShown, 'the pre-write calendar was shown after applying for leave');
  await meera.waitForFunction(() => [...document.querySelectorAll('button')].filter((b) => /^\d{1,2}\s*\n\s*\S/.test(b.innerText.trim())).length === 2, null, { timeout: 10000 });
  return 'old calendar never shown; both leaves shown once the server answered';
}, meera);

await step("Account switch in the same tab: the next user never sees the previous user's leaves", async () => {
  await signOutUI(meera, 'Meera');
  await login(meera, ACCOUNTS.employee);
  await meera.getByRole('heading', { name: /Good (Morning|Afternoon|Evening), Asha/ }).waitFor({ timeout: 15000 });
  const stop = await holdAndWatch(meera, '**/api/leaves/me', 2000, async (p) => (await markedDays(p)).length > 0);
  await navigate(meera, '/leave');
  await meera.waitForTimeout(1800);
  const leaked = await stop();
  expect(!leaked, "Meera's leaves were shown to Asha");
  await meera.waitForTimeout(800);
  expect((await markedDays(meera)).length === 0, 'Asha sees leave days she does not have');
  const stored = await meera.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }));
  expect(!/MEERA-/.test(stored), 'personal data found in browser storage');
  return 'no leak on screen; nothing personal in session/local storage';
}, meera);

await step('Logout in one tab signs out the other tab of the same browser', async () => {
  const p1 = await meeraCtx.newPage();
  await p1.goto(BASE + '/attendance');
  await p1.getByRole('heading', { name: 'Attendance Logs' }).waitFor({ timeout: 15000 });
  await signOutUI(meera, 'Asha');
  await p1.waitForURL(/\/login/, { timeout: 10000 });
  await p1.goto(BASE + '/leave');
  await p1.waitForTimeout(1500);
  expect(p1.url().includes('/login'), 'second tab still inside the app');
  await p1.close();
}, meera);

// ---------- Across backend instances ----------
await step('Deactivation through instance B is enforced on instance A at once (shared account cache invalidation)', async () => {
  const raviA = await token(ACCOUNTS.other, API);
  expect((await fetch(`${API}/auth/me`, { headers: auth(raviA) })).status === 200, 'ravi not signed in on A');
  const hrB = await token(ACCOUNTS.hr, API_B);
  const emps = (await json(await fetch(`${API_B}/employees?search=Ravi`, { headers: auth(hrB) }))).data;
  const ravi = (Array.isArray(emps) ? emps : []).find((e) => e.firstName === 'Ravi');
  const off = await fetch(`${API_B}/employees/${ravi._id}/status`, { method: 'PATCH', headers: auth(hrB, { 'Content-Type': 'application/json' }), body: JSON.stringify({ status: 'INACTIVE' }) });
  expect(off.status === 200, `deactivate ${off.status}`);
  // Measure how long instance A keeps accepting the account after B's change (polls every 25 ms, max 3 s).
  const tChanged = Date.now();
  let first;
  let accepted = 0;
  for (;;) {
    first = await fetch(`${API}/auth/me`, { headers: auth(raviA) });
    if ([401, 403].includes(first.status) || Date.now() - tChanged > 3000) break;
    accepted += 1;
    await new Promise((r) => setTimeout(r, 25));
  }
  const ms = Date.now() - tChanged;
  expect([401, 403].includes(first.status), `instance A still accepted the deactivated account after 3 s (${first.status})`);
  const on = await fetch(`${API_B}/employees/${ravi._id}/status`, { method: 'PATCH', headers: auth(hrB, { 'Content-Type': 'application/json' }), body: JSON.stringify({ status: 'ACTIVE' }) });
  expect(on.status === 200, `reactivate ${on.status}`);
  const again = await fetch(`${API}/auth/me`, { headers: auth(await token(ACCOUNTS.other, API)) });
  expect(again.status === 200, `reactivated account refused on A (${again.status})`);
  return `instance A refused it ${ms} ms after B's change returned (${accepted} request(s) accepted meanwhile; before: up to 15 s); re-sign-in works after reactivation`;
});

await step('Sign-out everywhere on instance A ends the session on instance B', async () => {
  const tB = await token(MEERA, API_B);
  expect((await fetch(`${API_B}/auth/me`, { headers: auth(tB) })).status === 200, 'not signed in on B');
  await new Promise((r) => setTimeout(r, 1100)); // revocation compares whole seconds
  const tA = await token(MEERA, API);
  const out = await fetch(`${API}/auth/logout-all`, { method: 'POST', headers: auth(tA) });
  expect([200, 204].includes(out.status), `logout-all ${out.status}`);
  let status = 0;
  for (let i = 0; i < 20; i += 1) {
    status = (await fetch(`${API_B}/auth/me`, { headers: auth(tB) })).status;
    if (status === 401) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  expect(status === 401, `instance B still accepted the signed-out token (${status})`);
});

// ---------- Attendance accuracy ----------
await step('Check-in is never shown as recorded before the server confirms it (response held 2 s, phone layout)', async () => {
  const ctx = await context(b, { mobile: true });
  const p = await ctx.newPage();
  try {
    await login(p, ACCOUNTS.other);
    await p.getByRole('button', { name: /CHECK IN/i }).first().waitFor({ timeout: 20000 });
    const stop = await holdAndWatch(p, '**/api/attendance/check-in', 2000, hasText('Checked in successfully'));
    const t0 = Date.now();
    await p.getByRole('button', { name: /CHECK IN/i }).first().click();
    await p.getByText('Checked in successfully').waitFor({ timeout: 15000 });
    const shownAfter = Date.now() - t0;
    const early = await stop();
    expect(!early && shownAfter >= 1900, `success shown after ${shownAfter} ms (before the server answered)`);
    await p.screenshot({ path: `${OUT}mobile-checked-in.png` });
    return `confirmation shown ${shownAfter} ms after the tap (server held 2000 ms)`;
  } finally {
    await ctx.close();
  }
});

await step("Timezone: today's record is keyed to the India date and shown in IST", async () => {
  const t = await token(ACCOUNTS.other);
  const body = await json(await fetch(`${API}/attendance/me/today`, { headers: auth(t) }));
  const rec = body.data?.attendance ?? body.data;
  expect(rec?.checkIn, `no check-in today: ${JSON.stringify(body).slice(0, 120)}`);
  const recordDate = new Date(rec.date).toISOString().slice(0, 10);
  expect(recordDate === todayIST(), `record date ${recordDate} ≠ India date ${todayIST()}`);
  const ist = new Date(rec.checkIn.timestamp).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
  return `record date ${recordDate}, check-in ${ist} IST`;
});

await step('Concurrency: 12 simultaneous check-ins (6 per instance) record exactly one', async () => {
  const t = await token(MEERA);
  const res = await Promise.all(Array.from({ length: 12 }, (_, i) => fetch(`${i % 2 ? API_B : API}/attendance/check-in`, { method: 'POST', headers: auth(t, { 'Content-Type': 'application/json' }), body: JSON.stringify(OFFICE) })));
  const codes = res.map((r) => r.status);
  expect(codes.filter((c) => c === 200).length === 1, `200s: ${codes.join(',')}`);
  expect(codes.filter((c) => c === 409).length === 11, `409s: ${codes.join(',')}`);
  return codes.sort().join(',');
});

await step('Connection load: 20 concurrent database-backed requests over both instances, no errors', async () => {
  const t = await token(ACCOUNTS.hr);
  const paths = ['/auth/me', '/attendance/me/today', '/leaves/me', '/notifications?limit=10', '/employees?limit=5'];
  const t0 = Date.now();
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(`${i % 2 ? API_B : API}${paths[i % paths.length]}`, { headers: auth(t) }).then((r) => r.status).catch(() => 'ERR')));
  const bad = res.filter((s) => s === 'ERR' || s >= 400);
  expect(!bad.length, `errors: ${bad.join(',')}`);
  return `20 requests in ${Date.now() - t0} ms`;
});

await b.close();
const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status.padEnd(6)} ${String(r.ms).padStart(6)}ms  ${r.name}${r.note ? `  — ${r.note}` : ''}${r.error ? `  — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed`);
fs.writeFileSync(`${OUT}cache-session-results.json`, JSON.stringify(results, null, 2));
process.exitCode = passed === results.length ? 0 : 1;
