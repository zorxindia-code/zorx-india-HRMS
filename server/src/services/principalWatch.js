import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Employee } from '../models/Employee.js';
import { invalidatePrincipalCache, setPrincipalWatchLive } from './principalCache.js';

/**
 * Clears the signed-in-user cache (services/principalCache.js) whenever a User or Employee
 * changes ANYWHERE: another backend instance, the Atlas console or a script. One change
 * stream per instance; Atlas M0 supports them. While it is confirmed open the cache may
 * keep entries for 90 s; if it fails or closes the cache drops back to 15 s at once and the
 * stream is re-opened after `retryMs`.
 *
 * Only sign-in's own lastLogin write is ignored (informational, never used for access
 * decisions): otherwise every sign-in would empty the whole cache.
 */
const IGNORED_FIELDS = new Set(['lastLogin']);

export function isIgnorableChange(change) {
  if (change?.operationType !== 'update') return false;
  const { updatedFields = {}, removedFields = [], truncatedArrays = [] } = change.updateDescription || {};
  const fields = Object.keys(updatedFields);
  return fields.length > 0 && removedFields.length === 0 && truncatedArrays.length === 0 && fields.every((f) => IGNORED_FIELDS.has(f));
}

export function watchPrincipalChanges({ connection = mongoose.connection, retryMs = 30_000, log = console } = {}) {
  const collections = [User.collection.collectionName, Employee.collection.collectionName];
  let stream = null;
  let timer = null;
  let stopped = false;

  const fail = (err) => {
    setPrincipalWatchLive(false);
    if (err) log.warn?.(`[auth-cache] change stream unavailable (${err.codeName || err.code || err.message}); account cache limited to 15 s`);
    if (stream) {
      const s = stream;
      stream = null;
      s.removeAllListeners();
      s.on('error', () => {});
      s.close().catch(() => {});
    }
    if (!stopped && !timer) {
      timer = setTimeout(() => {
        timer = null;
        start();
      }, retryMs);
      timer.unref?.();
    }
  };

  const start = () => {
    if (stopped) return;
    try {
      const s = connection.db.watch([{ $match: { 'ns.coll': { $in: collections } } }]);
      stream = s;
      // Fires once the server has opened the stream (first batch carries a resume token),
      // and again as it advances: only then is the longer cache allowed.
      s.on('resumeTokenChanged', () => stream === s && setPrincipalWatchLive(true));
      s.on('change', (change) => {
        if (!isIgnorableChange(change)) invalidatePrincipalCache();
      });
      // The driver may emit 'close' before 'error' (e.g. no replica set): settle on the next
      // turn so the cause is still reported.
      let lastError = null;
      s.on('error', (err) => {
        lastError = err;
        setImmediate(() => stream === s && fail(err));
      });
      s.on('close', () => setImmediate(() => stream === s && fail(lastError)));
    } catch (err) {
      fail(err);
    }
  };

  start();
  return async function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = null;
    setPrincipalWatchLive(false);
    const s = stream;
    stream = null;
    if (s) {
      s.removeAllListeners();
      s.on('error', () => {});
      await s.close().catch(() => {});
    }
  };
}
