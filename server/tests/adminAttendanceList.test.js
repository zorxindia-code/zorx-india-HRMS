import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { Attendance } from '../src/models/Attendance.js';
import { ROLES } from '../src/utils/constants.js';

const app = createApp();
const PASSWORD = 'Test@12345';
const d = (k) => new Date(`${k}T00:00:00Z`);

async function person(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${email}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: d('2024-01-01') });
  user.employeeId = employee._id;
  await user.save();
  const token = (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { employee, token };
}

let hr;
let a;
let b;
beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  hr = await person('hr@zorx.test', ROLES.ADMIN);
  a = await person('asha@zorx.test');
  b = await person('ravi@zorx.test');
  const docs = [];
  for (let day = 1; day <= 25; day += 1) {
    const k = `2026-11-${String(day).padStart(2, '0')}`;
    docs.push({ employeeId: a.employee._id, date: d(k), status: day % 5 === 0 ? 'LATE' : 'PRESENT', lateMinutes: day % 5 === 0 ? 10 : 0, totalWorkingMinutes: 480, checkIn: { timestamp: new Date(`${k}T04:00:00Z`) } });
    docs.push({ employeeId: b.employee._id, date: d(k), status: day % 2 ? 'PRESENT' : 'HALF_DAY', totalWorkingMinutes: 240, checkIn: { timestamp: new Date(`${k}T04:00:00Z`) } });
  }
  docs.push({ employeeId: a.employee._id, date: d('2026-12-02'), status: 'PRESENT', totalWorkingMinutes: 480 });
  await Attendance.insertMany(docs);
});

const list = (q) => request(app).get('/api/attendance').set('Authorization', `Bearer ${hr.token}`).query(q);

describe('admin attendance list: server-side filters and pagination', () => {
  test('default page size 10; totals cover every matching record, not the page', async () => {
    const res = await list({ range: 'month', month: '2026-11' });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(10);
    expect(res.body.meta).toMatchObject({ total: 50, page: 1, limit: 10, pages: 5 });
    expect(res.body.meta.summary).toMatchObject({ total: 50, byStatus: { PRESENT: 33, LATE: 5, HALF_DAY: 12 }, lateMinutes: 50, workedMinutes: 25 * 480 + 25 * 240 });
  });

  test('employee + month + status combine; page sizes 10/20/50 only', async () => {
    const res = await list({ range: 'month', month: '2026-11', employeeId: String(a.employee._id), status: 'LATE', limit: 20 });
    expect(res.body.meta).toMatchObject({ total: 5, limit: 20, pages: 1 });
    expect(res.body.data.every((r) => r.status === 'LATE' && String(r.employeeId._id) === String(a.employee._id))).toBe(true);
    expect((await list({ range: 'all', limit: 999 })).body.meta.limit).toBe(10);
  });

  test('specific date and all time', async () => {
    expect((await list({ range: 'date', date: '2026-11-10' })).body.meta.total).toBe(2);
    expect((await list({ range: 'all' })).body.meta.total).toBe(51);
    expect((await list({ range: 'date', date: 'nope' })).status).toBe(400);
  });

  test('stable order across pages: date desc then id; no record repeats or goes missing', async () => {
    const seen = new Set();
    for (let page = 1; page <= 3; page += 1) {
      const r = await list({ range: 'month', month: '2026-11', limit: 20, page });
      for (const x of r.body.data) seen.add(x._id);
    }
    expect(seen.size).toBe(50);
    const first = (await list({ range: 'month', month: '2026-11', limit: 50 })).body.data.map((x) => x.date);
    expect([...first].sort().reverse()).toEqual(first);
  });

  test('export: every matching record (not just a page), CSV, private', async () => {
    const res = await request(app).get('/api/attendance/export').set('Authorization', `Bearer ${hr.token}`).query({ range: 'month', month: '2026-11', employeeId: String(b.employee._id) });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.text.trim().split('\n')).toHaveLength(26); // header + 25
  });

  test('employees cannot list or export everyone', async () => {
    expect((await request(app).get('/api/attendance').set('Authorization', `Bearer ${a.token}`)).status).toBe(403);
    expect((await request(app).get('/api/attendance/export').set('Authorization', `Bearer ${a.token}`)).status).toBe(403);
  });
});
