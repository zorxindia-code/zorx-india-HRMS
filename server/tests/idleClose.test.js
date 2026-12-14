// Vercel: an idle instance closes its whole MongoDB client (pool + replica-set
// monitors) so suspended instances do not keep Atlas connections open; the next
// request reconnects. Uses its own in-memory server (this file owns mongoose).
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createDatabaseGate } from '../src/config/db.js';
import { createIdleCloser, createServerlessApp, idleCloseMsFromEnv, captureVercelWaitUntil } from '../src/serverless.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('database gate close / reconnect', () => {
  test('close() disconnects; the next ensure() connects again', async () => {
    let connected = false;
    const connect = jest.fn(async () => (connected = true));
    const disconnect = jest.fn(async () => (connected = false));
    const gate = createDatabaseGate({ connect, disconnect, isConnected: () => connected });
    await gate.ensure();
    expect(await gate.close()).toBe(true);
    expect(gate.connected).toBe(false);
    await gate.ensure();
    expect(gate.connected).toBe(true);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  test('a request that arrives while closing waits for the close, then reconnects', async () => {
    let connected = false;
    const connect = jest.fn(async () => (connected = true));
    const disconnect = jest.fn(async () => {
      await sleep(50);
      connected = false;
    });
    const gate = createDatabaseGate({ connect, disconnect, isConnected: () => connected });
    await gate.ensure();
    const closing = gate.close();
    expect(gate.connected).toBe(false); // nobody uses a connection that is being closed
    await gate.ensure();
    await closing;
    expect(connected).toBe(true);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  test('close() is a no-op before the first connection and while connecting', async () => {
    let connected = false;
    const disconnect = jest.fn();
    const gate = createDatabaseGate({
      connect: async () => {
        await sleep(30);
        connected = true;
      },
      disconnect,
      isConnected: () => connected,
    });
    expect(await gate.close()).toBe(false);
    const connecting = gate.ensure();
    expect(await gate.close()).toBe(false);
    await connecting;
    expect(disconnect).not.toHaveBeenCalled();
  });
});

describe('idle closer', () => {
  function appWith(idleMs, close, waitUntil = jest.fn()) {
    const closer = createIdleCloser({ idleMs, close, captureWaitUntil: () => waitUntil });
    const app = express();
    app.use(closer);
    app.get('/x', (req, res) => res.json({ ok: true }));
    app.get('/slow', async (req, res) => {
      await sleep(Number(req.query.ms));
      res.json({ ok: true });
    });
    return { app, closer, waitUntil };
  }

  test('closes once after the idle time; the request keeps its invocation awake until the close has finished', async () => {
    let closed = false;
    const close = jest.fn(async () => {
      await sleep(20);
      closed = true;
    });
    const { app, waitUntil, closer } = appWith(80, close);
    await request(app).get('/x');
    expect(closer.stats().armed).toBe(true);
    expect(waitUntil).toHaveBeenCalledTimes(1); // captured during the request
    let settledAt = null;
    waitUntil.mock.calls[0][0].then(() => (settledAt = closed));
    await sleep(60);
    expect(settledAt).toBeNull(); // still held: idle window not over
    await sleep(120);
    expect(close).toHaveBeenCalledTimes(1);
    expect(settledAt).toBe(true); // released only after the client was closed
    expect(closer.stats()).toEqual({ inFlight: 0, armed: false, held: 0 });
  });

  test('a newer request takes over: the older keep-alive is released at once, the newest is held', async () => {
    const close = jest.fn();
    const { app, waitUntil, closer } = appWith(200, close);
    await request(app).get('/x');
    let firstReleased = false;
    waitUntil.mock.calls[0][0].then(() => (firstReleased = true));
    await request(app).get('/x');
    await sleep(5);
    expect(firstReleased).toBe(true);
    expect(closer.stats().held).toBe(1);
  });

  test('outside a Vercel invocation (no context) nothing breaks', async () => {
    const close = jest.fn();
    const closer = createIdleCloser({ idleMs: 50, close, captureWaitUntil: () => null });
    const app = express();
    app.use(closer);
    app.get('/x', (req, res) => res.json({ ok: true }));
    expect((await request(app).get('/x')).status).toBe(200);
    await sleep(100);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('captures the real Vercel request context waitUntil (the global context symbol)', () => {
    const fn = jest.fn();
    const key = Symbol.for('@vercel/request-context');
    const saved = globalThis[key];
    globalThis[key] = { get: () => ({ waitUntil: fn }) };
    try {
      const captured = captureVercelWaitUntil();
      captured(Promise.resolve());
      expect(fn).toHaveBeenCalledTimes(1);
      globalThis[key] = { get: () => ({}) };
      expect(captureVercelWaitUntil()).toBeNull();
    } finally {
      globalThis[key] = saved;
    }
  });

  test('every new request postpones the close; nothing closes while a request is in flight', async () => {
    const close = jest.fn();
    const { app } = appWith(80, close);
    for (let i = 0; i < 4; i += 1) {
      await request(app).get('/x');
      await sleep(40); // less than the idle time
    }
    expect(close).not.toHaveBeenCalled();
    await request(app).get('/slow?ms=200'); // longer than the idle time, but in flight
    expect(close).not.toHaveBeenCalled();
    await sleep(150);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('idleMs 0 = off; defaults: 15 s on Vercel, off elsewhere; DB_IDLE_CLOSE_MS overrides', async () => {
    const close = jest.fn();
    const { app, waitUntil } = appWith(0, close);
    await request(app).get('/x');
    await sleep(30);
    expect(close).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
    const saved = process.env.DB_IDLE_CLOSE_MS;
    delete process.env.DB_IDLE_CLOSE_MS;
    expect(idleCloseMsFromEnv(true)).toBe(15_000);
    expect(idleCloseMsFromEnv(false)).toBe(0);
    process.env.DB_IDLE_CLOSE_MS = '60000';
    expect(idleCloseMsFromEnv(true)).toBe(60_000);
    process.env.DB_IDLE_CLOSE_MS = 'never';
    expect(idleCloseMsFromEnv(true)).toBe(15_000);
    if (saved === undefined) delete process.env.DB_IDLE_CLOSE_MS;
    else process.env.DB_IDLE_CLOSE_MS = saved;
  });
});

describe('serverless app with a real database', () => {
  let server;
  beforeAll(async () => {
    server = await MongoMemoryServer.create();
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  test('idle → client fully closed (pool and monitors); next request reconnects and works; each client is registered with Vercel', async () => {
    const connect = jest.fn(async () => {
      await mongoose.connect(server.getUri(), { dbName: 'zorx-ms-idle' });
      return mongoose.connection;
    });
    const attach = jest.fn();
    const waitUntil = jest.fn();
    // off Vercel trackDatabasePool is a no-op, so attach is counted through VERCEL=1
    process.env.VERCEL = '1';
    try {
      const { app } = createServerlessApp({ connect, attach, idleMs: 150, captureWaitUntil: () => waitUntil });
      // A database-backed route: sign-in for an unknown account → 401 after a User lookup.
      const login = () => request(app).post('/api/auth/login').send({ email: 'nobody@example.test', password: 'Wrong@12345' });
      expect((await login()).status).toBe(401);
      const firstClient = mongoose.connection.getClient();
      expect(mongoose.connection.readyState).toBe(1);

      await sleep(300);
      expect(mongoose.connection.readyState).toBe(0); // closed while idle
      expect(waitUntil).toHaveBeenCalled();

      expect((await login()).status).toBe(401); // reconnects transparently
      expect(mongoose.connection.readyState).toBe(1);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(attach).toHaveBeenCalledTimes(2);
      expect(attach.mock.calls[1][0]).toBe(mongoose.connection.getClient());
      expect(mongoose.connection.getClient()).not.toBe(firstClient);
    } finally {
      delete process.env.VERCEL;
    }
  });
});
