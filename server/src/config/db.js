import mongoose from 'mongoose';
import { env } from './env.js';
import { isVercel } from './runtime.js';
import * as models from '../models/index.js';

const positiveInt = (name) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
};

/**
 * Connection options. On Render nothing changes unless a variable is set (driver
 * defaults, as before). On Vercel many short-lived function instances may each
 * hold a pool, so the defaults are small and idle connections are closed quickly
 * (attachDatabasePool in serverless.js keeps the instance alive until they are),
 * and a missing database fails within seconds instead of 30.
 *  MONGO_MAX_POOL_SIZE                 default 10 on Vercel (driver: 100)
 *  MONGO_MAX_IDLE_TIME_MS              default 10000 on Vercel (driver: 0 = never)
 *  MONGO_SERVER_SELECTION_TIMEOUT_MS   default 10000 on Vercel (driver: 30000)
 *  MONGO_CONNECT_TIMEOUT_MS            default 10000 on Vercel (driver: 30000) — a throttled TLS
 *                                      handshake fails in seconds instead of holding the request
 *  MONGO_WAIT_QUEUE_TIMEOUT_MS         default 10000 on Vercel (driver: 0 = wait forever) — a request
 *                                      that cannot get a pooled connection in time gets 503
 *                                      SERVER_BUSY (errorHandler.js) instead of piling up. 5 s was
 *                                      too short: 40 simultaneous requests on a COLD instance (pool
 *                                      still opening its first TLS connections) waited longer (staging)
 *  MONGO_MAX_CONNECTING                default 2 everywhere (driver default): new connections an
 *                                      instance may be handshaking at once, so a burst never turns
 *                                      into a burst of TLS handshakes against Atlas
 *  Connection storm arithmetic (Atlas M0: 500 connections): each Vercel instance holds at most
 *  maxPoolSize + one monitoring socket per replica-set member (3) — 13 with the defaults. The
 *  driver already monitors by polling in FaaS environments (it detects VERCEL); it is set
 *  explicitly below so a driver change cannot double that to two sockets per member.
 *  MONGO_AUTO_INDEX                    "true"/"false"; default true everywhere (Mongoose default).
 *                                      Index builds stay ON because data integrity depends on them:
 *                                      the unique (employeeId, date) attendance index is what refuses a
 *                                      second check-in. Existing indexes make each createIndex a cheap
 *                                      no-op in the background, never blocking requests.
 *  autoCreate (one createCollection per model at connect) is off on Vercel: MongoDB creates a
 *  missing collection on first write or index build (no capped/time-series collections here).
 */
export function connectionOptions(onVercel = isVercel()) {
  const options = { dbName: env.mongoDb };
  const maxPoolSize = positiveInt('MONGO_MAX_POOL_SIZE') ?? (onVercel ? 10 : undefined);
  const maxIdleTimeMS = positiveInt('MONGO_MAX_IDLE_TIME_MS') ?? (onVercel ? 10_000 : undefined);
  const serverSelectionTimeoutMS = positiveInt('MONGO_SERVER_SELECTION_TIMEOUT_MS') ?? (onVercel ? 10_000 : undefined);
  if (maxPoolSize !== undefined) options.maxPoolSize = Math.max(1, maxPoolSize);
  if (maxIdleTimeMS !== undefined) options.maxIdleTimeMS = maxIdleTimeMS;
  if (serverSelectionTimeoutMS !== undefined) options.serverSelectionTimeoutMS = serverSelectionTimeoutMS;
  const connectTimeoutMS = positiveInt('MONGO_CONNECT_TIMEOUT_MS') ?? (onVercel ? 10_000 : undefined);
  const waitQueueTimeoutMS = positiveInt('MONGO_WAIT_QUEUE_TIMEOUT_MS') ?? (onVercel ? 10_000 : undefined);
  const maxConnecting = positiveInt('MONGO_MAX_CONNECTING');
  if (connectTimeoutMS !== undefined) options.connectTimeoutMS = connectTimeoutMS;
  if (waitQueueTimeoutMS !== undefined) options.waitQueueTimeoutMS = waitQueueTimeoutMS;
  if (maxConnecting !== undefined) options.maxConnecting = Math.max(1, maxConnecting);
  if (onVercel) options.serverMonitoringMode = 'poll';
  // `npm run db:indexes` still reports index status (read-only); `-- --apply` creates missing ones.
  const autoIndex = process.env.MONGO_AUTO_INDEX;
  if (autoIndex === 'true' || autoIndex === 'false') options.autoIndex = autoIndex === 'true';
  if (onVercel) options.autoCreate = false;
  return options;
}

