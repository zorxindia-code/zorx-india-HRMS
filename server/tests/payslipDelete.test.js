import fs from 'node:fs';
import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { PayrollEntry } from '../src/models/PayrollEntry.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { ROLES } from '../src/utils/constants.js';
import { UPLOADS_DIR } from '../src/services/fileStorageService.js';
import { resetStorageUsage } from '../src/services/storageGuard.js';

// Permanent payslip deletion (synthetic data only).
const app = createApp();
const PASSWORD = 'Test@12345';
const PDF = Buffer.from('%PDF-1.4\n% payslip\n%%EOF');
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
async function person(email, role, first) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${first}`, firstName: first, lastName: 'T', joiningDate: new Date('2025-01-01') });
  user.employeeId = employee._id;
  await user.save();
  return { user, employee, token: (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token };
}
const upload = (t, emp, period = '2026-11', replace = false) => {
  const r = request(app).post('/api/documents/payslips').set(bearer(t)).field('employeeId', String(emp.employee._id)).field('period', period);
  if (replace) r.field('replace', 'true');
  return r.attach('file', PDF, { filename: 'p.pdf', contentType: 'application/pdf' });
};
const del = (t, id) => request(app).delete(`/api/documents/payslips/${id}`).set(bearer(t));
const files = () => mongoose.connection.db.collection('documents.files').countDocuments({});

let owner;
let hr;
let asha;
let ravi;
beforeAll(async () => {
  await startTestDb();
  await ProfileDocument.init();
});
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  await mongoose.connection.db.collection('documents.chunks').deleteMany({});
  resetStorageUsage();
  owner = await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Owner');
  hr = await person('hr@zorx.test', ROLES.ADMIN, 'Hema');
  asha = await person('asha@zorx.test', ROLES.EMPLOYEE, 'Asha');
  ravi = await person('ravi@zorx.test', ROLES.EMPLOYEE, 'Ravi');
});

describe('payslip delete', () => {
  test('Super Admin deletes: record + GridFS file gone, old URL refused, audited; others untouched', async () => {
    const a = (await upload(hr.token, asha)).body.data;
    const r = (await upload(hr.token, ravi)).body.data;
    expect(await files()).toBe(2);
    const res = await del(owner.token, a._id);
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Payslip deleted successfully.');
    expect(await ProfileDocument.findById(a._id)).toBeNull();
    expect(await files()).toBe(1);
    expect((await request(app).get(`/api/documents/${a._id}/download`).set(bearer(asha.token))).status).toBe(404);
    expect((await request(app).get('/api/documents/payslips/me').set(bearer(asha.token))).body.data).toEqual([]);
    expect((await request(app).get(`/api/documents/${r._id}/download`).set(bearer(ravi.token))).status).toBe(200);
    const audit = await AuditLog.findOne({ action: 'PAYSLIP_DELETED' }).lean();
    expect(String(audit.actorId)).toBe(String(owner.user._id));
    expect(audit.description).toMatch(/November 2026 payslip for Asha T/);
  });

  test('HR can delete; employees cannot (direct API call), and nothing changes', async () => {
    const a = (await upload(hr.token, asha)).body.data;
    expect((await del(asha.token, a._id)).status).toBe(403);
    expect((await del(ravi.token, a._id)).status).toBe(403);
    expect((await request(app).delete(`/api/documents/payslips/${a._id}`)).status).toBe(401);
    expect(await ProfileDocument.countDocuments({})).toBe(1);
    expect((await del(hr.token, a._id)).status).toBe(200);
  });

  test('legacy record whose disk file is already missing is removed safely', async () => {
    const doc = await ProfileDocument.create({ employeeId: asha.employee._id, uploadedBy: hr.user._id, documentType: 'PAYSLIP', payslipPeriod: '2026-10', originalFileName: 'old.pdf', storedFileName: 'missing-file.pdf', mimeType: 'application/pdf', sizeBytes: 10, status: 'APPROVED' });
    expect(fs.existsSync(`${UPLOADS_DIR}/missing-file.pdf`)).toBe(false);
    expect((await del(hr.token, doc._id)).status).toBe(200);
    expect(await ProfileDocument.findById(doc._id)).toBeNull();
  });

  test('re-upload for the same employee and month works after deletion', async () => {
    const a = (await upload(hr.token, asha)).body.data;
    await del(hr.token, a._id);
    const again = await upload(hr.token, asha);
    expect(again.status).toBe(201);
    expect((await request(app).get(`/api/documents/${again.body.data._id}/download`).set(bearer(asha.token))).status).toBe(200);
  });

  test('a published payroll keeps its history; only the link is cleared; publishing in progress is refused', async () => {
    const a = (await upload(hr.token, asha)).body.data;
    const entry = await PayrollEntry.create({ employeeId: asha.employee._id, period: '2026-11', status: 'PUBLISHING', payslipDocumentId: a._id, netPaise: 100, revisions: [{ revision: 1, netPaise: 100 }] });
    expect((await del(hr.token, a._id)).status).toBe(409);
    await PayrollEntry.updateOne({ _id: entry._id }, { status: 'PUBLISHED' });
    expect((await del(hr.token, a._id)).status).toBe(200);
    const after = await PayrollEntry.findById(entry._id).lean();
    expect(after).toMatchObject({ status: 'PUBLISHED', netPaise: 100, payslipDocumentId: null });
    expect(after.revisions).toHaveLength(1);
  });

  test('unknown or non-payslip ids are not deleted', async () => {
    expect((await del(hr.token, new mongoose.Types.ObjectId())).status).toBe(404);
    expect((await del(hr.token, 'nope')).status).toBe(404);
    const idDoc = await request(app).post('/api/documents').set(bearer(asha.token)).field('documentType', 'ID_PROOF').attach('file', PDF, { filename: 'id.pdf', contentType: 'application/pdf' });
    expect((await del(hr.token, idDoc.body.data._id)).status).toBe(404);
    expect(await ProfileDocument.countDocuments({ documentType: 'ID_PROOF' })).toBe(1);
  });
});
