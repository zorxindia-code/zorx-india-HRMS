import request from 'supertest';
import { jest } from '@jest/globals';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';

// The real /api/auth/login limiter (20 attempts / 15 min per IP, active in
// production only) is shared by two separate app instances — as on Vercel, where
// consecutive requests from one office IP can land on different instances.
// The app is loaded in production mode for this file only (isolated module registry).

let createApp;
beforeAll(async () => {
  process.env.NODE_ENV = 'production';
  ({ createApp } = await import('../src/app.js'));
  await startTestDb();
});
afterAll(async () => {
  await stopTestDb();
  process.env.NODE_ENV = 'test';
});
beforeEach(clearTestDb);

test('20 failed sign-ins in total across two instances, then the 21st is refused on either one', async () => {
  const a = createApp();
  const b = createApp();
  const attempt = (app) => request(app).post('/api/auth/login').set('X-Forwarded-For', '203.0.113.50').send({ email: 'nobody@zorx.test', password: 'wrong-password' });
  for (let i = 0; i < 20; i += 1) {
    const res = await attempt(i % 2 ? b : a);
    expect(res.status).toBe(401);
  }
  const blockedA = await attempt(a);
  const blockedB = await attempt(b);
  expect(blockedA.status).toBe(429);
  expect(blockedB.status).toBe(429);
  expect(blockedA.body.message).toBe('Too many login attempts. Please try again later.');
});

test('FAIL CLOSED: when the attempt counter cannot be written, even the CORRECT password is refused (no bypass)', async () => {
  const { User } = await import('../src/models/User.js');
  const { RateLimit } = await import('../src/models/RateLimit.js');
  const { AuthSession } = await import('../src/models/AuthSession.js');
  await User.create({ email: 'staff@zorx.test', passwordHash: await User.hashPassword('Correct@12345'), role: 'EMPLOYEE' });
  const app = createApp();
  const spy = jest.spyOn(RateLimit.collection, 'findOneAndUpdate').mockRejectedValue(new Error('write concern timeout'));
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const res = await request(app).post('/api/auth/login').set('X-Forwarded-For', '203.0.113.60').send({ email: 'staff@zorx.test', password: 'Correct@12345' });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ success: false, code: 'RATE_LIMIT_UNAVAILABLE' });
    expect(res.body.data).toBeUndefined(); // no token
    expect(await AuthSession.countDocuments({})).toBe(0); // no session created
  } finally {
    spy.mockRestore();
    error.mockRestore();
  }
  // Once the database recovers, sign-in works again.
  expect((await request(app).post('/api/auth/login').set('X-Forwarded-For', '203.0.113.60').send({ email: 'staff@zorx.test', password: 'Correct@12345' })).status).toBe(200);
});
