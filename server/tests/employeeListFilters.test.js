import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ROLES } from '../src/utils/constants.js';

const app = createApp();
const PASSWORD = 'Admin@12345';

async function person(email, { role = ROLES.EMPLOYEE, status = 'ACTIVE', firstName = 'Emp' } = {}) {
  const passwordHash = await User.hashPassword(PASSWORD);
  const user = await User.create({ email, passwordHash, role, status });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${email}`, firstName, lastName: 'Test', joiningDate: new Date() });
  user.employeeId = employee._id;
  await user.save();
  return user;
}

let token;
beforeAll(async () => {
  await startTestDb();
});
afterAll(async () => {
  await stopTestDb();
});
beforeEach(async () => {
  await clearTestDb();
  await person('admin@zorx.test', { role: ROLES.ADMIN, firstName: 'Admin' });
  await person('owner@zorx.test', { role: ROLES.SUPER_ADMIN, firstName: 'Owner' });
  await person('active@zorx.test', { firstName: 'Active' });
  await person('pending@zorx.test', { status: 'PENDING_APPROVAL', firstName: 'Pending' });
  await person('inactive@zorx.test', { status: 'INACTIVE', firstName: 'Inactive' });
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@zorx.test', password: PASSWORD });
  token = res.body.data.token || res.body.data.accessToken;
});

const names = (res) => res.body.data.map((e) => e.firstName).sort();

describe('employee directory filters', () => {
  test('never lists the Super Admin', async () => {
    const res = await request(app).get('/api/employees?limit=50').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['Active', 'Admin', 'Inactive', 'Pending']);
    expect(res.body.meta.total).toBe(4);
  });

  test('account-status filter matches only that status and still excludes the Super Admin', async () => {
    const res = await request(app).get('/api/employees?authStatus=ACTIVE&limit=50').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['Active', 'Admin']);
    expect(res.body.meta.total).toBe(2);
    const pending = await request(app).get('/api/employees?authStatus=PENDING_APPROVAL').set('Authorization', `Bearer ${token}`);
    expect(names(pending)).toEqual(['Pending']);
  });

  test('account-status filter combines with search', async () => {
    const res = await request(app).get('/api/employees?authStatus=ACTIVE&search=act').set('Authorization', `Bearer ${token}`);
    expect(names(res)).toEqual(['Active']);
  });
});
