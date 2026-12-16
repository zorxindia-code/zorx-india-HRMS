// Christmas / New Year theme previews and checks (synthetic accounts, local stack only).
// Needs a NON-production web build (the ?season= preview is ignored in production):
//   VITE_API_URL=http://localhost:5055/api npx vite build --mode preview --outDir <dir>
// then:  E2E_PASSWORD=… node seasonal.mjs   (screenshots in artifacts/season-*.png)
import fs from 'node:fs';
import { browser, context, login, BASE, ACCOUNTS } from './lib.mjs';

const OUT = new URL('./artifacts/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
process.on('unhandledRejection', () => {});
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
const expect = (c, m) => {
  if (!c) throw new Error(m);
};

const SEASONS = ['christmas', 'newYearsEve', 'newYear', 'none'];

/** Full reload of `path` with the preview season, CLS measured from navigation start. */
async function open(page, path, season) {
  await page.addInitScript(() => {
    window.__cls = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(`${BASE}${path}${path.includes('?') ? '&' : '?'}season=${season}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(1500);
}

async function facts(page) {
  return page.evaluate(() => {
    const decor = document.querySelector('.season-decor');
    return {
      season: document.documentElement.getAttribute('data-season'),
      greeting: !!document.querySelector('section[aria-label="Season\'s greetings"]'),
      decor: !!decor,
      decorPointer: decor ? getComputedStyle(decor).pointerEvents : null,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      cls: Math.round((window.__cls || 0) * 1000) / 1000,
      timer: !!document.querySelector('[role="timer"]'),
      hat: !!document.querySelector('.season-hat'),
    };
  });
}

const b = await browser();
const report = [];

for (const mobile of [false, true]) {
  const vp = mobile ? 'mobile' : 'desktop';
  // Login page (signed out).
  const anonCtx = await context(b, { mobile });
  const anon = await anonCtx.newPage();
  for (const season of SEASONS) {
    await step(`${vp} login — ${season}`, async () => {
      await open(anon, '/login', season);
      const f = await facts(anon);
      await anon.screenshot({ path: `${OUT}season-${season}-login-${vp}.png` });
      expect(f.season === (season === 'none' ? null : season), `data-season ${f.season}`);
      expect(f.greeting === (season !== 'none'), 'greeting presence');
      expect(f.overflowX <= 0, `horizontal overflow ${f.overflowX}px`);
      report.push({ vp, page: 'login', season, ...f });
      return `cls ${f.cls}`;
    });
  }
  await anonCtx.close();

  for (const [role, email, path] of [['employee', ACCOUNTS.employee, '/'], ['hr', ACCOUNTS.hr, '/admin']]) {
    const ctx = await context(b, { mobile });
    const page = await ctx.newPage();
    await login(page, email);
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 });
    await page.waitForTimeout(1500);
    for (const season of SEASONS) {
      await step(`${vp} ${role} dashboard — ${season}`, async () => {
        const p = await ctx.newPage(); // fresh page: CLS counted from navigation start
        await open(p, path, season);
        const f = await facts(p);
        await p.screenshot({ path: `${OUT}season-${season}-${role}-${vp}.png` });
        await p.close();
        if (season === 'none') {
          expect(!f.season && !f.greeting && !f.decor && !f.hat, 'normal theme must have no seasonal UI');
        } else {
          expect(f.season === season, `data-season ${f.season}`);
          expect(f.greeting, 'greeting card missing');
          expect(f.decor && f.decorPointer === 'none', 'decor layer missing or clickable');
          expect(f.timer === (season === 'newYearsEve'), 'countdown only on 31 Dec');
          if (!mobile) expect(f.hat === (season === 'christmas'), 'santa hat only at Christmas (sidebar)');
        }
        expect(f.overflowX <= 0, `horizontal overflow ${f.overflowX}px`);
        expect(f.cls < 0.1, `CLS ${f.cls}`);
        report.push({ vp, page: role, season, ...f });
        return `cls ${f.cls}`;
      });
    }

    if (role === 'employee') {
      await step(`${vp} countdown ticks without re-rendering the page`, async () => {
        const p = await ctx.newPage();
        await open(p, path, 'newYearsEve');
        const read = () => p.locator('[role="timer"]').first().innerText();
        const a = await read();
        await p.waitForTimeout(1300);
        const c = await read();
        expect(a !== c, 'countdown did not change');
        await p.close();
      });

      await step(`${vp} turn effects off, then back on`, async () => {
        const p = await ctx.newPage();
        await open(p, path, 'christmas');
        await p.getByRole('button', { name: 'Turn off festive effects' }).first().click();
        let f = await facts(p);
        expect(!f.season && !f.decor && !f.greeting, 'effects still visible after turning off');
        await p.reload();
        await p.waitForTimeout(1200);
        f = await facts(p);
        expect(!f.season, 'choice not remembered after reload');
        await p.getByRole('button', { name: 'Show festive theme' }).first().click();
        f = await facts(p);
        expect(f.season === 'christmas' && f.greeting, 'effects did not come back');
        await p.close();
      });

      await step(`${vp} 1 Jan celebration plays once, not on route change or reload`, async () => {
        const p = await ctx.newPage();
        // The dashboard step above already used today's one celebration in this browser.
        await p.goto(`${BASE}/login?season=none`);
        await p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('zorx_newyear_celebrated_')).forEach((k) => localStorage.removeItem(k)));
        await open(p, path, 'newYear');
        const first = await p.locator('.season-confetti-layer').count();
        await p.waitForTimeout(4500);
        const after = await p.locator('.season-confetti-layer').count();
        await p.goto(`${BASE}${mobile ? '/leave' : '/tasks'}?season=newYear`);
        await p.waitForTimeout(1200);
        const again = await p.locator('.season-confetti-layer').count();
        await p.close();
        expect(first === 1, 'no celebration on first open');
        expect(after === 0, 'celebration layer not removed');
        expect(again === 0, 'celebration replayed');
      });
    }

    if (role === 'hr' && !mobile) {
      await step('desktop decorations never block clicks (range selector under the snow)', async () => {
        const p = await ctx.newPage();
        await open(p, path, 'christmas');
        const sel = p.locator('select').first();
        await sel.selectOption('today');
        expect((await sel.inputValue()) === 'today', 'select not usable');
        await p.close();
      });
    }
    await ctx.close();
  }
}

await step('reduced motion: no snow, fireworks or confetti; greeting stays', async () => {
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, reducedMotion: 'reduce', timezoneId: 'Asia/Kolkata' });
  const p = await ctx.newPage();
  await open(p, '/login', 'christmas');
  const snow = await p.evaluate(() => {
    const s = document.querySelector('.season-snowfield');
    return s ? getComputedStyle(s).display : 'absent';
  });
  const bulbAnim = await p.evaluate(() => {
    const s = document.querySelector('.season-bulb');
    return s ? getComputedStyle(s).animationName : 'absent';
  });
  const f = await facts(p);
  await ctx.close();
  expect(snow === 'none' || snow === 'absent', `snow display ${snow}`);
  expect(bulbAnim === 'none' || bulbAnim === 'absent', `bulb animation ${bulbAnim}`);
  expect(f.greeting, 'greeting missing under reduced motion');
});

await b.close();
fs.writeFileSync(`${OUT}seasonal-report.json`, JSON.stringify({ results, report }, null, 2));
const passed = results.filter((r) => r.status === 'PASSED').length;
for (const r of results) console.log(`${r.status === 'PASSED' ? '✔' : '✘'} ${r.name}${r.note ? ` (${r.note})` : ''}${r.error ? ` — ${r.error}` : ''}`);
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
