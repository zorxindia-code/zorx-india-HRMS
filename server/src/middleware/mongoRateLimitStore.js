import { RateLimit } from '../models/RateLimit.js';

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
      doc = await run();
    } catch (err) {
      // Two instances inserting the very first hit at the same moment: one wins the
      // insert, the other retries once as an update of that document.
      if (err?.code !== 11000) throw err;
      doc = await run();
    }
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

/**
 * Options for a shared limiter. If the counter cannot be written (database
 * hiccup) the request is let through and the failure logged: these endpoints need
 * the database themselves, so blocking would only turn a hiccup into an outage.
 */
export function sharedLimiterOptions(prefix) {
  return {
    store: new MongoRateLimitStore({ prefix }),
    passOnStoreError: true,
  };
}