/**
 * Preview / development deployments on Vercel (every pushed branch), and any
 * deployment marked DEPLOYMENT_ROLE=staging, must never open the production database: they refuse to connect when
 * MONGODB_DB is a production name (PRODUCTION_DB_NAMES, default "zorx_ms").
 * Defence in depth — the real boundary is a separate Atlas database user that can
 * only reach the staging database (docs/vercel-backend-migration.md).
 */
export function assertDatabaseAllowedHere({ onVercel = isVercel(), vercelEnv = process.env.VERCEL_ENV, dbName = env.mongoDb, role = process.env.DEPLOYMENT_ROLE } = {}) {
  // DEPLOYMENT_ROLE=staging marks a whole project as staging: it then refuses the
  // production database even for its own "production" deployments (a staging-only
  // Vercel project serves its custom domain from those).
  const staging = role === 'staging';
  if (!staging && (!onVercel || vercelEnv === 'production')) return;
  const protectedNames = (process.env.PRODUCTION_DB_NAMES || 'zorx_ms').split(',').map((s) => s.trim()).filter(Boolean);
  if (protectedNames.includes(dbName)) {
    throw new Error(`Refusing to connect: this is a "${staging ? 'staging' : vercelEnv || 'non-production'}" deployment and MONGODB_DB is the production database. Set a staging database for Preview.`);
  }
}

let errorListenerAttached = false;

export async function connectDB() {
  mongoose.set('strictQuery', true);
  assertDatabaseAllowedHere();

  await mongoose.connect(env.mongoUri, connectionOptions());

  console.log(`[db] connected to MongoDB database "${env.mongoDb}"`);

  if (!errorListenerAttached) {
    errorListenerAttached = true;
    mongoose.connection.on('error', (err) => {
      console.error('[db] connection error:', err.message);
    });
  }

  return mongoose.connection;
}

/**
 * One shared connection per process (a Vercel instance serves many requests,
 * concurrently with Fluid compute). `ensure()`:
 *  - already connected → resolves at once (no database round trip);
 *  - a connect in progress → every caller waits for that same attempt;
 *  - the attempt failed → the next call tries again (a failed cold start does
 *    not poison the instance);
 *  - closed by `close()` (idle instance, serverless.js) → the next call opens a
 *    new connection; a call that arrives while closing waits, then reconnects.
 * `onConnected` runs once, after the first successful connection.
 */
export function createDatabaseGate({
  connect = connectDB,
  onConnected = null,
  isConnected = () => mongoose.connection.readyState === 1,
  disconnect = () => mongoose.disconnect(),
} = {}) {
  let pending = null;
  let closing = null;
  let connectedOnce = false;
  const gate = {
    ensure() {
      if (closing) return closing.then(() => gate.ensure());
      if (connectedOnce && isConnected()) return Promise.resolve();
      if (!pending) {
        pending = Promise.resolve()
          .then(() => connect())
          .then(async (conn) => {
            if (!connectedOnce) {
              connectedOnce = true;
              // Post-connect hooks (logging) never fail requests.
              if (onConnected) {
                try {
                  await onConnected(conn);
                } catch (err) {
                  console.error('[db] post-connect hook failed:', err.message);
                }
              }
            }
          })
          .finally(() => {
            pending = null;
          });
      }
      return pending;
    },
    /** Closes the connection (pool AND replica-set monitors). Resolves true when it closed one. */
    close() {
      if (closing) return closing;
      if (pending || !connectedOnce || !isConnected()) return Promise.resolve(false);
      closing = Promise.resolve()
        .then(() => disconnect())
        .then(
          () => true,
          (err) => {
            console.error('[db] close failed:', err.message);
            return false;
          }
        )
        .finally(() => {
          closing = null;
        });
      return closing;
    },
    get connected() {
      return !closing && connectedOnce && isConnected();
    },
  };
  return gate;
}

/**
 * Makes every collection visible in Compass / Atlas even before its first document.
 * Not needed to serve requests (MongoDB creates collections on first write), so the
 * server runs it in the background after it has started — it used to cost one
 * database round trip per model (~17) before the port opened on every cold start.
 */
export async function ensureCollections() {
  await Promise.all(
    Object.values(models)
      .filter((model) => model && typeof model.createCollection === 'function')
      .map((model) => model.createCollection().catch(() => {})) // already exists
  );
}

export async function disconnectDB() {
  await mongoose.disconnect();
}
