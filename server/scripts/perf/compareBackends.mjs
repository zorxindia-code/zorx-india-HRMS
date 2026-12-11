// Compares API response times of one or more backends with the same READ-ONLY
// requests (nothing is ever written).
//
//   node scripts/perf/compareBackends.mjs https://api.zorxindia.online https://api-staging.zorxindia.online
//   PERF_TOKEN_<n>=<access token> … adds authenticated read-only calls for backend n (1-based);
//     get one from DevTools → Network → any /api call → Authorization header (it expires in 15 min).
//   PERF_RUNS=20 (default) requests per endpoint; the first request is reported separately ("first").
//
// Reports first-request time and, for the rest, median / p90 / max in ms, plus the
// server's own time (Server-Timing "app") and any non-2xx/401 answers.
const bases = process.argv.slice(2);
if (!bases.length) {
  console.error('usage: node scripts/perf/compareBackends.mjs <baseUrl> [<baseUrl> …]');
  process.exit(1);
}
const RUNS = Number(process.env.PERF_RUNS) || 20;
const PUBLIC = ['/health', '/api/version', '/api/auth/me']; // the last answers 401 without a token: auth path, no data
const AUTHED = ['/api/auth/me', '/api/attendance/me/today', '/api/leaves/me', '/api/notifications?limit=10'];

const pct = (xs, p) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
async function time(url, headers) {
  const t0 = performance.now();
  const res = await fetch(url, { headers, cache: 'no-store' });
  await res.arrayBuffer();
  const ms = performance.now() - t0;
  const app = Number((res.headers.get('server-timing') || '').match(/app;dur=([\d.]+)/)?.[1]) || null;
  return { ms, status: res.status, app, platform: res.headers.get('x-vercel-id') ? 'vercel' : res.headers.get('x-render-origin-server') ? 'render' : '?' };
}

for (const [i, base] of bases.entries()) {
  const token = process.env[`PERF_TOKEN_${i + 1}`];
  const paths = token ? [...PUBLIC.slice(0, 2), ...AUTHED] : PUBLIC;
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  console.log(`\n${base}${token ? ' (authenticated, read-only)' : ''}`);
  console.log('endpoint'.padEnd(30), 'first'.padStart(7), 'median'.padStart(7), 'p90'.padStart(7), 'max'.padStart(7), 'app-med'.padStart(8), ' status/platform');
  for (const path of paths) {
    const samples = [];
    for (let r = 0; r < RUNS; r += 1) samples.push(await time(base.replace(/\/+$/, '') + path, headers).catch((e) => ({ ms: NaN, status: `ERR ${e.cause?.code || e.message}` })));
    const [first, ...rest] = samples;
    const ms = rest.map((s) => s.ms).filter(Number.isFinite);
    const apps = rest.map((s) => s.app).filter(Boolean);
    const statuses = [...new Set(samples.map((s) => s.status))].join(',');
    const f = (n) => (Number.isFinite(n) ? n.toFixed(0) : '—').padStart(7);
    console.log(path.padEnd(30), f(first.ms), f(pct(ms, 50)), f(pct(ms, 90)), f(Math.max(...ms)), (apps.length ? pct(apps, 50).toFixed(1) : '—').padStart(8), ` ${statuses}/${first.platform}`);
  }
}
