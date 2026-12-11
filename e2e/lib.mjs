import { chromium } from 'playwright-core';

// Everything comes from the environment (see e2e/README.md); defaults = the local stack.
export const BASE = (process.env.E2E_BASE_URL || 'http://localhost:5173').replace(/\/+$/, '');
export const API = (process.env.E2E_API_URL || 'http://localhost:5055/api').replace(/\/+$/, '');
export const PASSWORD = process.env.E2E_PASSWORD || '';
export const ACCOUNTS = {
  hr: process.env.E2E_HR_EMAIL || 'hr@e2e.test',
  employee: process.env.E2E_EMPLOYEE_EMAIL || 'asha@e2e.test',
  other: process.env.E2E_OTHER_EMAIL || 'ravi@e2e.test',
};
if (!PASSWORD) throw new Error('Set E2E_PASSWORD (the synthetic accounts\' password).');

/** Chromium: E2E_CHROME (path to a Chrome/Chromium binary), else Playwright's own install. */
export async function browser() {
  return chromium.launch(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : {});
}

/** New context at the office location (GPS check-in) with geolocation allowed. */
export async function context(b, { mobile = false } = {}) {
  return b.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1366, height: 900 },
    geolocation: { latitude: 10.991401, longitude: 76.442772, accuracy: 20 },
    permissions: ['geolocation'],
    timezoneId: 'Asia/Kolkata',
    acceptDownloads: true,
  });
}

export async function login(page, email, password = PASSWORD) {
  await page.goto(`${BASE}/login`);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('button[type="submit"]').click();
}

/** Visible headings and buttons, for exploring a page. */
export async function outline(page) {
  return page.evaluate(() => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const t = (el) => (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    return {
      url: location.pathname,
      headings: [...document.querySelectorAll('h1,h2,h3')].filter(vis).map(t).filter(Boolean).slice(0, 15),
      buttons: [...document.querySelectorAll('button,a[role=button]')].filter(vis).map(t).filter(Boolean).slice(0, 40),
      links: [...document.querySelectorAll('nav a, aside a')].filter(vis).map((a) => `${t(a)} -> ${a.getAttribute('href')}`).slice(0, 40),
    };
  });
}
