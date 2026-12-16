import request from 'supertest';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { jest } from '@jest/globals';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { ROLES } from '../src/utils/constants.js';
import { invalidatePrincipalCache } from '../src/services/principalCache.js';
import { resetStorageUsage, storageUsage, recordStoredBytes } from '../src/services/storageGuard.js';
import { inspectPdf, optimizePersonalDocument, PERSONAL_DOCUMENT_MAX_BYTES } from '../src/services/documentOptimizer.js';

// Personal documents HR keeps for an employee (synthetic files only; isolated database).
const app = createApp();
const PASSWORD = 'Test@12345';
const CLIENT = { 'X-ZORX-Client': 'session', 'X-ZORX-CSRF': '1' };
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const pdf = (body = 'synthetic', pad = 0) => Buffer.concat([Buffer.from(`%PDF-1.4\n% ${body}\n`), Buffer.alloc(pad, 0x20), Buffer.from('\n%%EOF\n')]);
const SIGNED = (pad) => Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj << /Type /Sig /ByteRange [0 10 20 30] /Contents <00> >>\n'), Buffer.alloc(pad, 0x20), Buffer.from('\n%%EOF\n')]);

let SCAN; // synthetic 3000 × 4000 "phone scan" JPEG with fine detail
async function makeScan() {
  const w = 3000;
  const h = 4000;
  const raw = Buffer.alloc(w * h * 3, 245);
  let seed = 11;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const i = (y * w + x) * 3;
      const ink = (x % 40 < 3 || y % 55 < 4) ? 40 : 240; // "text lines"
      const n = (seed >> 16) % 18;
      raw[i] = ink + n;
      raw[i + 1] = ink + n;
      raw[i + 2] = ink + (n >> 1);
    }
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality: 95 })
    .withMetadata({ exif: { IFD0: { Make: 'SyntheticPhone' } } })
    .toBuffer();
}

async function account(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-01') });
  user.employeeId = employee._id;
  await user.save();
  const res = await request(app).post('/api/auth/login').set(CLIENT).send({ email, password: PASSWORD });
  return { user, employee, token: res.body.data.accessToken };
}

const add = (token, employeeId, { file = pdf(), filename = 'doc.pdf', type = 'application/pdf', fields = { category: 'PAN_CARD' } } = {}) => {
  const r = request(app).post(`/api/documents/employee/${employeeId}`).set(bearer(token));
  for (const [k, v] of Object.entries(fields)) r.field(k, v);
  return r.attach('file', file, { filename, contentType: type });
};
const replace = (token, id, file = pdf('replacement'), type = 'application/pdf') =>
  request(app).put(`/api/documents/${id}/file`).set(bearer(token)).attach('file', file, { filename: 'new.pdf', contentType: type });
const download = (token, id) =>
  request(app)
    .get(`/api/documents/${id}/download`)
    .set(token ? bearer(token) : {})
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const gridFiles = () => mongoose.connection.db.collection('documents.files').countDocuments({});

beforeAll(async () => {
  await startTestDb();
  await ProfileDocument.init();
  SCAN = await makeScan();
}, 120_000);
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  await mongoose.connection.db.collection('documents.chunks').deleteMany({});
  invalidatePrincipalCache();
  resetStorageUsage();
});
afterEach(() => {
  delete process.env.STORAGE_UPLOAD_LIMIT_MB;
  resetStorageUsage();
  jest.restoreAllMocks();
});

