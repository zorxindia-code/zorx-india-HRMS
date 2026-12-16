import { jest } from '@jest/globals';
import request from 'supertest';
import sharp from 'sharp';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ProfilePhoto, PROFILE_PHOTO_MAX_BYTES } from '../src/models/ProfilePhoto.js';
import { optimizeProfilePhoto, saveProfilePhoto } from '../src/services/profilePhotoService.js';
import { resetStorageUsage, storageUsage, recordStoredBytes } from '../src/services/storageGuard.js';
import { ROLES } from '../src/utils/constants.js';

const app = createApp();
const PASSWORD = 'Test@12345';
const realCloudinary = { ...env.cloudinary };

// A synthetic "phone photo": 4032 × 3024 JPEG with smooth gradients plus fine noise
// (real-photo-like detail that does not compress away), and an EXIF orientation tag.
let PHONE_JPEG;
async function makePhonePhoto() {
  const w = 4032;
  const h = 3024;
  const raw = Buffer.alloc(w * h * 3);
  let seed = 7;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const n = (seed >> 16) % 24;
      const i = (y * w + x) * 3;
      raw[i] = (x * 255) / w + n;
      raw[i + 1] = (y * 255) / h + n;
      raw[i + 2] = 128 + n;
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 92 })
    .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'SyntheticPhone' } } })
    .toBuffer();
}

async function setup(role, email) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: role, lastName: 'Test', joiningDate: new Date('2025-01-01') });
  user.employeeId = employee._id;
  await user.save();
  const token = (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { user, employee, token };
}
const upload = (token, id, buf = PHONE_JPEG, type = 'image/jpeg') =>
  request(app).post(`/api/employees/${id}/profile-picture`).set('Authorization', `Bearer ${token}`).attach('file', buf, { filename: 'photo.jpg', contentType: type });
const getPhoto = (token, id) => {
  const r = request(app).get(`/api/employees/${id}/photo`).buffer(true).parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

beforeAll(async () => {
  await startTestDb();
  PHONE_JPEG = await makePhonePhoto();
}, 60_000);
afterAll(async () => {
  await stopTestDb();
});
beforeEach(async () => {
  await clearTestDb();
  resetStorageUsage();
  // No Cloudinary at all — as on production today.
  Object.assign(env.cloudinary, { enabled: false, expected: true, problem: 'No Cloudinary variables are set' });
});
afterEach(() => {
  Object.assign(env.cloudinary, realCloudinary);
});

describe('optimisation', () => {
  test('a large phone photo becomes a WebP of at most 512 × 512 and 50 KB, oriented, without metadata', async () => {
    expect(PHONE_JPEG.length).toBeGreaterThan(2 * 1024 * 1024);
    const out = await optimizeProfilePhoto(PHONE_JPEG);
    const meta = await sharp(out.data).metadata();
    expect(meta.format).toBe('webp');
    expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(512);
    // EXIF orientation 6 (rotated 90°): the stored image is portrait, the right way up.
    expect(meta.height).toBeGreaterThan(meta.width);
    expect(meta.width / meta.height).toBeCloseTo(3024 / 4032, 1);
    expect(out.data.length).toBeLessThanOrEqual(PROFILE_PHOTO_MAX_BYTES);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    console.log(`phone photo ${PHONE_JPEG.length} B -> ${out.data.length} B, ${out.width}x${out.height}, q${out.quality}`);
  }, 60_000);

  test('very detailed images step quality and size down, and are never stored above 50 KB', async () => {
    const noise = Buffer.alloc(1600 * 1600 * 3);
    for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 2654435761) >>> 24;
    const img = await sharp(noise, { raw: { width: 1600, height: 1600, channels: 3 } }).png().toBuffer();
    try {
      const out = await optimizeProfilePhoto(img);
      expect(out.data.length).toBeLessThanOrEqual(PROFILE_PHOTO_MAX_BYTES);
      console.log(`noise ${img.length} B -> ${out.data.length} B, ${out.width}x${out.height}, q${out.quality}`);
    } catch (err) {
      expect(err.statusCode).toBe(422);
      console.log(`noise refused: ${err.message}`);
    }
  }, 60_000);

  test('a small image is never enlarged', async () => {
    const tiny = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#3366aa' } }).png().toBuffer();
    const out = await optimizeProfilePhoto(tiny);
    expect([out.width, out.height]).toEqual([120, 80]);
  });

  test('content that is not a real image is refused', async () => {
    await expect(optimizeProfilePhoto(Buffer.from('<svg onload=alert(1)>'))).rejects.toMatchObject({ statusCode: 400 });
    const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).gif().toBuffer();
    await expect(optimizeProfilePhoto(gif)).rejects.toMatchObject({ statusCode: 400 });
  });

  test('the store itself refuses anything over 50 KB or 512 px, whatever the caller', async () => {
    const id = new Employee()._id;
    await expect(saveProfilePhoto(id, { data: Buffer.alloc(PROFILE_PHOTO_MAX_BYTES + 1), width: 100, height: 100 })).rejects.toMatchObject({ statusCode: 422 });
    await expect(saveProfilePhoto(id, { data: Buffer.alloc(1000), width: 600, height: 100 })).rejects.toMatchObject({ statusCode: 422 });
    expect(await ProfilePhoto.countDocuments()).toBe(0);
  });
});

