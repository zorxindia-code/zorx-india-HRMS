import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import mongoSanitize from 'express-mongo-sanitize';

import { env, isTest } from './config/env.js';
import routes from './routes/index.js';
import { notFoundHandler, errorHandler } from './middleware/errorHandler.js';
import { PROFILE_PICTURES_DIR } from './services/fileStorageService.js';
import { createApiLimiter } from './middleware/apiRateLimit.js';
import { createLoadShedder } from './middleware/loadShedding.js';
import { isAllowedOrigin } from './utils/origins.js';
import { deploymentInfo, isVercel } from './config/runtime.js';
import { vercelClientIp, VERCEL_TRUST_PROXY } from './middleware/clientIp.js';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';

// Informational only — never allowed to stop the API from starting (e.g. a bundle without package.json).
const SERVER_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return process.env.npm_package_version || null;
  }
})();
const STARTED_AT = new Date().toISOString();

/** "1" → 1 (hop count), "true"/"false" → boolean, anything else → Express trust string (e.g. "loopback, 10.0.0.0/8"). */
function parseTrustProxy(value) {
  const v = String(value).trim();
  if (/^\d+$/.test(v)) return Number(v);
  if (v === 'true' || v === 'false') return v === 'true';
  return v;
}

/**
 * Database readiness — health checks and the version endpoint never wait for it.
 * `dbReady` (Render, server.js): a promise for the connection opened at start-up.
 * `ensureDb` (Vercel, serverless.js): called per request; returns null when the
 * instance is already connected (no extra work), otherwise a promise — it
 * connects on the first request of an instance, shares one attempt between
 * concurrent requests, and retries after a failure.
 * Either way API requests wait (up to DB_WAIT_MS) instead of failing, then get
 * 503 SERVER_STARTING (with Retry-After) — the response the app already handles.
 */
const DB_WAIT_MS = 30_000;

function waitForDatabase(promise, res, next) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('db wait timeout')), DB_WAIT_MS);
  });
  Promise.race([promise, timeout])
    .then(() => next())
    .catch(() => {
      res.setHeader('Retry-After', '5');
      res.status(503).json({ success: false, code: 'SERVER_STARTING', message: 'The server is starting up. Please try again in a moment.' });
    })
    .finally(() => clearTimeout(timer));
}

export function createApp({ dbReady = null, ensureDb = null, beforeDb = null } = {}) {
  const app = express();

  // Render (and most PaaS hosts) terminate TLS at a reverse proxy — without this,
  // req.protocol always reports "http", which would bake wrong http:// URLs into
  // stored profile picture links.
  // It also decides which X-Forwarded-For entry becomes req.ip, which Company
  // Wi-Fi attendance relies on — set TRUST_PROXY to match the real proxy chain.
  if (isVercel()) {
    // Vercel: client IP from Vercel's own header only (middleware/clientIp.js).
    app.set('trust proxy', VERCEL_TRUST_PROXY);
    app.use(vercelClientIp);
  } else {
    app.set('trust proxy', parseTrustProxy(env.attendanceNetwork.trustProxy));
  }

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(
    cors({
      origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin)),
      credentials: true,
      // Lets the browser read export filenames (reports CSV/PDF) and Retry-After (503 SERVER_BUSY) across origins.
      exposedHeaders: ['Content-Disposition', 'X-Request-Id', 'Server-Timing', 'Retry-After'],
      optionsSuccessStatus: 204,
    })
  );
  // API responses are private, live data (attendance, leave balances…): never
  // let a browser, proxy or CDN reuse one. /uploads stays cacheable (served below).
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    // Timing instrumentation: total server time per API call, shown in the browser's
    // DevTools (Network → Timing) as "app" — no effect on the response body.
    const started = process.hrtime.bigint();
    // Request id for tracing one call through the logs: Cloudflare's ray id (Render), Vercel's request id, or a new one.
    req.id = req.get('cf-ray') || req.get('x-vercel-id') || crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    const json = res.json.bind(res);
    res.json = (body) => {
      if (!res.headersSent) res.setHeader('Server-Timing', `app;dur=${(Number(process.hrtime.bigint() - started) / 1e6).toFixed(1)}`);
      return json(body);
    };
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(mongoSanitize());

  if (!isTest) {
    // Production log line = Apache "combined" + response time, to spot slow requests in Render logs.
    // Never logs headers or bodies (tokens, cookies, passwords stay out of the logs).
    morgan.token('rid', (req) => req.id || '-');
    app.use(morgan(env.nodeEnv === 'production' ? ':remote-addr - :remote-user [:date[clf]] ":method :url HTTP/:http-version" :status :res[content-length] ":referrer" ":user-agent" :response-time ms rid=:rid' : 'dev'));
  }

  // Per signed-in user (not per IP: the office shares one IP) — see apiRateLimit.js.
  const apiLimiter = createApiLimiter({ skip: () => env.nodeEnv === 'development' });
  app.use('/api', apiLimiter);

  app.get('/health', (req, res) => {
    res.json({ success: true, status: 'ok', message: 'ZORX INDIA API is running.' });
  });

  app.get('/api/health', (req, res) => {
    res.json({ success: true, status: 'ok', message: 'ZORX INDIA API is running.' });
  });

  // Deployment fingerprint (no secrets): which commit this backend runs and on which
  // platform (Render sets RENDER_GIT_*, Vercel VERCEL_GIT_*; GIT_COMMIT elsewhere).
  // `platform` tells after the DNS cut-over which host answered api.zorxindia.online.
  app.get('/api/version', (req, res) => {
    const { commit, branch, platform } = deploymentInfo();
    res.json({ success: true, version: SERVER_VERSION, commit, branch, platform, startedAt: STARTED_AT });
  });

  // Profile pictures only — intentionally public (rendered as <img> across the
  // app), unlike the private/authenticated employee document downloads.
  app.use('/uploads/profile-pictures', express.static(PROFILE_PICTURES_DIR, { maxAge: '7d' }));

  // Overload protection (Vercel only by default) — before any database work; see loadShedding.js.
  let lastShedLog = 0;
  app.use(
    '/api',
    createLoadShedder({
      onShed: ({ inFlight, shed }) => {
        if (isTest || Date.now() - lastShedLog < 10_000) return; // at most one log line per 10 s
        lastShedLog = Date.now();
        console.warn(`[overload] refused with 503 (in flight ${inFlight}, refused so far ${shed})`);
      },
    })
  );

  // Serverless: counts requests so an idle instance can close its database client (serverless.js).
  if (beforeDb) app.use('/api', beforeDb);

  if (ensureDb) {
    app.use('/api', (req, res, next) => {
      const pending = ensureDb();
      if (!pending) return next();
      waitForDatabase(pending, res, next);
    });
  } else if (dbReady) {
    let connected = false;
    dbReady.then(() => (connected = true), () => {});
    app.use('/api', (req, res, next) => {
      if (connected) return next();
      waitForDatabase(dbReady, res, next);
    });
  }

  app.use('/api', routes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