describe('optimisation', () => {
  test('a phone scan becomes a JPEG ≤ 500 KB-ish and ≤ 2 MB, ≤ 2200 px, no metadata, nothing cropped', async () => {
    expect(SCAN.length).toBeGreaterThan(2_000_000);
    const out = await optimizePersonalDocument({ buffer: SCAN, mimetype: 'image/jpeg', originalname: 'aadhaar.jpeg' });
    const meta = await sharp(out.buffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(2200);
    expect(meta.width / meta.height).toBeCloseTo(3000 / 4000, 2); // whole page kept
    expect(meta.exif).toBeUndefined();
    expect(out.sizeBytes).toBeLessThanOrEqual(PERSONAL_DOCUMENT_MAX_BYTES);
    expect(out.fileName).toBe('aadhaar.jpg');
    console.log(`scan ${SCAN.length} B -> ${out.sizeBytes} B, ${meta.width}x${meta.height}`);
  }, 120_000);

  test('PDFs are stored byte-for-byte; signed or protected PDFs are recognised', async () => {
    const p = pdf('digital', 300_000);
    const out = await optimizePersonalDocument({ buffer: p, mimetype: 'application/pdf', originalname: 'pan.pdf' });
    expect(Buffer.compare(out.buffer, p)).toBe(0);
    expect(out.optimized).toBe(false);
    expect(inspectPdf(SIGNED(10)).signed).toBe(true);
    expect(inspectPdf(Buffer.from('%PDF-1.4\n<< /Encrypt 5 0 R >>\n%%EOF')).encrypted).toBe(true);
  });

  test('PDFs over 2 MB are refused with a clear reason (signed ones explain why they are not changed)', async () => {
    await expect(optimizePersonalDocument({ buffer: pdf('big', 2_100_000), mimetype: 'application/pdf' })).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/limit is 2 MB/) });
    await expect(optimizePersonalDocument({ buffer: SIGNED(2_100_000), mimetype: 'application/pdf' })).rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/signature/) });
  });

  test('damaged PDFs and fake images are refused', async () => {
    await expect(optimizePersonalDocument({ buffer: Buffer.from('%PDF-1.4 truncated'), mimetype: 'application/pdf' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(optimizePersonalDocument({ buffer: Buffer.from('not an image'), mimetype: 'image/png' })).rejects.toMatchObject({ statusCode: 400 });
  });
});

describe('HR manages personal documents', () => {
  test('HR and Super Admin can add documents; metadata and sizes are kept; download is byte-for-byte', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const sa = await account('boss@zorx.test', ROLES.SUPER_ADMIN);
    const emp = await account('asha@zorx.test');
    const file = pdf('pan card', 100_000);
    const res = await add(hr.token, emp.employee._id, { file, fields: { category: 'PAN_CARD', issueDate: '2020-01-02', expiryDate: '2030-01-01', remarks: 'masked copy' } });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ category: 'PAN_CARD', title: 'PAN Card', categoryLabel: 'PAN Card', status: 'APPROVED', remarks: 'masked copy', sizeBytes: file.length, uploadedByName: 'hr T' });
    expect(res.body.data.storedFileName).toBeUndefined();
    expect(res.body.data.storage).toBeUndefined();
    const other = await add(sa.token, emp.employee._id, { file: pdf('contract'), fields: { category: 'OTHER_DOCUMENT', title: 'NDA 2026' } });
    expect(other.status).toBe(201);
    expect(other.body.data.title).toBe('NDA 2026');

    const list = await request(app).get(`/api/documents/employee/${emp.employee._id}`).set(bearer(hr.token));
    expect(list.body.data).toHaveLength(2);
    expect(list.body.meta.count).toBe(2);
    const dl = await download(hr.token, res.body.data._id);
    expect(dl.status).toBe(200);
    expect(dl.headers['cache-control']).toMatch(/no-store/);
    expect(Buffer.compare(dl.body, file)).toBe(0);
  });

  test('a large scan is optimised before storage; only the optimised copy exists', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const res = await add(hr.token, emp.employee._id, { file: SCAN, filename: 'aadhaar.jpeg', type: 'image/jpeg', fields: { category: 'AADHAAR_CARD' } });
    expect(res.status).toBe(201);
    expect(res.body.data.originalSizeBytes).toBe(SCAN.length);
    expect(res.body.data.sizeBytes).toBeLessThanOrEqual(PERSONAL_DOCUMENT_MAX_BYTES);
    expect(res.body.data.mimeType).toBe('image/jpeg');
    expect(await gridFiles()).toBe(1);
    const dl = await download(hr.token, res.body.data._id);
    expect(dl.body.length).toBe(res.body.data.sizeBytes);
  }, 120_000);

  test('missing category, missing title for Other, bad dates and fake files are refused; nothing stored', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    expect((await add(hr.token, emp.employee._id, { fields: {} })).status).toBe(400);
    expect((await add(hr.token, emp.employee._id, { fields: { category: 'OTHER_DOCUMENT' } })).status).toBe(400);
    expect((await add(hr.token, emp.employee._id, { fields: { category: 'PASSPORT', issueDate: '2030-01-01', expiryDate: '2020-01-01' } })).status).toBe(400);
    expect((await add(hr.token, emp.employee._id, { file: Buffer.from('MZ fake'), filename: 'x.pdf' })).status).toBe(400);
    expect((await add(hr.token, emp.employee._id, { file: Buffer.from('<html>'), filename: 'x.html', type: 'text/html' })).status).toBe(400);
    expect(await ProfileDocument.countDocuments()).toBe(0);
    expect(await gridFiles()).toBe(0);
  });

  test('administrative accounts cannot be given personal documents', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const sa = await account('boss@zorx.test', ROLES.SUPER_ADMIN);
    expect((await add(hr.token, sa.employee._id)).status).toBe(400);
  });
});

describe('privacy', () => {
  test('employees cannot list, add, replace, delete or read colleagues’ documents; anonymous gets 401', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const other = await account('ravi@zorx.test');
    const doc = (await add(hr.token, emp.employee._id)).body.data;
    expect((await request(app).get(`/api/documents/employee/${emp.employee._id}`).set(bearer(other.token))).status).toBe(403);
    expect((await add(other.token, emp.employee._id)).status).toBe(403);
    expect((await add(emp.token, emp.employee._id)).status).toBe(403);
    expect((await replace(other.token, doc._id)).status).toBe(403);
    expect((await request(app).delete(`/api/documents/${doc._id}`).set(bearer(emp.token))).status).toBe(403);
    expect((await download(other.token, doc._id)).status).toBe(403);
    expect((await download(null, doc._id)).status).toBe(401);
    expect((await request(app).get('/api/documents/storage').set(bearer(emp.token))).status).toBe(403);
    // The employee can see their own document (existing company policy: own documents only).
    expect((await download(emp.token, doc._id)).status).toBe(200);
    expect(await ProfileDocument.countDocuments()).toBe(1);
  });
});