describe('upload and delivery without Cloudinary', () => {
  test('HR uploads a phone photo: stored in MongoDB, profile points at a versioned private path', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const res = await upload(admin.token, emp.employee._id);
    expect(res.status).toBe(200);
    expect(res.body.data.profileImage).toBe(`/api/employees/${emp.employee._id}/photo?v=1`);
    const doc = await ProfilePhoto.findOne({ employeeId: emp.employee._id }).lean();
    expect(doc.mimeType).toBe('image/webp');
    expect(doc.sizeBytes).toBeLessThanOrEqual(PROFILE_PHOTO_MAX_BYTES);
    expect(Math.max(doc.width, doc.height)).toBeLessThanOrEqual(512);
    // Employee lists never carry the image itself.
    const list = await request(app).get('/api/employees').set('Authorization', `Bearer ${admin.token}`);
    expect(JSON.stringify(list.body).length).toBeLessThan(20_000);
    expect(JSON.stringify(list.body)).not.toMatch(/UklGR/); // base64 "RIFF" (WebP header)
  }, 60_000);

  test('the photo is served as private WebP to HR and to the employee themself', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await upload(admin.token, emp.employee._id);
    const stored = (await ProfilePhoto.findOne({ employeeId: emp.employee._id }).lean()).data.buffer;
    for (const token of [admin.token, emp.token]) {
      const r = await getPhoto(token, emp.employee._id);
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toBe('image/webp');
      expect(r.headers['cache-control']).toMatch(/no-store/);
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(r.body, Buffer.from(stored))).toBe(0);
    }
  }, 60_000);

  test('anonymous users and other employees cannot load or replace a photo', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    await upload(admin.token, emp.employee._id);
    expect((await getPhoto(null, emp.employee._id)).status).toBe(401);
    expect((await getPhoto(other.token, emp.employee._id)).status).toBe(404);
    expect((await getPhoto(admin.token, 'not-an-id')).status).toBe(404);
    // (A small image: the refusal comes before the body is read.)
    const small = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#123456' } }).png().toBuffer();
    expect((await upload(other.token, emp.employee._id, small, 'image/png')).status).toBe(403);
    expect((await upload(emp.token, emp.employee._id, small, 'image/png')).status).toBe(403); // uploads are HR/Admin only, as before
    expect((await ProfilePhoto.findOne({ employeeId: emp.employee._id })).version).toBe(1);
  }, 60_000);

  test('replacing keeps exactly one document per employee and bumps the version', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const other = await setup(ROLES.EMPLOYEE, 'ravi@zorx.test');
    await upload(admin.token, other.employee._id);
    const otherBefore = (await ProfilePhoto.findOne({ employeeId: other.employee._id }).lean()).data.buffer;
    const small = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#aa3366' } }).png().toBuffer();
    for (let i = 0; i < 3; i += 1) expect((await upload(admin.token, emp.employee._id, i === 1 ? small : PHONE_JPEG, i === 1 ? 'image/png' : 'image/jpeg')).status).toBe(200);
    expect(await ProfilePhoto.countDocuments({ employeeId: emp.employee._id })).toBe(1);
    expect(await ProfilePhoto.countDocuments()).toBe(2);
    expect((await Employee.findById(emp.employee._id)).profileImage).toBe(`/api/employees/${emp.employee._id}/photo?v=3`);
    expect(Buffer.compare(Buffer.from((await ProfilePhoto.findOne({ employeeId: other.employee._id }).lean()).data.buffer), Buffer.from(otherBefore))).toBe(0);
  }, 90_000);

  test('concurrent uploads leave one consistent photo and profile', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    const results = await Promise.all([1, 2, 3].map(() => upload(admin.token, emp.employee._id)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await ProfilePhoto.countDocuments()).toBe(1);
    const doc = await ProfilePhoto.findOne({ employeeId: emp.employee._id });
    expect(doc.version).toBe(3);
    const profile = (await Employee.findById(emp.employee._id)).profileImage;
    expect(profile).toMatch(/\/photo\?v=[123]$/);
  }, 90_000);

  test('a failed replacement keeps the previous photo', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await upload(admin.token, emp.employee._id);
    const before = (await ProfilePhoto.findOne({ employeeId: emp.employee._id }).lean()).data.buffer;
    const bad = await upload(admin.token, emp.employee._id, Buffer.from('MZ not an image'), 'image/jpeg');
    expect(bad.status).toBe(400);
    const spy = jest.spyOn(ProfilePhoto, 'findOneAndUpdate').mockRejectedValueOnce(new Error('write failed'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await upload(admin.token, emp.employee._id)).status).toBe(500);
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
    const after = await ProfilePhoto.findOne({ employeeId: emp.employee._id }).lean();
    expect(after.version).toBe(1);
    expect(Buffer.compare(Buffer.from(after.data.buffer), Buffer.from(before))).toBe(0);
    expect((await Employee.findById(emp.employee._id)).profileImage).toBe(`/api/employees/${emp.employee._id}/photo?v=1`);
  }, 60_000);

  test('the 400 MB storage safeguard also applies to photos', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    // Fill the measured usage right up to the limit: even a 50 KB photo no longer fits.
    const used = (await storageUsage()).bytes;
    const limitMb = Math.ceil(used / (1024 * 1024)) + 1;
    process.env.STORAGE_UPLOAD_LIMIT_MB = String(limitMb);
    recordStoredBytes(limitMb * 1024 * 1024 - used);
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await upload(admin.token, emp.employee._id);
      expect(res.status).toBe(507);
    } finally {
      quiet.mockRestore();
      delete process.env.STORAGE_UPLOAD_LIMIT_MB;
      resetStorageUsage();
    }
    expect(await ProfilePhoto.countDocuments()).toBe(0);
  }, 60_000);

  test('the photo survives a restart (served from the database, not memory or disk)', async () => {
    const admin = await setup(ROLES.ADMIN, 'hr@zorx.test');
    const emp = await setup(ROLES.EMPLOYEE, 'asha@zorx.test');
    await upload(admin.token, emp.employee._id);
    const freshApp = createApp(); // a new server process would start from the same database
    const r = await request(freshApp).get(`/api/employees/${emp.employee._id}/photo`).set('Authorization', `Bearer ${admin.token}`);
    expect(r.status).toBe(200);
    expect(Number(r.headers['content-length'])).toBeLessThanOrEqual(PROFILE_PHOTO_MAX_BYTES);
  }, 60_000);
});
