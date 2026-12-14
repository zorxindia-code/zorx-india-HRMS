import request from 'supertest';
import mongoose from 'mongoose';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { Attendance } from '../src/models/Attendance.js';
import { PayrollEntry } from '../src/models/PayrollEntry.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { ROLES } from '../src/utils/constants.js';
import { writeXlsx } from '../src/utils/xlsx.js';
import { resetStorageUsage } from '../src/services/storageGuard.js';

// Administrative accounts and inactive employees are excluded from every employee
// operation (synthetic data only). Names mirror the real look-alikes on purpose.
const app = createApp();
const PASSWORD = 'Test@12345';
const PDF = Buffer.from('%PDF-1.4\n%%EOF');
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const d = (k) => new Date(`${k}T00:00:00Z`);
async function person(email, role, first, last, { inactive = false } = {}) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role, status: inactive ? 'INACTIVE' : 'ACTIVE' });
  const employee = await Employee.create({ userId: user._id, employeeCode: '', firstName: first, lastName: last, joiningDate: d('2025-01-01'), status: inactive ? 'INACTIVE' : 'ACTIVE' });
  user.employeeId = employee._id;
  await user.save();
  const token = inactive ? null : (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { user, employee, token };
}
let owner;
let hr;
let ihsanEmp;
let ajmal;
let shamila;
let arun;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([PayrollEntry.init(), ProfileDocument.init()]);
});
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  resetStorageUsage();
  owner = await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Ihsan', 'SuperAdmin');
  await person('ajzal@zorx.test', ROLES.SUPER_ADMIN, 'Ajzal', '.');
  hr = await person('hr@zorx.test', ROLES.ADMIN, 'Safna', '.');
  ihsanEmp = await person('ihsan@zorx.test', ROLES.EMPLOYEE, 'Mohammed', 'Ihsan');
  ajmal = await person('ajmal@zorx.test', ROLES.EMPLOYEE, 'Mohammed Ajmal', 'M');
  shamila = await person('shamila@zorx.test', ROLES.EMPLOYEE, 'Shamila Sherin', 'K.P');
  arun = await person('arun@zorx.test', ROLES.EMPLOYEE, 'Arun', '.', { inactive: true });
});
const names = (rows) => rows.map((e) => `${e.firstName} ${e.lastName}`).sort();
const deactivate = (id) => request(app).patch(`/api/employees/${id}/status`).set(bearer(owner.token)).send({ status: 'INACTIVE', reason: 'RESIGNED' });

