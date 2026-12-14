import zlib from 'node:zlib';
import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { PayrollEntry } from '../src/models/PayrollEntry.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { ROLES } from '../src/utils/constants.js';
import { writeXlsx } from '../src/utils/xlsx.js';
import { resetStorageUsage } from '../src/services/storageGuard.js';

// Mandatory HR review before publishing (synthetic data only).
const app = createApp();
const PASSWORD = 'Test@12345';
const PERIOD = '2026-11';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const HEADER = ['SL NO.', 'NAME', 'BASIC SALARY', 'W.D', 'LEAVE', 'NP', 'GROSS SALARY', 'OT(hour)', 'OT ALLOWANCE', 'PUNCHING FINE', 'OTHER FINE', 'TOTAL DEDUCTION', 'NET SALARY', 'BANK NAME', 'BANK ACC', 'IFSC CODE', 'BRANCH'];
const line = (sl, name, { net } = {}) => [sl, name, 25000, 26, 1, '25', 25000, 4.5, 1125.5, 100, 0, { formula: 'J+K', result: 100 }, { formula: 'G+I-L', result: net ?? 26025.5 }, 'State Bank of India', '00123456789', 'SBIN0001234', 'Palakkad'];
const sheet = (rows) => writeXlsx({ rows: [HEADER, ...rows], textColumns: [14] });

