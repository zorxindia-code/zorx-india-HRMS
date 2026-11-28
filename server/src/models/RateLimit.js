import mongoose from 'mongoose';

// Shared rate-limit counters (middleware/mongoRateLimitStore.js): one document per
// limiter + client key and window, so every server instance (Vercel instances,
// Render during a rollback) counts the same attempts.
const rateLimitSchema = new mongoose.Schema(
  {
    _id: { type: String }, // "<limiter>:<key>", e.g. "login:203.0.113.7"
    hits: { type: Number, required: true },
    resetAt: { type: Date, required: true },
  },
  { versionKey: false }
);

// MongoDB deletes a counter once its window has ended (the TTL monitor runs about
// once a minute; until then an expired counter is simply treated as a new window).
rateLimitSchema.index({ resetAt: 1 }, { expireAfterSeconds: 0 });

export const RateLimit = mongoose.model('RateLimit', rateLimitSchema);
