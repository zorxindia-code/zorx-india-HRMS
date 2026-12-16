/**
 * Small read-through cache for slowly changing, non-sensitive reference data
 * (published announcements, holidays, departments) so moving between pages does
 * not refetch them every time.
 *
 * Rules:
 *  - TTL 50 minutes by default; after that the next read fetches fresh data.
 *  - Entries are keyed by the signed-in user + role (the "owner") and the query.
 *    A different owner — another login, or logout — clears everything first, so
 *    one account can never see another account's cached data.
 *  - Writes through the app (create / update / delete) invalidate their list at once.
 *  - In memory, mirrored to sessionStorage (this tab only) so a reload stays fast.
 *  - NEVER used for attendance, check-in/out eligibility, GPS, WFH/onsite approvals,
 *    leave balances or approvals, payroll, auth or permissions — those always go
 *    to the server.
 */
export const READ_CACHE_TTL_MS = 50 * 60 * 1000;
const STORAGE_KEY = 'zorx_read_cache_v1';

let owner = null;
let entries = new Map(); // key -> { at, data }
const inFlight = new Map(); // key -> Promise
// Stale-while-revalidate snapshots: the last server answer per (owner, name, params),
// shown instantly when a page is opened again while the page fetches fresh data anyway.
// MEMORY ONLY (never sessionStorage), cleared with the owner, bounded.
let snapshots = new Map(); // key -> data
const MAX_SNAPSHOTS = 60;
// A read may only store its answer if, since it STARTED, the user is unchanged, nothing was
// cleared (epoch: logout / account switch / clearReadCache) and its name was not
// invalidated by a write (generation). Stops an in-flight response from before a sign-out,
// an account switch or a create/update/delete from putting old data back.
let epoch = 0;
const generations = new Map(); // name -> number
const ticketFor = (name) => ({ owner, epoch, gen: generations.get(name) || 0 });
const ticketValid = (name, t) => Boolean(owner) && t.owner === owner && t.epoch === epoch && t.gen === (generations.get(name) || 0);

function storage() {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function persist() {
  const s = storage();
  if (!s) return;
  try {
    if (!owner || entries.size === 0) s.removeItem(STORAGE_KEY);
    else s.setItem(STORAGE_KEY, JSON.stringify({ owner, entries: [...entries] }));
  } catch {
    // quota / private mode: the in-memory cache still works
  }
}

function restore(nextOwner) {
  const s = storage();
  if (!s) return;
  try {
    const saved = JSON.parse(s.getItem(STORAGE_KEY) || 'null');
    if (saved?.owner === nextOwner && Array.isArray(saved.entries)) entries = new Map(saved.entries);
  } catch {
    // ignore a corrupt entry
  }
}

/** Called by AuthContext whenever the signed-in user changes (null = signed out). */
// Other in-memory caches tied to the signed-in user (e.g. private photos) clear with this one.
const resetListeners = new Set();
export function onCacheReset(listener) {
  resetListeners.add(listener);
  return () => resetListeners.delete(listener);
}
const notifyReset = () => resetListeners.forEach((fn) => { try { fn(); } catch { /* never block a reset */ } });

export function setCacheOwner(nextOwner) {
  if (nextOwner === owner) return;
  notifyReset();
  entries = new Map();
  snapshots = new Map();
  inFlight.clear();
  epoch += 1;
  owner = nextOwner || null;
  if (owner) restore(owner);
  persist();
}

export function clearReadCache() {
  notifyReset();
  entries = new Map();
  snapshots = new Map();
  inFlight.clear();
  epoch += 1;
  persist();
}

const keyOf = (name, params) => `${owner}|${name}|${JSON.stringify(params ?? null)}`;

/**
 * Returns cached data for (name, params) when fresh, otherwise calls `fetcher` once
 * (concurrent callers share the request) and caches a successful result.
 * Without a signed-in owner nothing is cached.
 */
export function cachedRead(name, params, fetcher, { ttlMs = READ_CACHE_TTL_MS, now = Date.now } = {}) {
  if (!owner) return fetcher();
  const key = keyOf(name, params);
  const hit = entries.get(key);
  if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.data);
  if (inFlight.has(key)) return inFlight.get(key);
  const ticket = ticketFor(name);
  const p = Promise.resolve()
    .then(fetcher)
    .then((data) => {
      if (ticketValid(name, ticket)) {
        entries.set(key, { at: now(), data });
        persist();
      }
      return data;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/**
 * Stale-while-revalidate (pages that always fetch fresh data on open):
 *  - readAndRemember: a service fetches through it, and the server's answer is kept for
 *    this signed-in user — only if still valid when it arrives (see ticketValid);
 *  - peekRead: a page shows that answer instantly while its own fresh request runs.
 * Never used for today's attendance, check-in/out, payroll, documents, or anything that
 * decides what a user may do — those pages wait for the server every time.
 */
export async function readAndRemember(name, params, fetcher) {
  const ticket = ticketFor(name);
  const data = await fetcher();
  if (ticketValid(name, ticket)) {
    const key = keyOf(name, params);
    snapshots.delete(key);
    snapshots.set(key, data);
    if (snapshots.size > MAX_SNAPSHOTS) snapshots.delete(snapshots.keys().next().value);
  }
  return data;
}

export function peekRead(name, params) {
  if (!owner) return undefined;
  return snapshots.get(keyOf(name, params));
}

/** Drops every cached query of `name` (after a create / update / delete). */
export function invalidateRead(name) {
  generations.set(name, (generations.get(name) || 0) + 1);
  const prefix = `${owner}|${name}|`;
  for (const k of [...snapshots.keys()]) if (k.startsWith(prefix)) snapshots.delete(k);
  for (const k of [...entries.keys()]) if (k.startsWith(prefix)) entries.delete(k);
  for (const k of [...inFlight.keys()]) if (k.startsWith(prefix)) inFlight.delete(k);
  persist();
}
