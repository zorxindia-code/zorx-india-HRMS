import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { env, parseCloudinary } from '../src/config/env.js';
import { assertDatabaseAllowedHere } from '../src/config/db.js';
import { vercelClientIp, VERCEL_TRUST_PROXY } from '../src/middleware/clientIp.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ROLES } from '../src/utils/constants.js';
import { PROFILE_PICTURES_DIR } from '../src/services/fileStorageService.js';

const SERVER_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'Test@12345';
const CLIENT = { 'X-ZORX-Client': 'session', 'X-ZORX-CSRF': '1' };
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

describe('client IP on Vercel', () => {
  const ipApp = () => {
    const app = express();
    app.set('trust proxy', VERCEL_TRUST_PROXY);
    app.use(vercelClientIp);
    app.get('/ip', (req, res) => res.json({ ip: req.ip }));
    return app;
  };

  test("Vercel's own header wins; a client-supplied X-Forwarded-For is ignored", async () => {
    const res = await request(ipApp()).get('/ip').set('X-Forwarded-For', '6.6.6.6').set('x-vercel-forwarded-for', '203.0.113.9');
    expect(res.body.ip).toBe('203.0.113.9');
  });

  test('with only X-Forwarded-For (Vercel overwrites it) a spoofed left-hand entry is never used', async () => {
    const res = await request(ipApp()).get('/ip').set('X-Forwarded-For', '6.6.6.6, 203.0.113.10');
    expect(res.body.ip).toBe('203.0.113.10');
  });

  test('on Vercel the app trusts exactly one hop, whatever TRUST_PROXY says (e.g. a Render value of 2)', () => {
    const saved = env.attendanceNetwork.trustProxy;
    process.env.VERCEL = '1';
    env.attendanceNetwork.trustProxy = '2';
    try {
      expect(createApp().get('trust proxy')).toBe(1);
    } finally {
      delete process.env.VERCEL;
      env.attendanceNetwork.trustProxy = saved;
    }
    expect(createApp().get('trust proxy')).toBe(1); // Render default (TRUST_PROXY unset → 1), unchanged
  });
});

describe('preview / staging can never open the production database', () => {
  test.each([
    [{ onVercel: true, vercelEnv: 'preview', dbName: 'zorx_ms' }, true],
    [{ onVercel: true, vercelEnv: 'development', dbName: 'zorx_ms' }, true],
    [{ onVercel: true, vercelEnv: undefined, dbName: 'zorx_ms' }, true],
    [{ onVercel: true, vercelEnv: 'preview', dbName: 'zorx_ms_staging' }, false],
    [{ onVercel: true, vercelEnv: 'production', dbName: 'zorx_ms' }, false],
    [{ onVercel: false, vercelEnv: undefined, dbName: 'zorx_ms' }, false], // Render / local
    [{ onVercel: true, vercelEnv: 'production', dbName: 'zorx_ms', role: 'staging' }, true], // staging project's own "production"
    [{ onVercel: false, vercelEnv: undefined, dbName: 'zorx_ms', role: 'staging' }, true],
    [{ onVercel: true, vercelEnv: 'production', dbName: 'zorx_ms_staging', role: 'staging' }, false],
  ])('%j → refused: %s', (args, refused) => {
    const run = () => assertDatabaseAllowedHere(args);
    if (refused) expect(run).toThrow(/production database/);
    else expect(run).not.toThrow();
  });

  test('extra production names can be protected with PRODUCTION_DB_NAMES', () => {
    process.env.PRODUCTION_DB_NAMES = 'zorx_ms, zorx_ms_backup';
    try {
      expect(() => assertDatabaseAllowedHere({ onVercel: true, vercelEnv: 'preview', dbName: 'zorx_ms_backup' })).toThrow();
    } finally {
      delete process.env.PRODUCTION_DB_NAMES;
    }
  });
});

