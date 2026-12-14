// Per-instance overload protection (Vercel).
//
// Vercel scales out automatically and has no setting to cap instances, and Atlas M0
// allows 500 connections and ~100 operations/s for the whole cluster. When the
// database slows down (throttling, a burst of traffic, a bot), requests would
// otherwise pile up inside an instance, each waiting up to 30 s — keeping the
// instance busy, making the platform start more instances, and each new instance
// opens more database connections: a connection storm.
//
// This caps how many API requests one instance works on at once. Above the cap the
// request is refused immediately with 503 SERVER_BUSY + Retry-After (no database
// work, no waiting), which the app already treats as "try again shortly".
// Health and version checks are mounted before it and are never refused.
//
//  API_MAX_IN_FLIGHT   default 40 on Vercel (pool of 10 connections, ~60 ms per request
//                      → far more than M0 itself can serve); 0 = off. Off on Render
//                      (one long-running process, unchanged behaviour).
import { isVercel } from '../config/runtime.js';
import { busyRetryAfterSeconds } from './errorHandler.js';

export const DEFAULT_VERCEL_MAX_IN_FLIGHT = 40;

export function maxInFlightFromEnv(onVercel = isVercel()) {
  const raw = process.env.API_MAX_IN_FLIGHT;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return onVercel ? DEFAULT_VERCEL_MAX_IN_FLIGHT : 0;
}

export function createLoadShedder({ maxInFlight = maxInFlightFromEnv(), onShed = null } = {}) {
  let inFlight = 0;
  let shed = 0;
  const middleware = (req, res, next) => {
    if (!maxInFlight) return next();
    if (inFlight >= maxInFlight) {
      shed += 1;
      if (onShed) onShed({ inFlight, shed });
      res.setHeader('Retry-After', String(busyRetryAfterSeconds()));
      return res.status(503).json({ success: false, code: 'SERVER_BUSY', message: 'The server is busy right now. Please try again in a few seconds.' });
    }
    inFlight += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight -= 1;
    };
    // 'finish' after a full response, 'close' when the client went away first.
    res.on('finish', release);
    res.on('close', release);
    next();
  };
  middleware.stats = () => ({ inFlight, shed, maxInFlight });
  return middleware;
}
