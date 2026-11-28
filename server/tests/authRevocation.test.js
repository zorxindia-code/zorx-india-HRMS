import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ROLES } from '../src/utils/constants.js';
import { signToken } from '../src/middleware/auth.js';

// Several Vercel instances each have their own memory. A deactivation, role change
// or sign-out made through ONE instance must take effect on EVERY instance at the
// very next request — no stale per-instance cache may keep access alive.

const PASSWORD = 'Test@12345';
const CLIENT = { 'X-ZORX-Client': 'session', 'X-ZORX-CSRF': '1' };
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

let instanceA;
let instanceB;

async function account(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-01') });
  user.employeeId = employee._id;
  await user.save();
  return { user, employee };
}

async function signIn(app, email) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').set(CLIENT).send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return { agent, token: res.body.data.accessToken };
}

const savedNodeEnv = process.env.NODE_ENV;
beforeAll(async () => {
  // Production cache rules (the principal cache reads these per call; the app itself stays in test mode).
  process.env.NODE_ENV = 'production';
  process.env.VERCEL = '1'; // Vercel defaults (principal cache off) for this whole file
  instanceA = createApp();
  instanceB = createApp();
  await startTestDb();
});
afterAll(async () => {
  delete process.env.VERCEL;
  process.env.NODE_ENV = savedNodeEnv;
  await stopTestDb();
});
beforeEach(clearTestDb);

test('deactivating an employee on one instance locks them out on another at the next request', async () => {
  const { employee } = await account('staff@zorx.test');
  await account('hr@zorx.test', ROLES.ADMIN);
  const staff = await signIn(instanceB, 'staff@zorx.test');
  const hr = await signIn(instanceA, 'hr@zorx.test');
  expect((await request(instanceB).get('/api/auth/me').set(bearer(staff.token))).status).toBe(200); // warm B

  const off = await request(instanceA).patch(`/api/employees/${employee._id}/status`).set(bearer(hr.token)).send({ status: 'INACTIVE' });
  expect(off.status).toBe(200);
  const after = await request(instanceB).get('/api/auth/me').set(bearer(staff.token));
  expect(after.status).toBe(403);
  // Their refresh cookie is dead too (sessions revoked), so no new access token either.
  expect((await staff.agent.post('/api/auth/refresh').set(CLIENT)).status).toBe(401);
});

test('a role downgrade made elsewhere (another instance, a database console) applies at the next request', async () => {
  const { user } = await account('lead@zorx.test', ROLES.ADMIN);
  const { token } = await signIn(instanceA, 'lead@zorx.test');
  expect((await request(instanceB).get('/api/reports/leave/stats').set(bearer(token))).status).toBe(200);
  // Raw write: bypasses this process's cache-clearing hooks, like a write from another instance.
  await User.collection.updateOne({ _id: user._id }, { $set: { role: ROLES.EMPLOYEE } });
  expect((await request(instanceB).get('/api/reports/leave/stats').set(bearer(token))).status).toBe(403);
});

test('signing out one device stops that device’s access token everywhere at once; the other device keeps working', async () => {
  await account('staff@zorx.test');
  const phone = await signIn(instanceA, 'staff@zorx.test');
  const laptop = await signIn(instanceB, 'staff@zorx.test');
  expect((await request(instanceB).get('/api/auth/me').set(bearer(phone.token))).status).toBe(200);

  expect((await phone.agent.post('/api/auth/logout').set(CLIENT).set(bearer(phone.token))).status).toBe(200);
  const stale = await request(instanceB).get('/api/auth/me').set(bearer(phone.token));
  expect(stale.status).toBe(401);
  expect(stale.body.code).toBe('SESSION_INVALID');
  expect((await request(instanceA).get('/api/auth/me').set(bearer(laptop.token))).status).toBe(200);
});

test('“sign out everywhere” stops every access token on every instance', async () => {
  await account('staff@zorx.test');
  const one = await signIn(instanceA, 'staff@zorx.test');
  const two = await signIn(instanceB, 'staff@zorx.test');
  expect((await one.agent.post('/api/auth/logout-all').set(CLIENT).set(bearer(one.token))).status).toBe(200);
  expect((await request(instanceB).get('/api/auth/me').set(bearer(one.token))).status).toBe(401);
  expect((await request(instanceA).get('/api/auth/me').set(bearer(two.token))).status).toBe(401);
});

test('a token for a session that never existed, or belongs to someone else, is refused', async () => {
  const { user } = await account('staff@zorx.test');
  await account('other@zorx.test');
  const other = await signIn(instanceA, 'other@zorx.test');
  const { sid } = JSON.parse(Buffer.from(other.token.split('.')[1], 'base64url').toString());
  const { signAccessToken } = await import('../src/middleware/auth.js');
  const borrowed = signAccessToken(user, sid).token; // valid signature, someone else's session
  expect((await request(instanceB).get('/api/auth/me').set(bearer(borrowed))).status).toBe(401);
  const invented = signAccessToken(user, '64b000000000000000000000').token;
  expect((await request(instanceB).get('/api/auth/me').set(bearer(invented))).status).toBe(401);
});

test('legacy 8-hour tokens (app versions from before sessions) keep working, and still stop on deactivation', async () => {
  const { user } = await account('old@zorx.test');
  const legacy = signToken(user);
  expect((await request(instanceA).get('/api/auth/me').set(bearer(legacy))).status).toBe(200);
  await User.collection.updateOne({ _id: user._id }, { $set: { status: 'INACTIVE' } });
  expect((await request(instanceB).get('/api/auth/me').set(bearer(legacy))).status).toBe(403);
});

test('contrast — with Render’s 15 s cache a change made outside this process would be seen late (why Vercel turns it off)', async () => {
  const { invalidatePrincipalCache } = await import('../src/services/principalCache.js');
  const { user } = await account('lead@zorx.test', ROLES.ADMIN);
  const { token } = await signIn(instanceA, 'lead@zorx.test');
  delete process.env.VERCEL;
  try {
    invalidatePrincipalCache();
    expect((await request(instanceB).get('/api/reports/leave/stats').set(bearer(token))).status).toBe(200); // cached now
    await User.collection.updateOne({ _id: user._id }, { $set: { role: ROLES.EMPLOYEE } });
    expect((await request(instanceB).get('/api/reports/leave/stats').set(bearer(token))).status).toBe(200); // stale
  } finally {
    process.env.VERCEL = '1';
    invalidatePrincipalCache();
  }
});

test('principal cache: off by default on Vercel, 15 s on Render, overridable', async () => {
  const { getCachedPrincipal, setCachedPrincipal, principalCacheGeneration } = await import('../src/services/principalCache.js');
  try {
    setCachedPrincipal('u1', principalCacheGeneration(), {}, null);
    expect(getCachedPrincipal('u1')).toBeNull(); // VERCEL=1 → never cached
    delete process.env.VERCEL;
    setCachedPrincipal('u1', principalCacheGeneration(), {}, null);
    expect(getCachedPrincipal('u1')).not.toBeNull(); // Render keeps its 15 s cache
    expect(getCachedPrincipal('u1', Date.now() + 15_001)).toBeNull();
    process.env.PRINCIPAL_CACHE_MS = '0';
    setCachedPrincipal('u2', principalCacheGeneration(), {}, null);
    expect(getCachedPrincipal('u2')).toBeNull(); // explicit override
  } finally {
    delete process.env.PRINCIPAL_CACHE_MS;
    process.env.VERCEL = '1';
  }
});