describe('replace and delete', () => {
  test('replace stores the new file, then removes the old one', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const doc = (await add(hr.token, emp.employee._id)).body.data;
    const next = pdf('second version', 5000);
    const res = await replace(hr.token, doc._id, next);
    expect(res.status).toBe(200);
    expect(res.body.data._id).toBe(doc._id);
    expect(await gridFiles()).toBe(1);
    expect(Buffer.compare((await download(hr.token, doc._id)).body, next)).toBe(0);
  });

  test('a failed replacement keeps the current file', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const first = pdf('original');
    const doc = (await add(hr.token, emp.employee._id, { file: first })).body.data;
    expect((await replace(hr.token, doc._id, pdf('too big', 2_100_000))).status).toBe(422);
    expect((await replace(hr.token, doc._id, Buffer.from('MZ'), 'application/pdf')).status).toBe(400);
    jest.spyOn(ProfileDocument, 'findOneAndUpdate').mockImplementationOnce(() => ({ populate: () => Promise.reject(new Error('write failed')) }));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await replace(hr.token, doc._id)).status).toBe(500);
    expect(await gridFiles()).toBe(1); // the new file was removed again
    expect(Buffer.compare((await download(hr.token, doc._id)).body, first)).toBe(0);
  });

  test('delete removes only the selected document and its file, and is audited', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const other = await account('ravi@zorx.test');
    const a = (await add(hr.token, emp.employee._id)).body.data;
    const b = (await add(hr.token, emp.employee._id, { fields: { category: 'PASSPORT' } })).body.data;
    const c = (await add(hr.token, other.employee._id)).body.data;
    const res = await request(app).delete(`/api/documents/${a._id}`).set(bearer(hr.token));
    expect(res.status).toBe(200);
    expect(await ProfileDocument.exists({ _id: a._id })).toBeNull();
    expect(await ProfileDocument.exists({ _id: b._id })).toBeTruthy();
    expect(await ProfileDocument.exists({ _id: c._id })).toBeTruthy();
    expect(await gridFiles()).toBe(2);
    expect((await download(hr.token, a._id)).status).toBe(404);
    expect(await AuditLog.exists({ action: 'PERSONAL_DOCUMENT_DELETED', targetId: a._id })).toBeTruthy();
    expect((await request(app).delete(`/api/documents/${a._id}`).set(bearer(hr.token))).status).toBe(404);
  });

  test('payslips can never be replaced or deleted through these routes', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const slip = await request(app).post('/api/documents/payslips').set(bearer(hr.token)).field('employeeId', String(emp.employee._id)).field('period', '2026-10').attach('file', pdf('payslip'), { filename: 'p.pdf', contentType: 'application/pdf' });
    expect(slip.status).toBe(201);
    const id = slip.body.data._id;
    expect((await request(app).delete(`/api/documents/${id}`).set(bearer(hr.token))).status).toBe(404);
    expect((await replace(hr.token, id)).status).toBe(404);
  });
});

describe('storage', () => {
  test('the 400 MB guard refuses a document that would not fit; nothing stored', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const used = (await storageUsage()).bytes;
    const limitMb = Math.ceil(used / (1024 * 1024)) + 1;
    process.env.STORAGE_UPLOAD_LIMIT_MB = String(limitMb);
    recordStoredBytes(limitMb * 1024 * 1024 - used - 1000);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await add(hr.token, emp.employee._id, { file: pdf('x', 50_000) })).status).toBe(507);
    expect(await ProfileDocument.countDocuments()).toBe(0);
    expect(await gridFiles()).toBe(0);
  });

  test('storage summary reports per-employee and overall sizes (no file names or contents)', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    await add(hr.token, emp.employee._id, { file: pdf('a', 1000) });
    await add(hr.token, emp.employee._id, { file: pdf('b', 2000), fields: { category: 'PASSPORT' } });
    const res = await request(app).get('/api/documents/storage').set(bearer(hr.token));
    expect(res.status).toBe(200);
    expect(res.body.data.perEmployee).toEqual([expect.objectContaining({ name: 'asha T', count: 2 })]);
    expect(res.body.data.documents.count).toBe(2);
    expect(res.body.data.limits.maxDocumentBytes).toBe(2_000_000);
    expect(JSON.stringify(res.body)).not.toMatch(/\.pdf/);
  });

  test('documents survive a restart (served from GridFS by a fresh app)', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('asha@zorx.test');
    const file = pdf('persist', 2000);
    const doc = (await add(hr.token, emp.employee._id, { file })).body.data;
    const r = await request(createApp()).get(`/api/documents/${doc._id}/download`).set(bearer(hr.token)).buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(Buffer.compare(r.body, file)).toBe(0);
  });
});
