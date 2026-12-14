// Overload protection for the Vercel backend: per-instance load shedding and
// "database busy" errors answered with 503 SERVER_BUSY + Retry-After.
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createLoadShedder, maxInFlightFromEnv, DEFAULT_VERCEL_MAX_IN_FLIGHT } from '../src/middleware/loadShedding.js';
import { errorHandler, isDatabaseBusyError, busyRetryAfterSeconds } from '../src/middleware/errorHandler.js';
import { connectionOptions } from '../src/config/db.js';
import { createApp } from '../src/app.js';

async function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const expectBusy = (res) => {
  expect(res.status).toBe(503);
  expect(res.body).toEqual({ success: false, code: 'SERVER_BUSY', message: expect.any(String) });
  const retryAfter = Number(res.headers['retry-after']);
  expect(retryAfter).toBeGreaterThanOrEqual(3);
  expect(retryAfter).toBeLessThanOrEqual(6);
};

describe('per-instance load shedding', () => {
  /** An app whose /slow requests stay open until release() is called. */
  function heldApp(maxInFlight) {
    const waiting = [];
    const shedder = createLoadShedder({ maxInFlight });
    const app = express();
    app.use(shedder);
    app.get('/slow', (req, res) => waiting.push(() => res.json({ ok: true })));
    app.get('/fast', (req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    const url = `http://127.0.0.1:${server.address().port}`;
    return { url, shedder, waiting, close: () => new Promise((r) => server.close(r)) };
  }

  const until = async (cond) => {
    for (let i = 0; i < 200 && !cond(); i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(cond()).toBe(true);
  };

  test('above the cap a request is refused at once with 503 SERVER_BUSY; capacity returns when requests finish', async () => {
    const h = heldApp(2);
    try {
      const a = fetch(`${h.url}/slow`);
      const b = fetch(`${h.url}/slow`);
      await until(() => h.waiting.length === 2);
      expect(h.shedder.stats()).toEqual({ inFlight: 2, shed: 0, maxInFlight: 2 });

      const started = Date.now();
      const refused = await request(h.url).get('/fast');
      expectBusy(refused);
      expect(Date.now() - started).toBeLessThan(1000); // refused immediately, no waiting
      expect(h.shedder.stats().shed).toBe(1);

      h.waiting.splice(0).forEach((done) => done());
      expect((await a).status).toBe(200);
      expect((await b).status).toBe(200);
      await until(() => h.shedder.stats().inFlight === 0);
      expect((await request(h.url).get('/fast')).status).toBe(200);
      await until(() => h.shedder.stats().inFlight === 0);
    } finally {
      await h.close();
    }
  });

  test('a client that disconnects frees its slot (no leaked capacity)', async () => {
    const h = heldApp(1);
    try {
      const controller = new AbortController();
      const aborted = fetch(`${h.url}/slow`, { signal: controller.signal }).catch(() => 'aborted');
      await until(() => h.shedder.stats().inFlight === 1);
      controller.abort();
      expect(await aborted).toBe('aborted');
      await until(() => h.shedder.stats().inFlight === 0);
      expect((await request(h.url).get('/fast')).status).toBe(200);
    } finally {
      h.waiting.splice(0).forEach((done) => done());
      await h.close();
    }
  });

  test('cap 0 means off', async () => {
    const h = heldApp(0);
    try {
      const held = Array.from({ length: 5 }, () => fetch(`${h.url}/slow`));
      await until(() => h.waiting.length === 5);
      expect((await request(h.url).get('/fast')).status).toBe(200);
      h.waiting.splice(0).forEach((done) => done());
      await Promise.all(held);
    } finally {
      await h.close();
    }
  });

  test('defaults: on for Vercel, off for Render; API_MAX_IN_FLIGHT overrides; invalid values are ignored', async () => {
    await withEnv({ API_MAX_IN_FLIGHT: undefined }, () => {
      expect(maxInFlightFromEnv(true)).toBe(DEFAULT_VERCEL_MAX_IN_FLIGHT);
      expect(maxInFlightFromEnv(false)).toBe(0);
    });
    await withEnv({ API_MAX_IN_FLIGHT: '12' }, () => expect(maxInFlightFromEnv(true)).toBe(12));
    await withEnv({ API_MAX_IN_FLIGHT: '0' }, () => expect(maxInFlightFromEnv(true)).toBe(0));
    await withEnv({ API_MAX_IN_FLIGHT: 'lots' }, () => expect(maxInFlightFromEnv(true)).toBe(DEFAULT_VERCEL_MAX_IN_FLIGHT));
  });

  test('health and version are never refused, even when the API is saturated', async () => {
    await withEnv({ API_MAX_IN_FLIGHT: '1' }, async () => {
      let release;
      const gate = new Promise((r) => (release = r));
      // ensureDb that never connects keeps the first /api request in flight.
      const app = createApp({ ensureDb: () => gate });
      const server = app.listen(0);
      const url = `http://127.0.0.1:${server.address().port}`;
      try {
        const first = fetch(`${url}/api/auth/me`);
        await new Promise((r) => setTimeout(r, 50));
        const busy = await request(url).get('/api/auth/me').set('Origin', 'http://localhost:5173');
        expectBusy(busy);
        // The browser app may read Retry-After across origins (it waits that long before its retry).
        expect(busy.headers['access-control-expose-headers']).toMatch(/Retry-After/);
        expect((await request(url).get('/api/health')).status).toBe(200);
        expect((await request(url).get('/health')).status).toBe(200);
        expect((await request(url).get('/api/version')).status).toBe(200);
        release();
        await first;
      } finally {
        await new Promise((r) => server.close(r));
      }
    });
  });
});

describe('database busy → 503 SERVER_BUSY', () => {
  const appThrowing = (err) => {
    const app = express();
    app.get('/x', (req, res, next) => next(err));
    app.use(errorHandler);
    return app;
  };
  const named = (name, message = 'boom') => Object.assign(new Error(message), { name });

  test.each([
    'MongoWaitQueueTimeoutError',
    'MongoServerSelectionError',
    'MongooseServerSelectionError',
    'MongoNetworkError',
    'MongoNetworkTimeoutError',
    'MongoPoolClearedError',
  ])('%s', async (name) => {
    expectBusy(await request(appThrowing(named(name))).get('/x'));
  });

  test('a Mongoose buffering timeout (database not connected in time)', async () => {
    expectBusy(await request(appThrowing(named('MongooseError', 'Operation `users.findOne()` buffering timed out after 10000ms'))).get('/x'));
  });

  test('other errors are unchanged: 500 stays 500, CastError stays 400, and nothing internal leaks', async () => {
    const res = await request(appThrowing(new Error('secret internal detail'))).get('/x');
    expect(res.status).toBe(500);
    expect(res.body.message).toBe('Something went wrong. Please try again.');
    expect(res.headers['retry-after']).toBeUndefined();
    expect((await request(appThrowing(named('CastError'))).get('/x')).status).toBe(400);
    expect(isDatabaseBusyError(named('MongoServerError'))).toBe(false); // e.g. duplicate key 11000 → handled elsewhere
    expect(isDatabaseBusyError(null)).toBe(false);
  });

  test('Retry-After is spread over 3–6 seconds', () => {
    expect(busyRetryAfterSeconds(() => 0)).toBe(3);
    expect(busyRetryAfterSeconds(() => 0.999)).toBe(6);
  });

  test('real driver: an exhausted pool fails after waitQueueTimeoutMS and the API answers 503, not 500', async () => {
    const server = await MongoMemoryServer.create();
    const conn = await mongoose
      .createConnection(server.getUri(), { ...connectionOptions(true), dbName: 'zorx-ms-pool-probe', maxPoolSize: 1, waitQueueTimeoutMS: 200 })
      .asPromise();
    try {
      const coll = conn.db.collection('probe');
      await coll.insertOne({ a: 1 });
      const app = express();
      app.get('/slow', async (req, res, next) => {
        try {
          // Holds the only pooled connection for ~1.5 s.
          await coll.find({ $where: 'sleep(1500) || true' }).toArray();
          res.json({ ok: true });
        } catch (err) {
          next(err);
        }
      });
      app.get('/read', async (req, res, next) => {
        try {
          res.json({ doc: await coll.findOne({}) });
        } catch (err) {
          next(err);
        }
      });
      app.use(errorHandler);
      const slow = request(app).get('/slow');
      const slowDone = slow.then((r) => r);
      await new Promise((r) => setTimeout(r, 300));
      const started = Date.now();
      const busy = await request(app).get('/read');
      expectBusy(busy);
      expect(Date.now() - started).toBeLessThan(1200); // failed fast, did not wait for the slow query
      expect((await slowDone).status).toBe(200);
      expect((await request(app).get('/read')).status).toBe(200); // recovers once the connection is free
    } finally {
      await conn.close();
      await server.stop();
    }
  });
});
