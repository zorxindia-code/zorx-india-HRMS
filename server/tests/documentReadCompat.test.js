import fs from 'node:fs';
import crypto from 'node:crypto';
import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { ROLES } from '../src/utils/constants.js';
import { UPLOADS_DIR, documentBucket } from '../src/services/fileStorageService.js';

// Read compatibility (the rollback floor of the GridFS change): this build serves files kept
// in GridFS AND files kept on disk by older builds, with the same ownership checks.

const app = createApp();
const PASSWORD = 'Test@12345';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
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

async function account(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${email}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-01') });
  user.employeeId = employee._id;
  await user.save();
  const res = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
  return { user, employee, token: res.body.data.token || res.body.data.accessToken };
}

async function gridFsRecord(employee, uploader, bytes, documentType = 'ID_PROOF') {
  const upload = documentBucket().openUploadStream('x.pdf');
  await new Promise((resolve, reject) => {
    upload.once('finish', resolve);
    upload.once('error', reject);
    upload.end(bytes);
  });
  return ProfileDocument.create({ employeeId: employee._id, uploadedBy: uploader._id, documentType, originalFileName: 'id.pdf', storage: 'gridfs', storedFileName: String(upload.id), mimeType: 'application/pdf', sizeBytes: bytes.length, status: 'APPROVED', payslipPeriod: documentType === 'PAYSLIP' ? '2026-10' : null });
}

let asha;
let ravi;
let hr;
beforeAll(async () => {
  await startTestDb();
});
afterAll(async () => {
  await stopTestDb();
});
beforeEach(async () => {
  await clearTestDb();
  asha = await account('asha@zorx.test');
  ravi = await account('ravi@zorx.test');
  hr = await account('hr@zorx.test', ROLES.ADMIN);
});

describe('documents kept in GridFS or on disk are both served', () => {
  test('GridFS record: owner and HR get the exact bytes; another employee 403; anonymous 401', async () => {
    const bytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(600 * 1024)]); // spans several GridFS chunks
    const doc = await gridFsRecord(asha.employee, asha.user, bytes);
    const own = await download(asha.token, doc._id);
    expect(own.status).toBe(200);
    expect(Buffer.compare(own.body, bytes)).toBe(0);
    expect(own.headers['cache-control']).toMatch(/no-store/);
    expect((await download(hr.token, doc._id)).status).toBe(200);
    expect((await download(ravi.token, doc._id)).status).toBe(403);
    expect((await download(null, doc._id)).status).toBe(401);
  });

  test('legacy disk record (no `storage` field) still downloads', async () => {
    const name = `${crypto.randomUUID()}.pdf`;
    const bytes = Buffer.from('%PDF-1.4\n% legacy on disk\n%%EOF');
    fs.writeFileSync(`${UPLOADS_DIR}/${name}`, bytes);
    try {
      const doc = await ProfileDocument.create({ employeeId: asha.employee._id, uploadedBy: asha.user._id, documentType: 'ID_PROOF', originalFileName: 'old.pdf', storedFileName: name, mimeType: 'application/pdf', sizeBytes: bytes.length });
      const res = await download(asha.token, doc._id);
      expect(res.status).toBe(200);
      expect(Buffer.compare(res.body, bytes)).toBe(0);
    } finally {
      fs.rmSync(`${UPLOADS_DIR}/${name}`, { force: true });
    }
  });

  test('a file that is gone answers 404, not a crash', async () => {
    const doc = await ProfileDocument.create({ employeeId: asha.employee._id, uploadedBy: asha.user._id, documentType: 'ID_PROOF', originalFileName: 'gone.pdf', storage: 'gridfs', storedFileName: String(new mongoose.Types.ObjectId()), mimeType: 'application/pdf', sizeBytes: 10 });
    expect((await download(asha.token, doc._id)).status).toBe(404);
    const disk = await ProfileDocument.create({ employeeId: asha.employee._id, uploadedBy: asha.user._id, documentType: 'ID_PROOF', originalFileName: 'gone.pdf', storedFileName: '../../package.json', mimeType: 'application/pdf', sizeBytes: 10 });
    expect((await download(asha.token, disk._id)).status).toBe(404); // never resolves outside the uploads folder
  });

  test('where and under which name a file is stored is never sent to clients', async () => {
    await gridFsRecord(asha.employee, asha.user, Buffer.from('%PDF-1.4\n%%EOF'));
    const payslip = await gridFsRecord(asha.employee, hr.user, Buffer.from('%PDF-1.4\n%%EOF'), 'PAYSLIP');
    const mine = await request(app).get('/api/documents/me').set(bearer(asha.token));
    const slips = await request(app).get('/api/documents/payslips/me').set(bearer(asha.token));
    const all = await request(app).get('/api/documents/admin/all').set(bearer(hr.token));
    for (const body of [mine.body, slips.body, all.body]) {
      expect(JSON.stringify(body)).not.toMatch(/storedFileName|"storage"/);
    }
    expect(slips.body.data.map((d) => String(d._id))).toEqual([String(payslip._id)]);
  });
});
