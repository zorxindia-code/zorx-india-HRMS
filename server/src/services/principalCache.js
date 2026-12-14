/**
 * Very short-lived cache of "who is this signed-in user" (User + Employee), used by
 * requireAuth so an API call does not pay a database round trip (Render US ↔ Atlas
 * Mumbai ≈ 230 ms) just to re-read the same account it read a moment ago.
 *
 * Safety:
 *  - TTL is short. 90 s (PRINCIPAL_CACHE_MS; 0 = off) only while this instance's change
 *    stream on users/employees is live (services/principalWatch.js): then a change made
 *    by ANY instance or outside the app (Atlas console, scripts) clears the cache within
 *    about a second. Without a live stream it falls back to 15 s, the pre-2026-12 value,
 *    so nothing is ever cached longer than before unless the stream is confirmed live —
 *    which also needs a heartbeat (resume-token advance) within the last 5 s.
 *  - ANY write to a User or Employee through Mongoose (save, update*, delete*,
 *    insertMany, bulkWrite — hooks in models/User.js and models/Employee.js)
 *    clears the whole cache at once, so a deactivation, role or permission
 *    change made in the app applies to the very next request on this instance.
 *  - A read that started before such a write is never stored (generation check).
 *  - Each request receives its own fresh Mongoose documents; nothing is shared.
 *  - /auth/login, /auth/refresh and password changes never use it.
 */
const LIVE_TTL_MS = 90_000;
const FALLBACK_TTL_MS = 15_000;
const MAX_ENTRIES = 500;

// The stream's resume token advances about once a second even when idle (measured on Atlas
// M0: median 1.0 s, max 1.14 s). If it goes quiet — a dropped connection the driver is
// silently retrying, or a stalled cursor — invalidations may be delayed, so the long TTL
// is only used while a heartbeat arrived within HEARTBEAT_MAX_AGE_MS.
const HEARTBEAT_MAX_AGE_MS = 5_000;
let watchLive = false;
let lastBeat = 0;

const ttlMs = (now = Date.now()) => {
  const raw = process.env.PRINCIPAL_CACHE_MS;
  let live;
  if (raw !== undefined && raw !== '') live = Math.max(0, Number(raw) || 0);
  else live = process.env.NODE_ENV === 'test' ? 0 : LIVE_TTL_MS;
  const confirmed = watchLive && now - lastBeat <= HEARTBEAT_MAX_AGE_MS;
  return confirmed ? live : Math.min(live, FALLBACK_TTL_MS);
};

/** Set by services/principalWatch.js: true only while its change stream is confirmed open. */
export function setPrincipalWatchLive(live, now = Date.now()) {
  if (live) lastBeat = now; // every call with true is a heartbeat
  if (watchLive === Boolean(live)) return;
  watchLive = Boolean(live);
  invalidatePrincipalCache(); // entries stored under the other TTL are not reused
}

export const principalCacheTtlMs = (now) => ttlMs(now);

let generation = 0;
const entries = new Map(); // userId -> { at, gen, user, employee }

export function invalidatePrincipalCache() {
  generation += 1;
  entries.clear();
}

export const principalCacheGeneration = () => generation;

export function getCachedPrincipal(userId, now = Date.now()) {
  const ttl = ttlMs(now);
  if (!ttl) return null;
  const hit = entries.get(String(userId));
  if (!hit || hit.gen !== generation || now - hit.at > ttl) return null;
  return hit;
}

/** Stores a principal read that started at generation `gen` (dropped if anything was written since). */
export function setCachedPrincipal(userId, gen, user, employee, now = Date.now()) {
  if (!ttlMs(now) || gen !== generation) return;
  if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value);
  entries.set(String(userId), { at: now, gen, user, employee });
}

/** Registers cache-clearing hooks on a schema (User, Employee). */
export function invalidatePrincipalCacheOnWrite(schema) {
  // Synchronous, no `next` parameter: Mongoose runs it and continues.
  const clear = function clearPrincipalCache() {
    invalidatePrincipalCache();
  };
  const queryOps = ['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace', 'replaceOne', 'deleteOne', 'deleteMany'];
  for (const op of queryOps) {
    schema.pre(op, { document: false, query: true }, clear);
    schema.post(op, { document: false, query: true }, () => invalidatePrincipalCache());
  }
  for (const op of ['save', 'deleteOne', 'updateOne']) {
    schema.pre(op, { document: true, query: false }, clear);
    schema.post(op, { document: true, query: false }, () => invalidatePrincipalCache());
  }
  schema.pre('insertMany', clear);
  schema.post('insertMany', () => invalidatePrincipalCache());
  schema.pre('bulkWrite', clear);
  schema.post('bulkWrite', () => invalidatePrincipalCache());
}
