import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { jest } from '@jest/globals';
import { attachDatabasePool } from '@vercel/functions';
import { createServerlessApp, trackDatabasePool } from '../src/serverless.js';
import { createDatabaseGate, connectionOptions } from '../src/config/db.js';
import { runAfterResponse } from '../src/utils/background.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { OfficeSettings } from '../src/models/OfficeSettings.js';
import { Attendance } from '../src/models/Attendance.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { ROLES } from '../src/utils/constants.js';
import { invalidatePrincipalCache } from '../src/services/principalCache.js';

// Vercel (Express preset, Fluid compute): one instance serves many requests, often
// concurrently, and is started/suspended by the platform. These tests run the
// serverless entry against an isolated in-memory MongoDB (never a real database).

const SERVER_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'Test@12345';
const CLIENT = { 'X-ZORX-Client': 'session', 'X-ZORX-CSRF': '1' };
const OFFICE = { latitude: 10.991401, longitude: 76.442772 };
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

let mongoServer;
let uri;
const connectTo = (delayMs = 0) =>
  jest.fn(async () => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (mongoose.connection.readyState !== 1) await mongoose.connect(uri, { dbName: 'zorx-ms-serverless-test' });
    return mongoose.connection;
  });

/** Runs `fn` with process.env temporarily changed (restored afterwards). */
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** Simulates the request context Vercel provides to a running function (waitUntil). */
async function withVercelRequestContext(waitUntil, fn) {
  const previous = globalThis[REQUEST_CONTEXT];
  globalThis[REQUEST_CONTEXT] = { get: () => ({ waitUntil }) };
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete globalThis[REQUEST_CONTEXT];
    else globalThis[REQUEST_CONTEXT] = previous;
  }
}

async function account(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-01') });
  user.employeeId = employee._id;
  await user.save();
  return { user, employee };
}

async function signIn(app, email) {
  const res = await request(app).post('/api/auth/login').set(CLIENT).send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return { res, accessToken: res.body.data.accessToken };
}

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  uri = mongoServer.getUri();
});

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  await mongoServer?.stop();
});

