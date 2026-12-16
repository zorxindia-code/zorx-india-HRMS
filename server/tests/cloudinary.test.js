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

// New profile photos are stored in MongoDB (see profilePhotoStorage.test.js); Cloudinary is
// never called for an upload. It is only used to tidy up an older photo of our own.
describe('profile pictures: older Cloudinary photos', () => {
  const CLOUD = (name) => `https://res.cloudinary.com/testcloud/image/upload/v1/zorx_hrms/profile-pictures/${name}.webp`;

  test('an upload never goes to Cloudinary, even when it is configured', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const res = await upload(admin.token, emp.employee._id);
    expect(res.status).toBe(200);
    expect(calls.filter((c) => c.url.endsWith('/image/upload'))).toHaveLength(0);
    expect(res.body.data.profileImage).toMatch(new RegExp(`^/api/employees/${emp.employee._id}/photo\\?v=1$`));
  });

  test("replacing an employee's own older Cloudinary photo deletes only that image", async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    await Employee.findByIdAndUpdate(emp.employee._id, { profileImage: CLOUD('asha') });
    await Employee.findByIdAndUpdate(other.employee._id, { profileImage: CLOUD('ravi') });
    expect((await upload(admin.token, emp.employee._id)).status).toBe(200);
    const destroyed = calls.filter((c) => c.url.endsWith('/image/destroy')).map((c) => c.form.public_id);
    expect(destroyed).toEqual([ownedPublicIdFromUrl(CLOUD('asha'))]);
    expect((await Employee.findById(other.employee._id)).profileImage).toBe(CLOUD('ravi'));
  });

  test('bundled photos and photos shared with another employee are never deleted', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    await Employee.updateMany({ _id: { $in: [emp.employee._id, other.employee._id] } }, { profileImage: CLOUD('ravi') });
    expect((await upload(admin.token, emp.employee._id)).status).toBe(200);
    const bundled = await setup(ROLES.EMPLOYEE, 'meera@zorx.test');
    await Employee.findByIdAndUpdate(bundled.employee._id, { profileImage: '/profiles/mishab.jpg' });
    expect((await upload(admin.token, bundled.employee._id)).status).toBe(200);
    expect(calls.filter((c) => c.url.endsWith('/image/destroy'))).toHaveLength(0);
    expect((await Employee.findById(other.employee._id)).profileImage).toBe(CLOUD('ravi'));
  });

  test('if removing the older Cloudinary photo fails, the new photo is still saved', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await Employee.findByIdAndUpdate(emp.employee._id, { profileImage: CLOUD('asha') });
    globalThis.fetch = async () => { throw new Error('network down'); };
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await upload(admin.token, emp.employee._id);
      expect(res.status).toBe(200);
    } finally {
      quiet.mockRestore();
    }
    expect((await Employee.findById(emp.employee._id)).profileImage).toMatch(/\/photo\?v=1$/);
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

  test('nothing is written to the server disk', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    Object.assign(env.cloudinary, { enabled: false, expected: true, problem: 'No Cloudinary variables are set' });
    expect((await upload(admin.token, emp.employee._id)).status).toBe(200);
    expect(fs.readdirSync(PROFILE_PICTURES_DIR).filter((f) => !localBefore.has(f))).toEqual([]);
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
