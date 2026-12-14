import { jest } from '@jest/globals';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ROLES } from '../src/utils/constants.js';
import { watchPrincipalChanges, isIgnorableChange } from '../src/services/principalWatch.js';
import { getCachedPrincipal, principalCacheTtlMs, setCachedPrincipal, principalCacheGeneration } from '../src/services/principalCache.js';

// Change streams need a replica set (Atlas always is one). Writes made through `outside`
// (its own client, no Mongoose hooks) stand in for another backend instance or the console.
const DB = 'zorx-watch-test';
const PASSWORD = 'Watch@12345';
let replSet;
let outside;
let stopWatch;
const app = createApp();
const savedTtl = process.env.PRINCIPAL_CACHE_MS;

jest.setTimeout?.(60000);
const waitFor = async (check, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

async function makeEmployee(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role, status: 'ACTIVE' });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${email}`, firstName: 'W', lastName: 'T', joiningDate: new Date() });
  user.employeeId = employee._id;
  await user.save();
  return user;
}

async function signIn(email) {
  const res = await request(app).post('/api/auth/login').set('X-ZORX-Client', 'session').send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.data.accessToken;
}

beforeAll(async () => {
  process.env.PRINCIPAL_CACHE_MS = '90000';
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await replSet.waitUntilRunning();
  await mongoose.connect(replSet.getUri(), { dbName: DB });
  await Promise.all([User.createCollection(), Employee.createCollection()]);
  outside = await new mongoose.mongo.MongoClient(replSet.getUri()).connect(); // same driver/BSON as Mongoose
}, 60000);

afterAll(async () => {
  if (stopWatch) await stopWatch();
  await outside?.close();
  await mongoose.disconnect();
  await replSet?.stop();
  if (savedTtl === undefined) delete process.env.PRINCIPAL_CACHE_MS;
  else process.env.PRINCIPAL_CACHE_MS = savedTtl;
});

describe('account cache follows changes from other instances', () => {
  test('cache is limited to 15 s until the change stream is confirmed live, then 90 s', async () => {
    expect(principalCacheTtlMs()).toBe(15000);
    stopWatch = watchPrincipalChanges({ retryMs: 200 });
    expect(await waitFor(() => principalCacheTtlMs() === 90000)).toBe(true);
  });

  test('a stalled stream (no heartbeat for 5 s) drops back to 15 s even if it never reported an error', async () => {
    const now = Date.now();
    expect(principalCacheTtlMs(now)).toBe(90000);
    expect(principalCacheTtlMs(now + 6000)).toBe(15000); // no resume-token advance for 6 s
    // An entry cached while live is not trusted past 15 s once the heartbeat is stale.
    setCachedPrincipal('stall-test', principalCacheGeneration(), { _id: 'stall-test' }, null, now);
    expect(getCachedPrincipal('stall-test', now + 3000)).not.toBeNull(); // live, fresh beat
    expect(getCachedPrincipal('stall-test', now + 20000)).toBeNull(); // beat stale → 15 s limit
  });

  test('deactivation made outside this instance is enforced on the next request', async () => {
    const user = await makeEmployee('deact@zorx.test');
    const token = await signIn('deact@zorx.test');
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(getCachedPrincipal(user._id)).not.toBeNull();

    await outside.db(DB).collection('users').updateOne({ _id: user._id }, { $set: { status: 'INACTIVE' } });
    expect(await waitFor(() => getCachedPrincipal(user._id) === null)).toBe(true);
    const after = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(403);
  });

  test('role change made outside this instance applies on the next request', async () => {
    const user = await makeEmployee('role@zorx.test');
    const token = await signIn('role@zorx.test');
    const denied = await request(app).get('/api/employees').set('Authorization', `Bearer ${token}`);
    expect(denied.status).toBe(403);
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`); // cached again

    await outside.db(DB).collection('users').updateOne({ _id: user._id }, { $set: { role: ROLES.ADMIN } });
    expect(await waitFor(() => getCachedPrincipal(user._id) === null)).toBe(true);
    const allowed = await request(app).get('/api/employees').set('Authorization', `Bearer ${token}`);
    expect(allowed.status).toBe(200);
  });

  test('sign-out everywhere from another instance ends this session', async () => {
    const user = await makeEmployee('revoke@zorx.test');
    const token = await signIn('revoke@zorx.test');
    await new Promise((r) => setTimeout(r, 1100)); // revocation compares whole seconds
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    await outside.db(DB).collection('users').updateOne({ _id: user._id }, { $set: { sessionsRevokedAt: new Date() } });
    expect(await waitFor(() => getCachedPrincipal(user._id) === null)).toBe(true);
    const after = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(401);
  });

  test('an employee-profile change outside this instance clears the cache too', async () => {
    const user = await makeEmployee('emp@zorx.test');
    const token = await signIn('emp@zorx.test');
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(getCachedPrincipal(user._id)).not.toBeNull();
    await outside.db(DB).collection('employees').updateOne({ userId: user._id }, { $set: { designation: 'Lead' } });
    expect(await waitFor(() => getCachedPrincipal(user._id) === null)).toBe(true);
  });

  test("sign-in's own lastLogin write does not empty the cache", async () => {
    const user = await makeEmployee('last@zorx.test');
    await signIn('last@zorx.test'); // seeds the cache, then writes lastLogin
    await new Promise((r) => setTimeout(r, 1000)); // let the change event arrive
    expect(getCachedPrincipal(user._id)).not.toBeNull();
  });

  test('if the stream closes, the cache drops back to 15 s at once and the stream re-opens', async () => {
    // Dropping the database invalidates every change stream on it.
    await outside.db(DB).collection('scratch').insertOne({ a: 1 });
    await outside.db(DB).dropDatabase();
    expect(await waitFor(() => principalCacheTtlMs() === 15000, 5000)).toBe(true);
    expect(await waitFor(() => principalCacheTtlMs() === 90000, 8000)).toBe(true);
  });

  test('lastLogin-only filter is narrow', () => {
    expect(isIgnorableChange({ operationType: 'update', updateDescription: { updatedFields: { lastLogin: new Date() } } })).toBe(true);
    expect(isIgnorableChange({ operationType: 'update', updateDescription: { updatedFields: { lastLogin: 1, status: 'INACTIVE' } } })).toBe(false);
    expect(isIgnorableChange({ operationType: 'update', updateDescription: { updatedFields: { lastLogin: 1 }, removedFields: ['role'] } })).toBe(false);
    expect(isIgnorableChange({ operationType: 'replace' })).toBe(false);
    expect(isIgnorableChange({ operationType: 'delete' })).toBe(false);
  });
});

describe('without change streams (standalone server)', () => {
  test('the cache stays at 15 s and the server keeps working', async () => {
    if (stopWatch) await stopWatch();
    stopWatch = null;
    const standalone = await MongoMemoryServer.create();
    const conn = await mongoose.createConnection(standalone.getUri(), { dbName: DB }).asPromise();
    const warnings = [];
    const stop = watchPrincipalChanges({ connection: conn, retryMs: 60000, log: { warn: (m) => warnings.push(m) } });
    expect(await waitFor(() => warnings.length > 0, 5000)).toBe(true);
    expect(principalCacheTtlMs()).toBe(15000);
    await stop();
    await conn.close();
    await standalone.stop();
  }, 30000);
});