async function person(email, role, first, last) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${first}`, firstName: first, lastName: last, joiningDate: new Date('2025-01-06') });
  user.employeeId = employee._id;
  await user.save();
  return { user, employee, token: (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token };
}
const pdfText = (buf) => {
  const s = buf.toString('latin1');
  const m = /stream\n([\s\S]*?)\nendstream/.exec(s.slice(s.indexOf('/FlateDecode')));
  return zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
};
const bin = (r) => r.buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

let hr;
let owner;
let asha;
let ravi;
let entry;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([PayrollEntry.init(), ProfileDocument.init()]);
});
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  await mongoose.connection.db.collection('documents.chunks').deleteMany({});
  resetStorageUsage();
  hr = await person('hr@zorx.test', ROLES.ADMIN, 'Hema', 'Test');
  owner = await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Owner', 'Test');
  asha = await person('asha@zorx.test', ROLES.EMPLOYEE, 'Asha', 'Tester');
  ravi = await person('ravi@zorx.test', ROLES.EMPLOYEE, 'Ravi', 'Kumar');
  await request(app).post('/api/payroll/imports').set(bearer(hr.token)).field('period', PERIOD).attach('file', sheet([line(1, 'Asha Tester')]), { filename: 'p.xlsx' });
  entry = await PayrollEntry.findOne({ employeeId: asha.employee._id }).lean();
});

const review = (t, id, body) => request(app).post(`/api/payroll/${id}/review`).set(bearer(t)).send(body);
const publish = (t, ids) => request(app).post('/api/payroll/publish').set(bearer(t)).send({ ids: ids.map(String), confirm: true });
const edit = (t, id, body) => request(app).patch(`/api/payroll/${id}`).set(bearer(t)).send(body);
const list = async () => (await request(app).get('/api/payroll').set(bearer(hr.token)).query({ period: PERIOD })).body.data.find((r) => r.entry)?.entry;

describe('mandatory review', () => {
  test('extraction alone is never "reviewed"; an unreviewed record cannot be published by direct API call', async () => {
    expect(entry.review.status).toBe('PENDING');
    expect((await list()).reviewState).toBe('PENDING_REVIEW');
    const r = await publish(owner.token, [entry._id]);
    expect(r.body.data[0]).toMatchObject({ ok: false, message: expect.stringMatching(/Not reviewed/) });
    expect(await ProfileDocument.countDocuments({})).toBe(0);
  });

  test('review needs the explicit confirmation and the current version', async () => {
    expect((await review(hr.token, entry._id, { version: entry.version })).status).toBe(400);
    expect((await review(hr.token, entry._id, { version: entry.version + 1, confirm: true })).status).toBe(409);
    const ok = await review(hr.token, entry._id, { version: entry.version, confirm: true });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ reviewState: 'READY_TO_PUBLISH', review: { status: 'REVIEWED', reviewedByName: 'Hema Test' } });
    expect(await AuditLog.countDocuments({ action: 'PAYROLL_REVIEWED' })).toBe(1);
  });

  test('editing a reviewed record resets the review; stale editors are refused', async () => {
    await review(hr.token, entry._id, { version: entry.version, confirm: true });
    const e1 = await edit(hr.token, entry._id, { version: entry.version, excel: { leave: 2 } });
    expect(e1.status).toBe(200);
    expect(e1.body.data).toMatchObject({ reviewState: 'PENDING_REVIEW', version: entry.version + 1 });
    expect((await edit(hr.token, entry._id, { version: entry.version, excel: { leave: 3 } })).status).toBe(409); // opened before the first save
    expect((await publish(hr.token, [entry._id])).body.data[0].ok).toBe(false);
  });

  test('the published PDF is exactly the reviewed version, even if an edit races the publish', async () => {
    await review(hr.token, entry._id, { version: entry.version, confirm: true });
    await edit(owner.token, entry._id, { excel: { otherFine: 50, totalDeduction: 150, net: 25975.5 } }); // after review
    expect((await publish(hr.token, [entry._id])).body.data[0].ok).toBe(false);
    const cur = await PayrollEntry.findById(entry._id).lean();
    await review(hr.token, entry._id, { version: cur.version, confirm: true });
    expect((await publish(hr.token, [entry._id])).body.data[0].ok).toBe(true);
    const doc = await ProfileDocument.findOne({ employeeId: asha.employee._id }).lean();
    const pdf = (await bin(request(app).get(`/api/documents/${doc._id}/download`).set(bearer(asha.token)))).body;
    const text = pdfText(pdf);
    expect(text).toMatch(/Rs\. 25,975\.50/);
    expect(text).toMatch(/Rs\. 50\.00/);
    expect(text).not.toMatch(/DRAFT/);
    expect(text).toMatch(/Reviewed by/);
    expect(text).toMatch(/Published by/);
    expect(text).toMatch(/Owner Test|Hema Test/);
  });

  test('original imported values are kept separately from corrections', async () => {
    await edit(hr.token, entry._id, { excel: { gross: 26000, net: 27025.5 }, bank: { account: '0000111122223333' } });
    const e = await PayrollEntry.findById(entry._id).lean();
    expect(e.excel.grossPaise).toBe(2600000);
    expect(e.excelOriginal.grossPaise).toBe(2500000);
    expect(e.bank.accountMasked).toMatch(/3333$/);
    expect(e.bankOriginal.accountMasked).toMatch(/6789$/);
  });

  test('a totals mismatch: review refused unless HR approves an audited adjustment with a reason', async () => {
    await edit(hr.token, entry._id, { excel: { net: 26000 } }); // ≠ 26,025.50
    const e = await PayrollEntry.findById(entry._id).lean();
    expect((await list()).reviewState).toBe('REQUIRES_CORRECTION');
    expect((await review(hr.token, entry._id, { version: e.version, confirm: true })).status).toBe(400);
    const ok = await review(hr.token, entry._id, { version: e.version, confirm: true, adjustmentReason: 'Rounded down as approved by management' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.reviewState).toBe('REVIEWED');
    expect(await AuditLog.countDocuments({ action: 'PAYROLL_ADJUSTMENT_APPROVED' })).toBe(1);
    const pub = await publish(hr.token, [entry._id]);
    expect(pub.body.data[0].ok).toBe(true);
    expect((await PayrollEntry.findById(entry._id).lean()).revisions[0].adjustmentReason).toMatch(/Rounded down/);
  });

  test('other errors (missing / invalid values) cannot be adjusted away', async () => {
    await edit(hr.token, entry._id, { excel: { gross: null } });
    const e = await PayrollEntry.findById(entry._id).lean();
    expect((await review(hr.token, entry._id, { version: e.version, confirm: true, adjustmentReason: 'please let it through' })).status).toBe(400);
  });

  test('wrong employee mapping can be corrected; the review starts again', async () => {
    await review(hr.token, entry._id, { version: entry.version, confirm: true });
    const r = await request(app).post(`/api/payroll/${entry._id}/remap`).set(bearer(hr.token)).send({ employeeId: String(ravi.employee._id) });
    expect(r.status).toBe(200);
    const e = await PayrollEntry.findById(entry._id).lean();
    expect(String(e.employeeId)).toBe(String(ravi.employee._id));
    expect(e.review.status).toBe('PENDING');
  });

  test('draft preview: marked DRAFT, uses the latest saved values, labels Net Present (NP)', async () => {
    await edit(hr.token, entry._id, { excel: { np: '24' } });
    const pdf = (await bin(request(app).get(`/api/payroll/${entry._id}/preview`).set(bearer(hr.token)))).body;
    const text = pdfText(pdf);
    expect(text).toMatch(/\(DRAFT\)/);
    expect(text).toMatch(/NET PRESENT \\\(NP\\\)/); // PDF strings escape parentheses
    expect(text).toMatch(/\(24\)/);
    expect(pdf.toString('latin1')).toMatch(/\/Count 1/);
  });

  test('employees never see drafts', async () => {
    expect((await request(app).get('/api/documents/payslips/me').set(bearer(asha.token))).body.data).toEqual([]);
    expect((await request(app).get(`/api/payroll/${entry._id}/preview`).set(bearer(asha.token))).status).toBe(403);
  });
});
