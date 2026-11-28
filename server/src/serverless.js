// Vercel Function (Express framework preset, Fluid compute): the SAME Express app
// as Render (src/app.js) — same routes, middleware, responses — with the
// process-level start-up replaced by per-instance, on-demand pieces:
//
//  - MongoDB: one connection per instance, opened by the first API request and
//    shared by every later (and concurrent) request; a failed attempt is retried
//    by the next request instead of exiting the process (createDatabaseGate).
//  - Pool: attachDatabasePool lets idle connections close before the instance is
//    suspended, so suspended instances do not hold Atlas connections open.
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

export function createServerlessApp({ connect = connectDB, attach = attachDatabasePool } = {}) {
  const gate = createDatabaseGate({
    connect,
    onConnected: (connection) => {
      trackDatabasePool(connection || mongoose.connection, attach);
      console.log(`[server] ZORX INDIA API ready on ${isVercel() ? `Vercel (${process.env.VERCEL_REGION || 'region unknown'})` : 'serverless entry'} (${env.nodeEnv})`);
      logRuntimeConfig();
    },
  });
  // Connected → null (straight to the route); otherwise the shared connection attempt.
  const app = createApp({ ensureDb: () => (gate.connected ? null : gate.ensure()) });
  return { app, gate };
}

const { app } = createServerlessApp();

export default app;