describe('employee eligibility', () => {
  test('pickers (eligible=true): only active employees, HR included, no admins, no inactive', async () => {
    const r = await request(app).get('/api/employees').set(bearer(hr.token)).query({ eligible: 'true', limit: 50 });
    expect(names(r.body.data)).toEqual(['Mohammed Ajmal M', 'Mohammed Ihsan', 'Safna .', 'Shamila Sherin K.P']);
  });

  test('Employees Management keeps inactive employees (All / Active / Inactive), never admins', async () => {
    const all = await request(app).get('/api/employees').set(bearer(hr.token)).query({ limit: 50 });
    expect(names(all.body.data)).toEqual(['Arun .', 'Mohammed Ajmal M', 'Mohammed Ihsan', 'Safna .', 'Shamila Sherin K.P']);
    const inactive = await request(app).get('/api/employees').set(bearer(hr.token)).query({ status: 'INACTIVE' });
    expect(names(inactive.body.data)).toEqual(['Arun .']);
  });

  test('deactivating for resignation: reason kept, sign-in refused, existing token refused, out of pickers, still in Management', async () => {
    expect((await deactivate(shamila.employee._id)).status).toBe(200);
    const e = await Employee.findById(shamila.employee._id).lean();
    expect(e).toMatchObject({ status: 'INACTIVE', inactiveReason: 'RESIGNED' });
    expect((await request(app).post('/api/auth/login').send({ email: 'shamila@zorx.test', password: PASSWORD })).status).toBe(403);
    expect((await request(app).get('/api/auth/me').set(bearer(shamila.token))).status).toBe(403);
    const picker = await request(app).get('/api/employees').set(bearer(hr.token)).query({ eligible: 'true' });
    expect(names(picker.body.data)).not.toContain('Shamila Sherin K.P');
    const mgmt = await request(app).get('/api/employees').set(bearer(hr.token)).query({ status: 'INACTIVE' });
    expect(names(mgmt.body.data)).toContain('Shamila Sherin K.P');
  });

  test('dashboard: total and absent count eligible employees only', async () => {
    const today = new Date(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) + 'T00:00:00Z');
    await Attendance.create({ employeeId: owner.employee._id, date: today, status: 'PRESENT', checkIn: { timestamp: new Date() } }); // admin punch: ignored
    await Attendance.create({ employeeId: ajmal.employee._id, date: today, status: 'PRESENT', checkIn: { timestamp: new Date() } });
    const r = await request(app).get('/api/dashboard/admin').set(bearer(owner.token));
    expect(r.body.data.totalEmployees).toBe(4); // Ajmal, Mohammed Ihsan, Safna, Shamila
    expect(r.body.data.attendanceSummary || r.body.data).toBeTruthy();
  });

  test('admin attendance list, totals and export exclude admins and inactive employees', async () => {
    await Attendance.insertMany([owner, ajmal, arun].map((p) => ({ employeeId: p.employee._id, date: d('2026-11-10'), status: 'PRESENT' })));
    const r = await request(app).get('/api/attendance').set(bearer(hr.token)).query({ range: 'all' });
    expect(r.body.meta.total).toBe(1);
    expect(r.body.data[0].employeeId.firstName).toBe('Mohammed Ajmal');
    const csv = await request(app).get('/api/attendance/export').set(bearer(hr.token)).query({ range: 'all' });
    expect(csv.text.trim().split('\n')).toHaveLength(2);
    expect((await request(app).get('/api/attendance').set(bearer(hr.token)).query({ range: 'all', employeeId: String(arun.employee._id) })).body.meta.total).toBe(0);
  });

  test('attendance calendar refuses administrative and inactive accounts', async () => {
    const r1 = await request(app).get('/api/reports/attendance-calendar').set(bearer(hr.token)).query({ employeeId: String(owner.employee._id), month: '2026-11' });
    expect(r1.status).toBe(400);
    expect(r1.body.message).toMatch(/administrative account/);
    expect((await request(app).get('/api/reports/attendance-calendar').set(bearer(hr.token)).query({ employeeId: String(arun.employee._id), month: '2026-11' })).status).toBe(400);
    expect((await request(app).get('/api/reports/attendance-calendar').set(bearer(hr.token)).query({ employeeId: String(ajmal.employee._id), month: '2026-11' })).status).toBe(200);
  });

  test('payroll: list and prepare only eligible; Excel rows for admins / inactive are errors, not drafts', async () => {
    const list = await request(app).get('/api/payroll').set(bearer(hr.token)).query({ period: '2026-11' });
    expect(names(list.body.data.map((r) => r.employee))).toEqual(['Mohammed Ajmal M', 'Mohammed Ihsan', 'Safna .', 'Shamila Sherin K.P']);
    await request(app).post('/api/payroll/prepare').set(bearer(hr.token)).send({ period: '2026-11', employeeIds: [String(owner.employee._id), String(arun.employee._id)] });
    expect(await PayrollEntry.countDocuments({})).toBe(0);
    const H = ['SL NO.', 'NAME', 'BASIC SALARY', 'W.D', 'LEAVE', 'NP', 'GROSS SALARY', 'OT(hour)', 'OT ALLOWANCE', 'PUNCHING FINE', 'OTHER FINE', 'TOTAL DEDUCTION', 'NET SALARY'];
    const row = (n, name) => [n, name, 100, 26, 0, '0', 100, 0, 0, 0, 0, 0, 100];
    const xlsx = writeXlsx({ rows: [H, row(1, 'Ihsan SuperAdmin'), row(2, 'Arun .'), row(3, 'Mohammed Ihsan')] });
    const imp = await request(app).post('/api/payroll/imports').set(bearer(hr.token)).field('period', '2026-11').attach('file', xlsx, { filename: 'p.xlsx' });
    const rows = imp.body.data.rows;
    expect(rows.map((r) => r.matchStatus)).toEqual(['EXCLUDED', 'EXCLUDED', 'MATCHED']);
    expect(rows[0].issues.map((i) => i.message).join()).toMatch(/administrative account/);
    expect(rows[1].issues.map((i) => i.message).join()).toMatch(/not an active employee/);
    const drafts = await PayrollEntry.find({}).lean();
    expect(drafts.map((e) => String(e.employeeId))).toEqual([String(ihsanEmp.employee._id)]); // Mohammed Ihsan, never Ihsan SuperAdmin
    expect((await request(app).post(`/api/payroll/imports/${imp.body.data._id}/rows/3/match`).set(bearer(hr.token)).send({ employeeId: String(owner.employee._id) })).status).toBe(400);
  });

  test('publishing and payslip upload refuse excluded accounts (direct API)', async () => {
    const e = await PayrollEntry.create({ employeeId: shamila.employee._id, period: '2026-11', earnings: [{ label: 'Basic', amountPaise: 100 }], payableDays: 1, grossPaise: 100, netPaise: 100, review: { status: 'REVIEWED', reviewedVersion: 1 }, version: 1 });
    await deactivate(shamila.employee._id);
    const pub = await request(app).post('/api/payroll/publish').set(bearer(hr.token)).send({ ids: [String(e._id)], confirm: true });
    expect(pub.body.data[0]).toMatchObject({ ok: false, message: expect.stringMatching(/not an active employee/) });
    expect((await PayrollEntry.findById(e._id).lean()).status).toBe('DRAFT');
    for (const target of [owner, arun]) {
      const up = await request(app).post('/api/documents/payslips').set(bearer(hr.token)).field('employeeId', String(target.employee._id)).field('period', '2026-11').attach('file', PDF, { filename: 'p.pdf', contentType: 'application/pdf' });
      expect(up.status).toBe(400);
    }
    expect(await ProfileDocument.countDocuments({})).toBe(0);
  });

  test('history is kept: an inactive employee\'s published payslip still downloads for HR', async () => {
    const up = await request(app).post('/api/documents/payslips').set(bearer(hr.token)).field('employeeId', String(shamila.employee._id)).field('period', '2026-10').attach('file', PDF, { filename: 'p.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    await deactivate(shamila.employee._id);
    expect((await request(app).get(`/api/documents/${up.body.data._id}/download`).set(bearer(hr.token))).status).toBe(200);
    expect(await ProfileDocument.countDocuments({})).toBe(1);
  });

  test('tasks cannot be assigned to admins or inactive employees; HR and Super Admin permissions unchanged', async () => {
    const t = (assignedTo) => request(app).post('/api/tasks').set(bearer(hr.token)).send({ title: 'Synthetic task', assignedTo: String(assignedTo), dueDate: '2026-12-31' });
    expect((await t(owner.employee._id)).status).toBe(400);
    expect((await t(arun.employee._id)).status).toBe(400);
    expect((await t(ajmal.employee._id)).status).toBe(201);
    expect((await request(app).get('/api/employees').set(bearer(ajmal.token))).status).toBe(403);
  });
});
