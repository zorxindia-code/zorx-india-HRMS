import express from 'express';
import request from 'supertest';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { MongoRateLimitStore, sharedLimiterOptions } from '../src/middleware/mongoRateLimitStore.js';
import { RateLimit } from '../src/models/RateLimit.js';

// Login / signup / password-reset limits counted in MongoDB, so every server
// instance (several Vercel instances, Render during a rollback) shares one count.

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(clearTestDb);

/** One "server instance": its own Express app and its own store object, same database. */
function instance({ prefix = 'login', limit = 3, windowMs = 60_000 } = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.post('/login', rateLimit({ ...sharedLimiterOptions(prefix), windowMs, limit, standardHeaders: true, legacyHeaders: false }), (req, res) => res.json({ ok: true }));
  return app;
}

describe('MongoRateLimitStore', () => {
  test('60 simultaneous hits from 3 instances are counted exactly once each (atomic)', async () => {
    const stores = [1, 2, 3].map(() => new MongoRateLimitStore({ prefix: 'login' }));
    stores.forEach((s) => s.init({ windowMs: 60_000 }));
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => stores[i % 3].increment('ip:203.0.113.7')));
    expect(results.map((r) => r.totalHits).sort((a, b) => a - b)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
    expect((await RateLimit.findById('login:ip:203.0.113.7').lean()).hits).toBe(60);
    // Every hit in the window shares one reset time.
    expect(new Set(results.map((r) => r.resetTime.getTime())).size).toBe(1);
  });

  test('the window restarts at 1 once it has expired', async () => {
    const store = new MongoRateLimitStore({ prefix: 'login' });
    store.init({ windowMs: 1_000 });
    const t0 = new Date('2026-11-28T10:00:00Z');
    await store.increment('k', t0);
    expect((await store.increment('k', new Date(t0.getTime() + 500))).totalHits).toBe(2);
    const after = await store.increment('k', new Date(t0.getTime() + 1_001));
    expect(after.totalHits).toBe(1);
    expect(after.resetTime.getTime()).toBe(t0.getTime() + 1_001 + 1_000);
  });

  test('limiters are kept apart by prefix; decrement and resetKey work', async () => {
    const login = new MongoRateLimitStore({ prefix: 'login' });
    const signup = new MongoRateLimitStore({ prefix: 'signup' });
    login.init({ windowMs: 60_000 });
    signup.init({ windowMs: 60_000 });
    await login.increment('ip:1.2.3.4');
    await login.increment('ip:1.2.3.4');
    expect((await signup.increment('ip:1.2.3.4')).totalHits).toBe(1);
    await login.decrement('ip:1.2.3.4');
    expect((await login.get('ip:1.2.3.4')).totalHits).toBe(1);
    await login.resetKey('ip:1.2.3.4');
    expect(await login.get('ip:1.2.3.4')).toBeUndefined();
  });

  test('a TTL index removes ended windows automatically', async () => {
    expect(RateLimit.schema.indexes()).toContainEqual([{ resetAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })]);
    await RateLimit.createIndexes();
    const ttl = (await RateLimit.collection.indexes()).find((i) => i.key.resetAt === 1);
    expect(ttl.expireAfterSeconds).toBe(0);
  });
});

describe('shared limit across instances', () => {
  test('3 attempts allowed in total, whichever instance receives them; the 4th is refused everywhere', async () => {
    const a = instance();
    const b = instance();
    const from = { 'X-Forwarded-For': '198.51.100.20' };
    expect((await request(a).post('/login').set(from)).status).toBe(200);
    expect((await request(b).post('/login').set(from)).status).toBe(200);
    expect((await request(a).post('/login').set(from)).status).toBe(200);
    expect((await request(b).post('/login').set(from)).status).toBe(429);
    expect((await request(a).post('/login').set(from)).status).toBe(429);
    // A different client is unaffected.
    expect((await request(b).post('/login').set({ 'X-Forwarded-For': '198.51.100.21' })).status).toBe(200);
  });

  test('a cold-started instance does not reset the count (state lives in the database)', async () => {
    const from = { 'X-Forwarded-For': '198.51.100.30' };
    for (let i = 0; i < 3; i += 1) await request(instance()).post('/login').set(from);
    expect((await request(instance()).post('/login').set(from)).status).toBe(429);
  });

  test('FAIL CLOSED: if the counter cannot be written, the attempt is refused (503) and the handler never runs', async () => {
    const app = express();
    const limited = sharedLimiterOptions('login');
    limited.store.model = { collection: { findOneAndUpdate: async () => { throw new mongoose.Error('writes failing (reads may still work)'); } } };
    let reachedHandler = false;
    app.post('/login', rateLimit({ ...limited, windowMs: 60_000, limit: 5 }), (req, res) => {
      reachedHandler = true;
      res.json({ ok: true });
    });
    app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ code: err.code, message: err.message })); // eslint-disable-line no-unused-vars
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await request(app).post('/login');
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('RATE_LIMIT_UNAVAILABLE');
      expect(reachedHandler).toBe(false); // the password is never checked uncounted
    } finally {
      error.mockRestore();
    }
  });

  test('the shared store turns a MongoDB write failure into a 503 RATE_LIMIT_UNAVAILABLE error', async () => {
    const { RateLimit: Model } = await import('../src/models/RateLimit.js');
    const spy = jest.spyOn(Model.collection, 'findOneAndUpdate').mockRejectedValue(new Error('not primary'));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = new MongoRateLimitStore({ prefix: 'login' });
      store.init({ windowMs: 60_000 });
      await expect(store.increment('ip:1.1.1.1')).rejects.toMatchObject({ statusCode: 503, code: 'RATE_LIMIT_UNAVAILABLE' });
    } finally {
      spy.mockRestore();
      error.mockRestore();
    }
  });
});
