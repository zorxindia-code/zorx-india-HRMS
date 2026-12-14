import { jest } from '@jest/globals';
import fs from 'fs';
import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { env, parseCloudinary } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { PROFILE_PICTURES_DIR } from '../src/services/fileStorageService.js';
import { signParams, ownedPublicIdFromUrl } from '../src/services/cloudinaryService.js';
import { ROLES } from '../src/utils/constants.js';

const app = createApp();
const PASSWORD = 'Test@12345';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
// A fake account — the real one is blanked in setupEnv.js and never reached.
const FAKE = { cloudName: 'testcloud', apiKey: '111', apiSecret: 'not-a-real-secret', folder: 'zorx_hrms', enabled: true, expected: true, problem: null };

async function setup(role, email) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: role, lastName: 'Test', joiningDate: new Date('2025-01-01') });
  user.employeeId = employee._id;
  await user.save();
  const token = (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { user, employee, token };
}
const upload = (token, id) => request(app).post(`/api/employees/${id}/profile-picture`).set('Authorization', `Bearer ${token}`).attach('file', TINY_PNG, { filename: 'me.png', contentType: 'image/png' });

const realFetch = globalThis.fetch;
const realConfig = { ...env.cloudinary };
let calls;
let failUpload;
let localBefore;

beforeAll(async () => {
  await startTestDb();
});
afterAll(async () => {
  await stopTestDb();
});
beforeEach(async () => {
  await clearTestDb();
  Object.assign(env.cloudinary, FAKE);
  calls = [];
  failUpload = false;
  localBefore = new Set(fs.readdirSync(PROFILE_PICTURES_DIR));
  globalThis.fetch = async (url, init) => {
    const form = Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : `<file ${v.size}b ${v.type}>`]));
    calls.push({ url: String(url), form });
    if (String(url).endsWith('/image/upload')) {
      if (failUpload) return new Response(JSON.stringify({ error: { message: 'Invalid Signature' } }), { status: 401 });
      const n = calls.length;
      return new Response(JSON.stringify({ secure_url: `https://res.cloudinary.com/testcloud/image/upload/v17000${n}/${form.folder}/${form.public_id}.png`, public_id: `${form.folder}/${form.public_id}` }), { status: 200 });
    }
    return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  Object.assign(env.cloudinary, realConfig);
  for (const f of fs.readdirSync(PROFILE_PICTURES_DIR)) if (!localBefore.has(f)) fs.unlinkSync(`${PROFILE_PICTURES_DIR}/${f}`);
});

