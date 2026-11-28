import request from 'supertest';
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
