import { env } from '../config/env.js';

export function notFoundHandler(req, res, next) {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
}

// The database could not be reached in time (pool exhausted, Atlas throttling new
// connections, a replica-set election, a lost socket). Temporary by nature, so the
// client is told to retry shortly (503 + Retry-After — the app already retries reads
// once and the session restore backs off) instead of a generic 500.
const DATABASE_BUSY_ERRORS = new Set([
  'MongoWaitQueueTimeoutError',
  'MongoServerSelectionError',
  'MongooseServerSelectionError',
  'MongoNetworkError',
  'MongoNetworkTimeoutError',
  'MongoPoolClearedError',
  'MongoTopologyClosedError',
]);

export function isDatabaseBusyError(err) {
  if (!err) return false;
  if (DATABASE_BUSY_ERRORS.has(err.name)) return true;
  // Mongoose queues queries while disconnected and gives up after bufferTimeoutMS.
  if (err.name === 'MongooseError' && /buffering timed out/i.test(String(err.message))) return true;
  return err.cause ? DATABASE_BUSY_ERRORS.has(err.cause.name) : false;
}

/** Seconds, spread over 3–6 so the clients that were refused together do not all come back together. */
export const busyRetryAfterSeconds = (random = Math.random) => 3 + Math.floor(random() * 4);

export function errorHandler(err, req, res, next) {
  if (isDatabaseBusyError(err)) {
    if (env.nodeEnv !== 'test') console.warn(`[db-busy] ${req.method} ${req.originalUrl} ${err.name}: ${String(err.message).slice(0, 160)}`);
    if (res.headersSent) return next(err);
    res.setHeader('Retry-After', String(busyRetryAfterSeconds()));
    return res.status(503).json({ success: false, code: 'SERVER_BUSY', message: 'The server is busy right now. Please try again in a few seconds.' });
  }

  const isApiError = err.isApiError === true;
  // CastError: a malformed id in the URL (e.g. /documents/not-an-id/download) — the
  // client's mistake, not a server failure, so 400 instead of a logged 500.
  const isCastError = err.name === 'CastError';
  const statusCode = isApiError ? err.statusCode : err.name === 'ValidationError' || isCastError ? 400 : 500;

  if (!isApiError && !isCastError && env.nodeEnv !== 'test') {
    console.error('[error]', err);
  }

  const message = isCastError ? 'The requested item could not be found (invalid id).' : statusCode === 500 && !isApiError ? 'Something went wrong. Please try again.' : err.message;

  res.status(statusCode).json({
    success: false,
    message,
    ...(isApiError && err.code ? { code: err.code } : {}),
    ...(isApiError && err.details ? { details: err.details } : {}),
  });
}
