// Vercel Function (Express framework preset, Fluid compute): the SAME Express app
// as Render (src/app.js) — same routes, middleware, responses — with the
// process-level start-up replaced by per-instance, on-demand pieces:
//
//  - MongoDB: one connection per instance, opened by the first API request and
//    shared by every later (and concurrent) request; a failed attempt is retried
//    by the next request instead of exiting the process (createDatabaseGate).
//  - Pool: attachDatabasePool lets idle connections close before the instance is
//    suspended, so suspended instances do not hold Atlas connections open.
//  - Idle close: the driver's replica-set MONITORING sockets (one per member) are
//    not pooled, so attachDatabasePool never closes them. Measured on staging: a
//    burst of 40 requests to a cold function started ~38 instances, and their
//    sockets stayed open on Atlas for minutes after the traffic stopped (M0 allows
//    500). So an instance with no API request for DB_IDLE_CLOSE_MS closes its whole
//    client (pool + monitors), kept awake for that with waitUntil; the next
//    request reconnects (~0.5 s).
//  - No start-up migrations / collection creation (they ran on Render already and
//    are idempotent housekeeping): nothing runs per cold start except the connect.
//  - No timers, cron jobs or background workers exist in this app, so there is
//    nothing that could run twice across instances.
import mongoose from 'mongoose';
import { attachDatabasePool } from '@vercel/functions';
import { createApp } from './app.js';
import { connectDB, createDatabaseGate } from './config/db.js';
import { env } from './config/env.js';
import { isVercel } from './config/runtime.js';
import { logRuntimeConfig } from './config/startupLog.js';

/** Registers the driver's pool with Vercel (no-op off Vercel or for an unsupported client). */
export function trackDatabasePool(connection = mongoose.connection, attach = attachDatabasePool) {
  if (!isVercel()) return false;
  attach(connection.getClient());
  return true;
}

/** DB_IDLE_CLOSE_MS: default 15000 on Vercel, 0 (= never close) elsewhere. */
export function idleCloseMsFromEnv(onVercel = isVercel()) {
  const raw = process.env.DB_IDLE_CLOSE_MS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return onVercel ? 15_000 : 0;
}

/** The current invocation's waitUntil, captured while the request is in progress (null off Vercel). */
export function captureVercelWaitUntil() {
  const context = globalThis[Symbol.for('@vercel/request-context')]?.get?.();
  return context?.waitUntil ? context.waitUntil.bind(context) : null;
}

/**
 * Counts API requests in flight; when the instance has been idle for `idleMs`,
 * calls `close()`. No timers run while a serverless instance is suspended, so
 * every request registers a keep-alive promise with its own invocation's
 * waitUntil — captured at the START of the request, because outside the request
 * context Vercel's waitUntil is a silent no-op. The promise settles when a newer
 * request takes over, or when the idle window ends and the close has finished.
 * idleMs 0 = off.
 */
export function createIdleCloser({ idleMs, close, captureWaitUntil = captureVercelWaitUntil }) {
  let inFlight = 0;
  let timer = null;
  const keepAlive = new Set(); // resolvers of requests still holding their instance awake
  const releaseKeepAlive = () => {
    for (const resolve of keepAlive) resolve();
    keepAlive.clear();
  };
  const disarm = () => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
  };
  const arm = () => {
    timer = setTimeout(async () => {
      timer = null;
      try {
        if (inFlight === 0) await close();
      } finally {
        if (inFlight === 0) releaseKeepAlive();
      }
    }, idleMs);
  };
  const middleware = (req, res, next) => {
    if (!idleMs) return next();
    inFlight += 1;
    disarm();
    releaseKeepAlive(); // this request now keeps the instance awake
    const waitUntil = captureWaitUntil();
    if (waitUntil) {
      const held = new Promise((resolve) => keepAlive.add(resolve));
      try {
        waitUntil(held);
      } catch {
        // no invocation to extend: the timer still runs while the instance is awake
      }
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight -= 1;
      if (inFlight === 0) arm();
    };
    res.on('finish', release);
    res.on('close', release);
    next();
  };
  middleware.stats = () => ({ inFlight, armed: Boolean(timer), held: keepAlive.size });
  return middleware;
}

export function createServerlessApp({ connect = connectDB, attach = attachDatabasePool, idleMs = idleCloseMsFromEnv(), captureWaitUntil = captureVercelWaitUntil } = {}) {
  let closes = 0;
  const gate = createDatabaseGate({
    // Every (re)connect creates a new MongoClient: register each one with Vercel.
    connect: async () => {
      const connection = await connect();
      trackDatabasePool(connection || mongoose.connection, attach);
      return connection;
    },
    onConnected: () => {
      console.log(`[server] ZORX INDIA API ready on ${isVercel() ? `Vercel (${process.env.VERCEL_REGION || 'region unknown'})` : 'serverless entry'} (${env.nodeEnv})`);
      logRuntimeConfig();
    },
  });
  const idleCloser = createIdleCloser({
    idleMs,
    captureWaitUntil,
    close: async () => {
      if (await gate.close()) {
        closes += 1;
        if (closes <= 3 || closes % 50 === 0) console.log(`[db] idle for ${idleMs} ms: connection closed (close #${closes})`);
      }
    },
  });
  // Connected → null (straight to the route); otherwise the shared connection attempt.
  const app = createApp({ ensureDb: () => (gate.connected ? null : gate.ensure()), beforeDb: idleCloser });
  return { app, gate, idleCloser };
}

const { app } = createServerlessApp();

export default app;