describe('profile pictures', () => {
  const app = createApp();
  let picturesBefore;

  async function account(email, role = ROLES.EMPLOYEE) {
    const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
    const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-01'), profileImage: 'https://api.zorxindia.online/uploads/profile-pictures/lost.png' });
    user.employeeId = employee._id;
    await user.save();
    const res = await request(app).post('/api/auth/login').set(CLIENT).send({ email, password: PASSWORD });
    return { employee, token: res.body.data.accessToken };
  }
  const upload = (token, url = '/api/employees/me/profile-picture') => request(app).post(url).set(bearer(token)).attach('file', PNG, { filename: 'me.png', contentType: 'image/png' });

  beforeAll(startTestDb);
  afterAll(stopTestDb);
  beforeEach(async () => {
    await clearTestDb();
    picturesBefore = new Set(fs.existsSync(PROFILE_PICTURES_DIR) ? fs.readdirSync(PROFILE_PICTURES_DIR) : []);
  });
  afterEach(() => {
    for (const f of fs.existsSync(PROFILE_PICTURES_DIR) ? fs.readdirSync(PROFILE_PICTURES_DIR) : []) if (!picturesBefore.has(f)) fs.unlinkSync(path.join(PROFILE_PICTURES_DIR, f));
  });

  test('an employee with a broken legacy picture can replace their OWN picture; nobody else is touched', async () => {
    const me = await account('me@zorx.test');
    const other = await account('other@zorx.test');
    const res = await upload(me.token);
    expect(res.status).toBe(200);
    expect(res.body.data._id).toBe(String(me.employee._id));
    expect(res.body.data.profileImage).toMatch(/\/uploads\/profile-pictures\/[0-9a-f-]{36}\.png$/); // local dev: disk
    expect((await Employee.findById(other.employee._id).lean()).profileImage).toContain('lost.png');
  });

  test('a malformed id in the URL is a clear 400, not a server error', async () => {
    const me = await account('me@zorx.test');
    for (const url of ['/api/documents/not-an-id/download', '/api/employees/me/../not-an-id']) {
      const res = await request(app).get(url).set(bearer(me.token));
      expect(res.status).not.toBe(500);
    }
    const res = await request(app).get('/api/documents/not-an-id/download').set(bearer(me.token));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/invalid id/);
  });

  test("an employee cannot use HR's route to change someone else's picture", async () => {
    const me = await account('me@zorx.test');
    const other = await account('other@zorx.test');
    expect((await upload(me.token, `/api/employees/${other.employee._id}/profile-picture`)).status).toBe(403);
  });

  test('on Vercel without Cloudinary the upload is refused — never kept on the temporary disk — and the record is unchanged', async () => {
    const saved = env.cloudinary;
    env.cloudinary = parseCloudinary('production', true); // what a Vercel deployment without Cloudinary variables parses
    try {
      const me = await account('me@zorx.test');
      const res = await upload(me.token);
      expect(res.status).toBe(503);
      expect(res.body.message).toBe('Profile picture storage is not configured. Please contact HR/Admin.');
      expect((await Employee.findById(me.employee._id).lean()).profileImage).toContain('lost.png');
      const leftovers = (fs.existsSync(PROFILE_PICTURES_DIR) ? fs.readdirSync(PROFILE_PICTURES_DIR) : []).filter((f) => !picturesBefore.has(f));
      expect(leftovers).toEqual([]);
    } finally {
      env.cloudinary = saved;
    }
  });
});

describe('Render rollback: the long-running server still starts and serves', () => {
  let mongo;
  const freePort = () =>
    new Promise((resolve) => {
      const srv = net.createServer().listen(0, () => {
        const { port } = srv.address();
        srv.close(() => resolve(port));
      });
    });

  beforeAll(async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    mongo = await MongoMemoryServer.create();
  });
  afterAll(async () => mongo?.stop());

  test('`node src/server.js` (Render start command) answers health, version and API routes', async () => {
    const port = await freePort();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zorx-render-smoke-')); // no .env here: nothing real is loaded
    const child = spawn(process.execPath, [path.join(SERVER_ROOT, 'src/server.js')], {
      cwd,
      env: { PATH: process.env.PATH, NODE_ENV: 'production', RENDER: 'true', RENDER_GIT_COMMIT: 'abc1234def', PORT: String(port), MONGODB_URI: mongo.getUri(), MONGODB_DB: 'zorx-render-smoke', JWT_SECRET: 'render-smoke-secret' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start:\n${output}`)), 20_000);
        const check = setInterval(() => {
          if (output.includes('listening on port')) {
            clearInterval(check);
            clearTimeout(timer);
            resolve();
          }
        }, 50);
      });
      const base = `http://127.0.0.1:${port}`;
      expect((await fetch(`${base}/health`)).status).toBe(200);
      expect(await (await fetch(`${base}/api/version`)).json()).toMatchObject({ commit: 'abc1234', platform: 'render' });
      const me = await fetch(`${base}/api/auth/me`);
      expect(me.status).toBe(401);
      expect((await me.json()).code).toBe('TOKEN_MISSING');
      expect(output).toContain('[db] connected');
    } finally {
      child.kill();
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }, 40_000);
});
