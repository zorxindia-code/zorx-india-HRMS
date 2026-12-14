// Browser audit of the real web app against the perf lab (perfServer.js).
//   node scripts/perf/pageAudit.mjs [label]   → prints JSON and writes perf-<label>.json
// Needs: client built with VITE_API_URL=http://localhost:5077/api and served on :4173
// (vite preview), playwright-core (from e2e/node_modules), Chrome (PERF_CHROME).
//
// Per page, measured in a real Chrome:
//  - cold load (new browser context, empty cache): FCP, LCP, CLS, JS/CSS bytes, API calls
//  - in-app navigation (client-side route change, as a user clicks the menu): time until
//    the page's API calls have finished, number of API calls, duplicates
//  - JS heap after the whole tour, long tasks, slowest interaction (Event Timing ≈ INP)
import fs from 'node:fs';
import { createRequire } from 'node:module';
const req = createRequire(new URL('../../../e2e/package.json', import.meta.url).pathname);
const { chromium } = req('playwright-core');

const BASE = process.env.PERF_WEB || 'http://localhost:4173';
const API = process.env.PERF_API || 'http://localhost:5077';
const CHROME = process.env.PERF_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const label = process.argv[2] || 'run';
const accounts = await (await fetch(`${API}/__perf/accounts`)).json();

const EMPLOYEE_PAGES = ['/', '/attendance', '/leave', '/notifications', '/profile', '/payslips', '/announcements', '/tasks', '/'];
const ADMIN_PAGES = ['/admin', '/admin/employees', '/admin/attendance', '/admin/leaves', '/admin/reports', '/admin/payslips', '/admin/audit-logs', '/admin'];

const VITALS = `
  window.__vitals = { lcp: 0, cls: 0, longTasks: 0, longTaskMs: 0, maxEvent: 0 };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__vitals.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__vitals.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__vitals.longTasks++; window.__vitals.longTaskMs += e.duration; } }).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__vitals.maxEvent = Math.max(window.__vitals.maxEvent, e.duration); }).observe({ type: 'event', buffered: true, durationThreshold: 16 });
`;

