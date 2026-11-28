import { RateLimit } from '../models/RateLimit.js';
import { ApiError } from '../utils/ApiError.js';

/**
 * express-rate-limit store backed by MongoDB, shared by all server instances.
 *
 * increment() is ONE atomic round trip (pipeline upsert): within the window the
 * count goes up by one; once the window has passed it restarts at 1 with a new
 * reset time. Concurrent requests on different instances can never both see the
 * same count. Expired documents are removed by the TTL index on `resetAt`.
 *
 * `prefix` keeps limiters apart in the one collection ("login:", "signup:"…).
 */
export class MongoRateLimitStore {
  constructor({ prefix, model = RateLimit } = {}) {
    if (!prefix) throw new Error('MongoRateLimitStore needs a prefix');
    this.prefix = `${prefix}:`;
    this.model = model;
    this.windowMs = 60_000;
    this.localKeys = false;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  key(key) {
    return `${this.prefix}${key}`;
  }

  async increment(key, now = new Date()) {
    const fresh = new Date(now.getTime() + this.windowMs);
    const live = { $gt: ['$resetAt', now] }; // a missing resetAt (new document) counts as expired
    const update = [
      {
        $set: {
          hits: { $cond: [live, { $add: [{ $ifNull: ['$hits', 0] }, 1] }, 1] },
          resetAt: { $cond: [live, '$resetAt', fresh] },
        },
      },
    ];
    const run = () => this.model.collection.findOneAndUpdate({ _id: this.key(key) }, update, { upsert: true, returnDocument: 'after' });
    let doc;
    try {
      try {
        doc = await run();
      } catch (err) {
        // Two instances inserting the very first hit at the same moment: one wins the
        // insert, the other retries once as an update of that document.
        if (err?.code !== 11000) throw err;
        doc = await run();
      }
    } catch (err) {
      throw storeFailure(err);
    }
    if (!doc || !Number.isFinite(doc.hits)) throw storeFailure(new Error('no counter returned'));
    return { totalHits: doc.hits, resetTime: doc.resetAt };
  }

  async get(key) {
    const doc = await this.model.collection.findOne({ _id: this.key(key) });
    if (!doc || doc.resetAt <= new Date()) return undefined;
    return { totalHits: doc.hits, resetTime: doc.resetAt };
  }

  async decrement(key) {
    await this.model.collection.updateOne({ _id: this.key(key), resetAt: { $gt: new Date() }, hits: { $gt: 0 } }, { $inc: { hits: -1 } });
  }

  async resetKey(key) {
    await this.model.collection.deleteOne({ _id: this.key(key) });
  }
}

/** The attempt cannot be counted: refuse it (503), never let it through uncounted. */
function storeFailure(err) {
  console.error(`[rate-limit] could not count an attempt: ${err?.message || err}`);
  const failure = new ApiError(503, 'Sign-in is temporarily unavailable. Please try again in a moment.');
  failure.code = 'RATE_LIMIT_UNAVAILABLE';
  return failure;
}

/**
 * Options for a shared limiter. FAIL CLOSED: if the counter cannot be written the
 * request is refused with 503 before the password (or OTP, or token) is checked —
 * a partial database failure (e.g. writes failing while reads still work) must
 * never turn into unlimited guessing.
 */
export function sharedLimiterOptions(prefix) {
  return {
    store: new MongoRateLimitStore({ prefix }),
    passOnStoreError: false,
  };
}
