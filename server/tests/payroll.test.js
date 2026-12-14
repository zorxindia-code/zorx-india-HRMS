import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { Attendance } from '../src/models/Attendance.js';
import { PayrollEntry } from '../src/models/PayrollEntry.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { Notification } from '../src/models/Notification.js';
import { ROLES } from '../src/utils/constants.js';
import { rupees } from '../src/services/pdf/payslipPdf.js';
import { resetStorageUsage } from '../src/services/storageGuard.js';

const app = createApp();
const PASSWORD = 'Test@12345';
const PERIOD = '2026-11';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

async function person(email, role = ROLES.EMPLOYEE, first = email.split('@')[0]) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${first}`, firstName: first, lastName: 'Test', designation: 'Engineer', joiningDate: new Date('2025-01-06') });
  user.employeeId = employee._id;
  await user.save();
  const token = (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { user, employee, token };
}
const download = (token, id) =>
  request(app)
    .get(`/api/documents/${id}/download`)
    .set(bearer(token))
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

let owner;
let hr;
let asha;
let ravi;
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
  owner = await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Owner');
  hr = await person('hr@zorx.test', ROLES.ADMIN, 'Hema');
  asha = await person('asha@zorx.test', ROLES.EMPLOYEE, 'Asha');
  ravi = await person('ravi@zorx.test', ROLES.EMPLOYEE, 'Ravi');
  await Attendance.insertMany(
    ['2026-11-02', '2026-11-03', '2026-11-04'].map((k) => ({ employeeId: asha.employee._id, date: new Date(`${k}T00:00:00Z`), status: 'PRESENT', totalWorkingMinutes: 480, checkIn: { timestamp: new Date(`${k}T04:00:00Z`) }, checkOut: { timestamp: new Date(`${k}T12:30:00Z`) } }))
  );
});

const api = (t) => ({
  list: () => request(app).get('/api/payroll').set(bearer(t)).query({ period: PERIOD }),
  prepare: (ids) => request(app).post('/api/payroll/prepare').set(bearer(t)).send({ period: PERIOD, ...(ids ? { employeeIds: ids } : {}) }),
  update: (id, body) => request(app).patch(`/api/payroll/${id}`).set(bearer(t)).send(body),
  // Review is mandatory: HR reviews each record (current version) before publishing.
  publish: async (ids) => {
    for (const id of ids) {
      const e = await PayrollEntry.findById(id).lean();
      if (e?.status === 'DRAFT') await request(app).post(`/api/payroll/${id}/review`).set(bearer(t)).send({ version: e.version, confirm: true });
    }
    return request(app).post('/api/payroll/publish').set(bearer(t)).send({ ids, confirm: true });
  },
  revise: (id, reason) => request(app).post(`/api/payroll/${id}/revise`).set(bearer(t)).send({ reason }),
  preview: (id) => request(app).get(`/api/payroll/${id}/preview`).set(bearer(t)).buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); }),
});
const entryFor = (emp) => PayrollEntry.findOne({ employeeId: emp.employee._id, period: PERIOD });
const SALARY = { earnings: [{ label: 'Basic salary', amount: 25000 }, { label: 'House rent allowance', amount: 10000.5 }], deductions: [{ label: 'Salary advance recovery', amount: 2000 }], payableDays: 24.5, paymentStatus: 'PAID', paymentDate: '2026-12-01' };

describe('payroll: permissions and isolation', () => {
  test('only Super Admin and HR reach payroll; employees get 403 everywhere', async () => {
    expect((await api(owner.token).list()).status).toBe(200);
    expect((await api(hr.token).list()).status).toBe(200);
    expect((await api(asha.token).list()).status).toBe(403);
    expect((await api(asha.token).prepare()).status).toBe(403);
    await api(hr.token).prepare();
    const e = await entryFor(asha);
    expect((await api(asha.token).update(e._id, SALARY)).status).toBe(403);
    expect((await api(asha.token).publish([String(e._id)])).status).toBe(403);
    expect((await api(hr.token).list()).headers['cache-control']).toMatch(/no-store/);
  });
});

describe('payroll: drafts, totals and PDF', () => {
  test('prepare creates one draft per active employee with the attendance snapshot; again creates none', async () => {
    const r = await api(hr.token).prepare();
    expect(r.body.data.created).toBe(3); // HR + 2 employees; the Super Admin is an administrative account, never drafted
    expect((await api(hr.token).prepare()).body.data.created).toBe(0);
    const e = await entryFor(asha);
    expect(e).toMatchObject({ status: 'DRAFT', revision: 1 });
    expect(e.attendance.presentDays).toBe(3);
  });

  test('totals are only sums of entered amounts (paise, no rounding drift); deductions over gross refused', async () => {
    await api(hr.token).prepare([String(asha.employee._id)]);
    const e = await entryFor(asha);
    const r = await api(hr.token).update(e._id, SALARY);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ grossPaise: 3500050, deductionsPaise: 200000, netPaise: 3300050 });
    expect(rupees(3300050)).toBe('Rs. 33,000.50');
    expect(rupees(1234567890)).toBe('Rs. 1,23,45,678.90');
    expect((await api(hr.token).update(e._id, { deductions: [{ label: 'x', amount: 999999 }] })).status).toBe(400);
  });

  test('preview: a valid single-page PDF, compact, with selectable text', async () => {
    await api(hr.token).prepare([String(asha.employee._id)]);
    const e = await entryFor(asha);
    await api(hr.token).update(e._id, SALARY);
    const r = await api(hr.token).preview(e._id);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/pdf/);
    const pdf = r.body;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1')).toMatch(/\/Type \/Pages \/Kids \[\d+ 0 R\] \/Count 1/);
    expect(pdf.toString('latin1')).toMatch(/\/BaseFont \/Helvetica/);
    expect(pdf.length).toBeLessThan(100 * 1024);
  });
});

describe('payroll: publishing', () => {
  async function ready(emp) {
    await api(hr.token).prepare([String(emp.employee._id)]);
    const e = await entryFor(emp);
    await api(hr.token).update(e._id, SALARY);
    return e;
  }

  test('incomplete drafts are not published; publishing needs explicit confirmation', async () => {
    await api(hr.token).prepare([String(ravi.employee._id)]);
    const e = await entryFor(ravi);
    const r = await api(hr.token).publish([String(e._id)]);
    expect(r.body.data[0]).toMatchObject({ ok: false });
    expect((await request(app).post('/api/payroll/publish').set(bearer(hr.token)).send({ ids: [String(e._id)] })).status).toBe(400);
    expect(await ProfileDocument.countDocuments({ documentType: 'PAYSLIP' })).toBe(0);
  });

  test('bulk publish: each employee gets only their own PDF (GridFS), a notification, and nobody else can open it', async () => {
    const a = await ready(asha);
    const b = await ready(ravi);
    const r = await api(owner.token).publish([String(a._id), String(b._id)]);
    expect(r.body.data.every((x) => x.ok)).toBe(true);
    const mine = await request(app).get('/api/documents/payslips/me').set(bearer(asha.token));
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ payslipPeriod: PERIOD });
    expect(JSON.stringify(mine.body)).not.toMatch(/storedFileName|"storage"/);
    const id = mine.body.data[0]._id;
    const dl = await download(asha.token, id);
    expect(dl.status).toBe(200);
    expect(dl.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(dl.headers['cache-control']).toMatch(/no-store/);
    expect((await download(ravi.token, id)).status).toBe(403);
    expect((await ProfileDocument.findById(id).lean()).storage).toBe('gridfs');
    expect(await Notification.countDocuments({ userId: asha.user._id, type: 'PAYSLIP_PUBLISHED' })).toBe(1);
    const published = await entryFor(asha);
    expect(published).toMatchObject({ status: 'PUBLISHED', reference: `ZX-202611-E-Asha-R1` });
    // Published entries cannot be edited or re-published.
    expect((await api(hr.token).update(published._id, SALARY)).status).toBe(409);
    // Retry-safe: publishing again reports "already published" and does nothing twice.
    const again = await api(hr.token).publish([String(published._id)]);
    expect(again.body.data[0]).toMatchObject({ ok: true, alreadyPublished: true });
    expect(await mongoose.connection.db.collection('documents.files').countDocuments({})).toBe(2); // asha + ravi
    expect(await Notification.countDocuments({ userId: asha.user._id, type: 'PAYSLIP_PUBLISHED' })).toBe(1);
  });

  test('a correction is an audited revision: one payslip record, new file, history kept, snapshot frozen', async () => {
    const e = await ready(asha);
    await api(hr.token).publish([String(e._id)]);
    const firstDoc = await ProfileDocument.findOne({ employeeId: asha.employee._id, documentType: 'PAYSLIP' }).lean();
    // Attendance changes after publishing do not touch the published figures.
    await Attendance.create({ employeeId: asha.employee._id, date: new Date('2026-11-05T00:00:00Z'), status: 'PRESENT', totalWorkingMinutes: 480, checkIn: { timestamp: new Date('2026-11-05T04:00:00Z') } });
    expect((await entryFor(asha)).attendance.presentDays).toBe(3);
    expect((await api(hr.token).revise(e._id, 'Wrong allowance amount')).status).toBe(200);
    expect(await ProfileDocument.countDocuments({ documentType: 'PAYSLIP', employeeId: asha.employee._id })).toBe(1); // still the published one
    await api(hr.token).update(e._id, { ...SALARY, earnings: [{ label: 'Basic salary', amount: 26000 }] });
    const r = await api(hr.token).publish([String(e._id)]);
    expect(r.body.data[0]).toMatchObject({ ok: true, reference: 'ZX-202611-E-Asha-R2' });
    const after = await entryFor(asha);
    expect(after.revisions.map((x) => x.revision)).toEqual([1, 2]);
    expect(after.revisions[1].reason).toBe('Wrong allowance amount');
    const doc = await ProfileDocument.findOne({ employeeId: asha.employee._id, documentType: 'PAYSLIP' }).lean();
    expect(String(doc._id)).toBe(String(firstDoc._id)); // one record per month (unique index kept)
    expect(doc.storedFileName).not.toBe(firstDoc.storedFileName);
    expect(await mongoose.connection.db.collection('documents.files').countDocuments({})).toBe(2); // revision 1 kept for audit
  });

  test('published payslips survive a server restart', async () => {
    const e = await ready(asha);
    await api(hr.token).publish([String(e._id)]);
    const id = (await ProfileDocument.findOne({ employeeId: asha.employee._id }).lean())._id;
    const uri = mongoose.connection.client.s.url;
    const dbName = mongoose.connection.name;
    await mongoose.disconnect();
    await mongoose.connect(uri, { dbName });
    const dl = await download(asha.token, id);
    expect(dl.status).toBe(200);
    expect(dl.body.subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('one entry per employee and month, even when prepared twice at once', async () => {
    await Promise.all([api(hr.token).prepare([String(asha.employee._id)]), api(owner.token).prepare([String(asha.employee._id)])]);
    expect(await PayrollEntry.countDocuments({ employeeId: asha.employee._id, period: PERIOD })).toBe(1);
  });
});