describe('Vercel entry point', () => {
  // Mirrors Vercel's Express builder (@vercel/express 29.0.0): candidates in this
  // order, first file whose source imports "express" wins.
  const CANDIDATES = ['app', 'index', 'server', 'src/app', 'src/index', 'src/server'];
  const EXTENSIONS = ['js', 'cjs', 'mjs', 'ts', 'cts', 'mts'];
  const IMPORTS_EXPRESS = /(?:from|require|import)\s*(?:\(\s*)?["']express["']\s*(?:\))?/;

  test('Vercel picks server/index.js (not src/app.js, which has no default export, nor src/server.js)', () => {
    const found = CANDIDATES.flatMap((c) => EXTENSIONS.map((e) => `${c}.${e}`)).filter((f) => fs.existsSync(path.join(SERVER_ROOT, f)));
    const matching = found.filter((f) => IMPORTS_EXPRESS.test(fs.readFileSync(path.join(SERVER_ROOT, f), 'utf8')));
    expect(matching[0]).toBe('index.js');
    // Without index.js, Vercel would have picked src/app.js — the reason index.js exists.
    expect(matching).toContain('src/app.js');
  });

  test('index.js default-exports an Express app and importing it opens no database connection', async () => {
    const { default: app } = await import('../index.js');
    expect(typeof app).toBe('function');
    expect(typeof app.use).toBe('function');
    expect(mongoose.connection.readyState).toBe(0);
  });
});

describe('connection options', () => {
  test('Render keeps the driver defaults (nothing changes unless a variable is set)', () => {
    expect(connectionOptions(false)).toEqual({ dbName: 'zorx-ms-test' });
  });

  const VERCEL_DEFAULTS = {
    dbName: 'zorx-ms-test',
    maxPoolSize: 10,
    maxIdleTimeMS: 10_000,
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 10_000,
    waitQueueTimeoutMS: 10_000,
    serverMonitoringMode: 'poll',
    autoCreate: false,
  };

  test('Vercel: small pool, idle connections closed, fast failure, polling monitors; indexes still built, collections not pre-created', () => {
    expect(connectionOptions(true)).toEqual(VERCEL_DEFAULTS);
  });

  test('environment variables override the defaults', async () => {
    await withEnv(
      {
        MONGO_MAX_POOL_SIZE: '25',
        MONGO_MAX_IDLE_TIME_MS: '30000',
        MONGO_SERVER_SELECTION_TIMEOUT_MS: '5000',
        MONGO_CONNECT_TIMEOUT_MS: '7000',
        MONGO_WAIT_QUEUE_TIMEOUT_MS: '2000',
        MONGO_MAX_CONNECTING: '1',
        MONGO_AUTO_INDEX: 'true',
      },
      () => {
        expect(connectionOptions(true)).toEqual({
          ...VERCEL_DEFAULTS,
          maxPoolSize: 25,
          maxIdleTimeMS: 30_000,
          serverSelectionTimeoutMS: 5_000,
          connectTimeoutMS: 7_000,
          waitQueueTimeoutMS: 2_000,
          maxConnecting: 1,
          autoIndex: true,
        });
      }
    );
  });

  test('the Vercel options are accepted by the driver (a real connection opens and queries)', async () => {
    const conn = await mongoose.createConnection(uri, { ...connectionOptions(true), dbName: 'zorx-ms-options-probe' }).asPromise();
    try {
      expect((await conn.db.admin().command({ ping: 1 })).ok).toBe(1);
      const client = conn.getClient();
      expect(client.options.waitQueueTimeoutMS).toBe(10_000);
      expect(client.options.serverMonitoringMode).toBe('poll');
    } finally {
      await conn.close();
    }
  });

  /** Commands a fresh connection sends when every model is registered and one query runs. */
  async function coldStartCommands(options, dbName) {
    const commands = [];
    const probe = await mongoose.createConnection(uri, { ...options, dbName, monitorCommands: true }).asPromise();
    probe.getClient().on('commandStarted', (e) => commands.push(e.commandName));
    for (const name of mongoose.modelNames()) probe.model(name, mongoose.model(name).schema);
    await probe.model('User').findOne({}); // first real query of the "instance"
    await new Promise((r) => setTimeout(r, 300)); // give any background model init time to show up
    await probe.dropDatabase();
    await probe.close();
    return commands;
  }

  test('a cold start on Vercel builds the (integrity-critical) indexes but pre-creates no collections', async () => {
    const vercel = await coldStartCommands(connectionOptions(true), 'zorx-ms-coldstart-vercel');
    expect(vercel).toContain('find');
    expect(vercel).toContain('createIndexes'); // e.g. the unique attendance index that refuses a 2nd check-in
    expect(vercel.filter((c) => c === 'create')).toEqual([]);
  });

  test('regression: on a brand-new database in Vercel mode a second check-in is still refused', async () => {
    const options = { ...connectionOptions(true), dbName: 'zorx-ms-fresh-vercel' };
    const fresh = await mongoose.createConnection(uri, options).asPromise();
    try {
      const Attendance = fresh.model('Attendance', mongoose.model('Attendance').schema);
      await Attendance.init(); // what Mongoose does on its own once the model is used (autoIndex)
      const key = { employeeId: new mongoose.Types.ObjectId(), date: new Date('2026-12-11T00:00:00Z') };
      const punch = () => Attendance.findOneAndUpdate({ ...key, checkIn: null }, { $set: { checkIn: { timestamp: new Date() } } }, { upsert: true, new: true });
      await punch();
      await expect(punch()).rejects.toMatchObject({ code: 11000 });
      expect(await Attendance.countDocuments(key)).toBe(1);
    } finally {
      await fresh.dropDatabase();
      await fresh.close();
    }
  });
});

describe('database gate (one connection per instance)', () => {
  test('concurrent callers share ONE connection attempt; later calls do not reconnect', async () => {
    let connected = false;
    const connect = jest.fn(async () => {
      await new Promise((r) => setTimeout(r, 30));
      connected = true;
    });
    const onConnected = jest.fn();
    const gate = createDatabaseGate({ connect, onConnected, isConnected: () => connected });
    await Promise.all(Array.from({ length: 25 }, () => gate.ensure()));
    await gate.ensure();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(gate.connected).toBe(true);
  });

  test('a failed attempt is retried by the next caller (no process exit, instance not poisoned)', async () => {
    let connected = false;
    const connect = jest.fn().mockRejectedValueOnce(new Error('atlas unreachable')).mockImplementation(async () => (connected = true));
    const gate = createDatabaseGate({ connect, isConnected: () => connected });
    await expect(gate.ensure()).rejects.toThrow('atlas unreachable');
    await expect(gate.ensure()).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  test('a failing post-connect hook never fails requests', async () => {
    let connected = false;
    const gate = createDatabaseGate({
      connect: async () => (connected = true),
      onConnected: () => {
        throw new Error('hook failed');
      },
      isConnected: () => connected,
    });
    await expect(gate.ensure()).resolves.toBeUndefined();
  });
});

describe('serverless app: cold start and concurrency', () => {
  test('health checks answer without touching the database', async () => {
    const connect = connectTo();
    const { app } = createServerlessApp({ connect, attach: jest.fn() });
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/api/health')).status).toBe(200);
    expect((await request(app).get('/api/version')).status).toBe(200);
    expect(connect).not.toHaveBeenCalled();
  });

  test('30 simultaneous requests on a cold instance open exactly one connection, then all reach their route', async () => {
    const connect = connectTo(100);
    const { app } = createServerlessApp({ connect, attach: jest.fn() });
    const responses = await Promise.all(Array.from({ length: 30 }, () => request(app).get('/api/auth/me')));
    expect(connect).toHaveBeenCalledTimes(1);
    // 401 TOKEN_MISSING = the request passed the database gate and reached auth (not 503).
    expect(responses.map((r) => r.status)).toEqual(Array(30).fill(401));
    expect(responses.every((r) => r.body.code === 'TOKEN_MISSING')).toBe(true);
  });

  test('database unavailable: clear 503 SERVER_STARTING with Retry-After, and the next request retries', async () => {
    const connect = jest.fn().mockRejectedValueOnce(new Error('down')).mockImplementation(async () => mongoose.connection);
    const { app } = createServerlessApp({ connect, attach: jest.fn() });
    const first = await request(app).get('/api/auth/me');
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('SERVER_STARTING');
    expect(first.headers['retry-after']).toBe('5');
    const second = await request(app).get('/api/auth/me');
    expect(second.status).toBe(401);
    expect(connect).toHaveBeenCalledTimes(2);
  });
});

describe('serverless app: authentication, attendance, uploads', () => {
  let app;
  let otherInstance;

  beforeAll(async () => {
    ({ app } = createServerlessApp({ connect: connectTo(), attach: jest.fn() }));
    ({ app: otherInstance } = createServerlessApp({ connect: connectTo(), attach: jest.fn() }));
  });

  beforeEach(async () => {
    await connectTo()();
    for (const c of Object.values(mongoose.connection.collections)) await c.deleteMany({});
    invalidatePrincipalCache();
    await OfficeSettings.create({ officeName: 'ZORX INDIA', ...OFFICE, attendanceRadius: 200, workingStartTime: '09:30', workingEndTime: '18:00', breakDurationMinutes: 60, timezone: 'Asia/Kolkata' });
  });

  test('sign-in issues the same short-lived token and httpOnly / Strict / /api/auth refresh cookie', async () => {
    await account('staff@zorx.test');
    const { res, accessToken } = await signIn(app, 'staff@zorx.test');
    const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('zorx_rt='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/auth/);
    const me = await request(app).get('/api/auth/me').set(bearer(accessToken));
    expect(me.status).toBe(200);
    expect(me.body.data.role).toBe(ROLES.EMPLOYEE);
  });

  test('a token issued by one instance is accepted by another (stateless JWT, shared database sessions)', async () => {
    await account('staff@zorx.test');
    const { accessToken } = await signIn(app, 'staff@zorx.test');
    expect((await request(otherInstance).get('/api/auth/me').set(bearer(accessToken))).status).toBe(200);
  });

  test('authorization is unchanged: wrong password, forged token and employee → admin route are refused', async () => {
    await account('staff@zorx.test');
    expect((await request(app).post('/api/auth/login').set(CLIENT).send({ email: 'staff@zorx.test', password: 'wrong-password' })).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set(bearer('forged.token.value'))).status).toBe(401);
    const { accessToken } = await signIn(app, 'staff@zorx.test');
    expect((await request(app).get('/api/reports/leave/stats').set(bearer(accessToken))).status).toBe(403);
  });

  test('simultaneous check-ins on two instances record exactly one attendance', async () => {
    const { employee } = await account('staff@zorx.test');
    const { accessToken } = await signIn(app, 'staff@zorx.test');
    const results = await Promise.all([
      request(app).post('/api/attendance/check-in').set(bearer(accessToken)).send(OFFICE),
      request(otherInstance).post('/api/attendance/check-in').set(bearer(accessToken)).send(OFFICE),
      request(app).post('/api/attendance/check-in').set(bearer(accessToken)).send(OFFICE),
      request(otherInstance).post('/api/attendance/check-in').set(bearer(accessToken)).send(OFFICE),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(3);
    expect(await Attendance.countDocuments({ employeeId: employee._id })).toBe(1);
  });

  test('on Vercel, documents and payslips are stored in GridFS through the serverless app (no disk) and download again', async () => {
    const employee = await account('staff@zorx.test');
    await account('hr@zorx.test', ROLES.ADMIN);
    const staff = await signIn(app, 'staff@zorx.test');
    const hr = await signIn(app, 'hr@zorx.test');
    const pdf = Buffer.from('%PDF-1.4\n%test\n');
    await withEnv({ VERCEL: '1' }, async () => {
      const doc = await request(app).post('/api/documents').set(bearer(staff.accessToken)).field('documentType', 'ID_PROOF').attach('file', pdf, { filename: 'id.pdf', contentType: 'application/pdf' });
      expect(doc.status).toBe(201);
      const payslip = await request(app)
        .post('/api/documents/payslips')
        .set(bearer(hr.accessToken))
        .field('employeeId', String(employee.employee._id))
        .field('period', '2026-10')
        .attach('file', pdf, { filename: 'p.pdf', contentType: 'application/pdf' });
      expect(payslip.status).toBe(201);
      const dl = await request(otherInstance).get(`/api/documents/${payslip.body.data._id}/download`).set(bearer(staff.accessToken));
      expect(dl.status).toBe(200); // served by another instance from the shared database
    });
    const stored = await ProfileDocument.find({}).lean();
    expect(stored.map((d) => d.storage)).toEqual(['gridfs', 'gridfs']);
  });

  test('forgot-password replies at once and its email work is kept alive with waitUntil', async () => {
    await account('staff@zorx.test');
    const waitUntil = jest.fn();
    await withVercelRequestContext(waitUntil, async () => {
      const res = await request(app).post('/api/auth/forgot-password').send({ email: 'staff@zorx.test' });
      expect(res.status).toBe(200);
      expect(res.body.message).toBe('If an account exists for this email address, an OTP will be sent.');
    });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0][0]).resolves.toBeUndefined(); // settles; never rejects into the request
  });
});

describe('Vercel connection-pool tracking', () => {
  test('off Vercel nothing is attached', () => {
    const attach = jest.fn();
    expect(trackDatabasePool(mongoose.connection, attach)).toBe(false);
    expect(attach).not.toHaveBeenCalled();
  });

  test("attachDatabasePool accepts Mongoose's MongoDB client and keeps the instance alive after a query", async () => {
    await connectTo()();
    await withEnv({ VERCEL: '1', VERCEL_URL: 'zorx-api-test.vercel.app', VERCEL_REGION: 'bom1' }, async () => {
      expect(trackDatabasePool(mongoose.connection, attachDatabasePool)).toBe(true); // throws "Unsupported database pool type" otherwise
      const waitUntil = jest.fn();
      await withVercelRequestContext(waitUntil, async () => {
        await User.countDocuments({});
      });
      expect(waitUntil).toHaveBeenCalled();
      await Promise.all(waitUntil.mock.calls.map(([p]) => p)); // resolves once the idle window passes
    });
  });
});

describe('profile pictures on Vercel', () => {
  test('Cloudinary is required on Vercel in every environment (no fall-back to the temporary disk)', async () => {
    const { parseCloudinary } = await import('../src/config/env.js');
    expect(parseCloudinary('development', false)).toMatchObject({ enabled: false, expected: false }); // local dev: disk allowed
    expect(parseCloudinary('development', true)).toMatchObject({ enabled: false, expected: true }); // Vercel preview: refused
    expect(parseCloudinary('production', true)).toMatchObject({ enabled: false, expected: true });
  });
});

describe('work after the response', () => {
  test('runAfterResponse never throws into the caller and logs failures', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(runAfterResponse(() => Promise.reject(new Error('smtp down')), 'test-task')).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith('[test-task] failed:', 'smtp down');
    } finally {
      error.mockRestore();
    }
  });
});