function tracker(page) {
  const calls = [];
  let inflight = 0;
  let lastChange = Date.now();
  page.on('request', (r) => {
    if (!r.url().includes('/api/')) return;
    inflight += 1;
    lastChange = Date.now();
    calls.push({ url: r.url().replace(/^https?:\/\/[^/]+/, '').replace(/[0-9a-f]{24}/g, ':id'), method: r.method(), t0: Date.now() });
  });
  const done = (r) => {
    if (!r.url().includes('/api/')) return;
    inflight -= 1;
    lastChange = Date.now();
    const c = [...calls].reverse().find((x) => x.url === r.url().replace(/^https?:\/\/[^/]+/, '').replace(/[0-9a-f]{24}/g, ':id') && !x.ms);
    if (c) c.ms = Date.now() - c.t0;
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return {
    calls,
    reset: () => calls.splice(0),
    // settled = no API call in flight for 400 ms (and at least `min` ms passed)
    settled: async (min = 300, max = 20000) => {
      const start = Date.now();
      await new Promise((r) => setTimeout(r, min));
      while (Date.now() - start < max && (inflight > 0 || Date.now() - lastChange < 400)) await new Promise((r) => setTimeout(r, 25));
      return Math.max(0, lastChange - start); // time until the last API call finished
    },
  };
}

const summarize = (calls) => {
  const keys = calls.map((c) => `${c.method} ${c.url}`);
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
  const t0 = calls.length ? Math.min(...calls.map((c) => c.t0)) : 0;
  return { apiCalls: calls.length, duplicates: dup.length, duplicateList: [...new Set(dup)], calls: keys, waterfall: calls.map((c) => `+${c.t0 - t0}ms ${c.ms ?? '?'}ms ${c.method} ${c.url}`) };
};

async function tour(browser, email, pages, mobile) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1366, height: 900 } });
  await ctx.grantPermissions(['geolocation'], { origin: BASE });
  await ctx.setGeolocation({ latitude: 10.991401, longitude: 76.442772, accuracy: 10 });
  await ctx.addInitScript(VITALS);
  const page = await ctx.newPage();
  const t = tracker(page);
  const bytes = { js: 0, css: 0, img: 0, other: 0 };
  page.on('response', async (r) => {
    const type = r.request().resourceType();
    const len = Number((await r.allHeaders())['content-length'] || 0);
    if (type === 'script') bytes.js += len;
    else if (type === 'stylesheet') bytes.css += len;
    else if (type === 'image') bytes.img += len;
  });
  const out = { email, mobile, steps: [] };

  // 1) cold login page load
  const t0 = Date.now();
  await page.goto(`${BASE}/login`, { waitUntil: 'load' });
  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0];
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return { ttfb: Math.round(n.responseStart), domContentLoaded: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), fcp: Math.round(fcp?.startTime || 0) };
  });
  await page.waitForTimeout(500);
  out.loginPage = { ...nav, lcp: Math.round(await page.evaluate(() => window.__vitals.lcp)), wallMs: Date.now() - t0, transferredJsKB: Math.round(bytes.js / 1024), transferredCssKB: Math.round(bytes.css / 1024) };

  // 2) sign in → landing page ready
  t.reset();
  const s0 = Date.now();
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(accounts.password);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 });
  await t.settled(500);
  out.signIn = { readyMs: Date.now() - s0, ...summarize(t.calls) };

  // 3) in-app navigation tour, twice: first visits, then revisits ("cached navigation").
  // contentMs = until the main area shows no skeleton (.animate-pulse) and no "Loading…" loader.
  const contentVisible = () =>
    page.evaluate(() => {
      const main = document.querySelector('main');
      if (!main || !main.children.length) return false;
      if (main.querySelector('.animate-pulse')) return false;
      return ![...main.querySelectorAll('p')].some((p) => /^Loading/.test(p.textContent || ''));
    });
  out.revisits = [];
  for (const lap of [out.steps, out.revisits]) {
    for (const path of pages.slice(1)) {
      t.reset();
      const n0 = Date.now();
      await page.evaluate((p) => {
        window.history.pushState({}, '', p);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }, path);
      let contentMs = null;
      while (Date.now() - n0 < 20000) {
        if (await contentVisible()) {
          contentMs = Date.now() - n0;
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      const lastApi = await t.settled(300);
      lap.push({ path, contentMs, readyMs: Math.max(lastApi, 0), wallMs: Date.now() - n0, ...summarize(t.calls) });
    }
  }

  // 4) reload (session restore) of the landing page
  t.reset();
  const r0 = Date.now();
  await page.goto(`${BASE}${pages[0]}`, { waitUntil: 'load' });
  await t.settled(500);
  out.reload = { readyMs: Date.now() - r0, ...summarize(t.calls) };

  const v = await page.evaluate(() => window.__vitals);
  out.vitals = { lcp: Math.round(v.lcp), cls: +v.cls.toFixed(3), longTasks: v.longTasks, longTaskMs: Math.round(v.longTaskMs), slowestInteractionMs: Math.round(v.maxEvent) };
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  out.heapMB = +(heap.usedSize / 1048576).toFixed(1);
  out.totalTransferredJsKB = Math.round(bytes.js / 1024);
  await ctx.close();
  return out;
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const result = {
  label,
  at: new Date().toISOString(),
  employeeDesktop: await tour(browser, accounts.employees[0], EMPLOYEE_PAGES, false),
  employeeMobile: await tour(browser, accounts.employees[1], EMPLOYEE_PAGES, true),
  adminDesktop: await tour(browser, accounts.admin, ADMIN_PAGES, false),
};
await browser.close();
const server = await (await fetch(`${API}/__perf/log`)).json();
result.serverLog = server;
fs.writeFileSync(new URL(`./perf-${label}.json`, import.meta.url), JSON.stringify(result, null, 2));

const line = (name, s) => `${name.padEnd(26)}${s.contentMs != null ? ` content ${String(s.contentMs).padStart(5)} ms ·` : ''} ready ${String(s.readyMs).padStart(5)} ms · API ${String(s.apiCalls).padStart(2)} · dup ${s.duplicates}${s.duplicateList?.length ? ' (' + s.duplicateList.join(', ') + ')' : ''}`;
for (const key of ['employeeDesktop', 'employeeMobile', 'adminDesktop']) {
  const r = result[key];
  console.log(`\n== ${key}  login page: FCP ${r.loginPage.fcp} · LCP ${r.loginPage.lcp} · JS ${r.loginPage.transferredJsKB} KB · CSS ${r.loginPage.transferredCssKB} KB`);
  console.log(line('sign in → landing', r.signIn));
  for (const s of r.steps) console.log(line(s.path, s));
  console.log('  -- revisits');
  for (const s of r.revisits) console.log(line(s.path, s));
  console.log(line('reload (session restore)', r.reload));
  console.log(`vitals ${JSON.stringify(r.vitals)} · heap ${r.heapMB} MB · JS total ${r.totalTransferredJsKB} KB`);
}