describe('signing and ownership', () => {
  test("signature matches Cloudinary's documented example", () => {
    expect(signParams({ eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', public_id: 'sample_image', timestamp: 1315060510 }, 'abcd')).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });

  test('only images in our own cloud and folder are treated as ours', () => {
    expect(ownedPublicIdFromUrl('https://res.cloudinary.com/testcloud/image/upload/v123/zorx_hrms/profile-pictures/abc.png')).toBe('zorx_hrms/profile-pictures/abc');
    expect(ownedPublicIdFromUrl('https://res.cloudinary.com/testcloud/image/upload/zorx_hrms/profile-pictures/abc.jpg')).toBe('zorx_hrms/profile-pictures/abc');
    expect(ownedPublicIdFromUrl('https://res.cloudinary.com/othercloud/image/upload/v1/zorx_hrms/x.png')).toBeNull();
    expect(ownedPublicIdFromUrl('https://res.cloudinary.com/testcloud/image/upload/v1/other_folder/x.png')).toBeNull();
    expect(ownedPublicIdFromUrl('https://api.zorxindia.online/uploads/profile-pictures/x.png')).toBeNull();
    expect(ownedPublicIdFromUrl('/profile/ihsan.jpeg')).toBeNull();
    expect(ownedPublicIdFromUrl('')).toBeNull();
  });
});

describe('profile pictures on Cloudinary', () => {
  test('upload goes to zorx_hrms/profile-pictures, signed, and only the Cloudinary URL is stored', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const res = await upload(admin.token, emp.employee._id);
    expect(res.status).toBe(200);
    const [call] = calls;
    expect(call.url).toBe('https://api.cloudinary.com/v1_1/testcloud/image/upload');
    // Optimized on Cloudinary's side: at most 512×512 (never upscaled), q_auto, stored as WebP.
    expect(call.form).toMatchObject({ folder: 'zorx_hrms/profile-pictures', api_key: '111', overwrite: 'false', transformation: 'c_limit,w_512,h_512/q_auto:good', format: 'webp', file: `<file ${TINY_PNG.length}b image/png>` });
    expect(call.form.signature).toBe(
      signParams({ folder: call.form.folder, public_id: call.form.public_id, overwrite: 'false', transformation: call.form.transformation, format: 'webp', timestamp: call.form.timestamp }, FAKE.apiSecret)
    );
    expect(JSON.stringify(call.form)).not.toContain(FAKE.apiSecret);
    const saved = await Employee.findById(emp.employee._id);
    expect(saved.profileImage).toMatch(/^https:\/\/res\.cloudinary\.com\/testcloud\/image\/upload\/v\d+\/zorx_hrms\/profile-pictures\/[0-9a-f-]+\.png$/);
    expect(res.body.data.profileImage).toBe(saved.profileImage);
    // The temporary local copy is removed.
    expect(fs.readdirSync(PROFILE_PICTURES_DIR).filter((f) => !localBefore.has(f))).toHaveLength(0);
  });

  test('replacing a picture deletes the previous Cloudinary image, never seed or other images', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await Employee.findByIdAndUpdate(emp.employee._id, { profileImage: '/profile/ihsan.jpeg' });
    await upload(admin.token, emp.employee._id);
    expect(calls.map((c) => c.url.split('/').pop())).toEqual(['upload']); // seed image untouched
    const first = (await Employee.findById(emp.employee._id)).profileImage;
    await upload(admin.token, emp.employee._id);
    const destroy = calls.find((c) => c.url.endsWith('/image/destroy'));
    expect(destroy.form.public_id).toBe(ownedPublicIdFromUrl(first));
    expect((await Employee.findById(emp.employee._id)).profileImage).not.toBe(first);
  });

  test('if Cloudinary fails, the employee keeps the old picture and no file is left behind', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await Employee.findByIdAndUpdate(emp.employee._id, { profileImage: '/profile/ihsan.jpeg' });
    failUpload = true;
    const res = await upload(admin.token, emp.employee._id);
    expect(res.status).toBe(502);
    expect(res.body.message).toBe('Could not store the image right now. Please try again.');
    expect(JSON.stringify(res.body)).not.toMatch(/Invalid Signature|not-a-real-secret/);
    expect((await Employee.findById(emp.employee._id)).profileImage).toBe('/profile/ihsan.jpeg');
    expect(fs.readdirSync(PROFILE_PICTURES_DIR).filter((f) => !localBefore.has(f))).toHaveLength(0);
  });

  test('only HR/Admin can upload; non-images are rejected before reaching Cloudinary', async () => {
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    expect((await upload(emp.token, emp.employee._id)).status).toBe(403);
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const bad = await request(app).post(`/api/employees/${emp.employee._id}/profile-picture`).set('Authorization', `Bearer ${admin.token}`).attach('file', Buffer.from('MZ'), { filename: 'x.exe', contentType: 'application/x-msdownload' });
    expect(bad.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  test('local development without any Cloudinary variables still uses disk storage', async () => {
    Object.assign(env.cloudinary, { enabled: false, expected: false });
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const res = await upload(admin.token, emp.employee._id);
    expect(res.status).toBe(200);
    expect(res.body.data.profileImage).toMatch(/\/uploads\/profile-pictures\/[0-9a-f-]+\.png$/);
    expect(calls).toHaveLength(0);
  });

  test.each([
    ['production with nothing set', 'No Cloudinary variables are set'],
    ['a partial / broken setup', 'missing: CLOUDINARY_API_SECRET'],
  ])('%s: the upload is refused (503) — never silently stored on disk', async (_, problem) => {
    Object.assign(env.cloudinary, { enabled: false, expected: true, problem });
    const errors = [];
    const realError = console.error;
    console.error = (...a) => errors.push(a.join(' '));
    try {
      const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
      const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
      const res = await upload(admin.token, emp.employee._id);
      expect(res.status).toBe(503);
      expect(res.body.message).toMatch(/not configured/);
      expect((await Employee.findById(emp.employee._id)).profileImage || '').not.toMatch(/uploads\/profile-pictures/);
      expect(fs.readdirSync(PROFILE_PICTURES_DIR).filter((f) => !localBefore.has(f))).toEqual([]); // nothing written to disk
      expect(calls).toHaveLength(0);
      expect(errors.join('\n')).toMatch(problem);
    } finally {
      console.error = realError;
    }
  });
});

describe('profile pictures: replacement safety', () => {
  const CLOUD = (name) => `https://res.cloudinary.com/testcloud/image/upload/v1/zorx_hrms/profile-pictures/${name}.webp`;

  test("replacing one employee's picture deletes only their old image; others untouched", async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    await Employee.findByIdAndUpdate(other.employee._id, { profileImage: CLOUD('ravi') });
    expect((await upload(admin.token, emp.employee._id)).status).toBe(200);
    const first = (await Employee.findById(emp.employee._id)).profileImage;
    expect((await upload(admin.token, emp.employee._id)).status).toBe(200);
    const destroyed = calls.filter((c) => c.url.endsWith('/image/destroy')).map((c) => c.form.public_id);
    expect(destroyed).toEqual([ownedPublicIdFromUrl(first)]);
    expect((await Employee.findById(other.employee._id)).profileImage).toBe(CLOUD('ravi'));
  });

  test("a picture URL shared with another employee is never deleted on replacement", async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    // e.g. a record from before profileImage was locked to the upload endpoint
    await Employee.updateMany({ _id: { $in: [emp.employee._id, other.employee._id] } }, { profileImage: CLOUD('ravi') });
    expect((await upload(admin.token, emp.employee._id)).status).toBe(200);
    expect(calls.filter((c) => c.url.endsWith('/image/destroy'))).toHaveLength(0);
    expect((await Employee.findById(other.employee._id)).profileImage).toBe(CLOUD('ravi'));
  });

  test('employees and HR can no longer set a free-form picture URL through profile updates', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await Employee.findByIdAndUpdate(emp.employee._id, { profileImage: '/profile/asha.jpeg' });
    const own = await request(app).patch('/api/employees/me/profile').set('Authorization', `Bearer ${emp.token}`).send({ phone: '9876543210', profileImage: CLOUD('ravi') });
    expect(own.status).toBe(200);
    const hr = await request(app).patch(`/api/employees/${emp.employee._id}`).set('Authorization', `Bearer ${admin.token}`).send({ designation: 'QA', profileImage: 'https://evil.example/t.gif' });
    expect([200, 400]).toContain(hr.status);
    const saved = await Employee.findById(emp.employee._id);
    expect(saved.profileImage).toBe('/profile/asha.jpeg');
    expect(saved.phone).toBe('9876543210');
  });

  test('an employee can never change another employee\'s picture', async () => {
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    expect((await upload(emp.token, other.employee._id)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test('Cloudinary down: clear 502, the old picture stays, nothing written to disk', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await Employee.findByIdAndUpdate(emp.employee._id, { profileImage: '/profile/asha.jpeg' });
    failUpload = true;
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await upload(admin.token, emp.employee._id);
      expect(res.status).toBe(502);
      expect(res.body.message).toMatch(/could not store the image/i);
    } finally {
      quiet.mockRestore();
    }
    expect((await Employee.findById(emp.employee._id)).profileImage).toBe('/profile/asha.jpeg');
    expect(fs.readdirSync(PROFILE_PICTURES_DIR).filter((f) => !localBefore.has(f))).toEqual([]);
  });

  test("two uploads at once: one wins, the loser's new image is deleted (no orphan)", async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const results = await Promise.all([upload(admin.token, emp.employee._id), upload(admin.token, emp.employee._id), upload(admin.token, emp.employee._id)]);
    expect(results.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    const uploadedIds = calls.filter((c) => c.url.endsWith('/image/upload')).map((c) => `${c.form.folder}/${c.form.public_id}`);
    const destroyedIds = calls.filter((c) => c.url.endsWith('/image/destroy')).map((c) => c.form.public_id);
    const current = ownedPublicIdFromUrl((await Employee.findById(emp.employee._id)).profileImage);
    expect(uploadedIds.filter((id) => id !== current && !destroyedIds.includes(id))).toEqual([]);
    expect(destroyedIds).not.toContain(current);
  });

  test('if saving the record fails after the Cloudinary upload, the new image is deleted again', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const spy = jest.spyOn(Employee, 'findOneAndUpdate').mockRejectedValueOnce(new Error('write failed'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await upload(admin.token, emp.employee._id)).status).toBe(500);
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
    const uploaded = calls.find((c) => c.url.endsWith('/image/upload'));
    const destroyed = calls.find((c) => c.url.endsWith('/image/destroy'));
    expect(destroyed.form.public_id).toBe(`${uploaded.form.folder}/${uploaded.form.public_id}`);
  });

  test('a file that is not really an image is refused before reaching Cloudinary', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const res = await request(app).post(`/api/employees/${emp.employee._id}/profile-picture`).set('Authorization', `Bearer ${admin.token}`).attach('file', Buffer.from('<svg onload=alert(1)>'), { filename: 'x.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe('configuration detection (parseCloudinary)', () => {
  const VARS = ['CLOUDINARY_URL', 'CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'CLOUDINARY_FOLDER'];
  let saved;
  beforeEach(() => {
    saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
    for (const v of VARS) process.env[v] = '';
  });
  afterEach(() => {
    for (const v of VARS) process.env[v] = saved[v] ?? '';
  });

  test('CLOUDINARY_URL alone configures everything', () => {
    process.env.CLOUDINARY_URL = 'cloudinary://111:sec-ret@demo-cloud';
    expect(parseCloudinary('production')).toMatchObject({ enabled: true, cloudName: 'demo-cloud', apiKey: '111', apiSecret: 'sec-ret', folder: 'zorx_hrms', problem: null });
  });

  test('the three separate variables work, and override the URL', () => {
    Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'mine', CLOUDINARY_API_KEY: '222', CLOUDINARY_API_SECRET: 's2', CLOUDINARY_FOLDER: '/hr/' });
    expect(parseCloudinary('production')).toMatchObject({ enabled: true, cloudName: 'mine', apiKey: '222', folder: 'hr' });
  });

  test('surrounding spaces and quotes from a dashboard paste are tolerated', () => {
    process.env.CLOUDINARY_URL = '  "cloudinary://111:sec-ret@demo-cloud"  ';
    expect(parseCloudinary('production')).toMatchObject({ enabled: true, cloudName: 'demo-cloud' });
  });

  test('a partial setup names exactly what is missing — never any value', () => {
    Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: 'mine', CLOUDINARY_API_KEY: 'secret-key-value' });
    const c = parseCloudinary('development');
    expect(c).toMatchObject({ enabled: false, expected: true });
    expect(c.problem).toBe('Cloudinary is only partly configured; missing: CLOUDINARY_API_SECRET (or set CLOUDINARY_URL).');
    expect(c.problem).not.toMatch(/secret-key-value|mine/);
  });

  test('a malformed CLOUDINARY_URL is reported, without echoing it', () => {
    process.env.CLOUDINARY_URL = 'https://111:sec-ret@demo-cloud';
    const c = parseCloudinary('production');
    expect(c.enabled).toBe(false);
    expect(c.problem).toMatch(/not in the form cloudinary:\/\/<api_key>:<api_secret>@<cloud_name>/);
    expect(c.problem).not.toMatch(/sec-ret/);
  });

  test('expected in production even with nothing set; optional only in local development', () => {
    expect(parseCloudinary('production')).toMatchObject({ enabled: false, expected: true });
    expect(parseCloudinary('development')).toMatchObject({ enabled: false, expected: false });
  });
});
