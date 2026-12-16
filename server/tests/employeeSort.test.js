import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ROLES } from '../src/utils/constants.js';

// Employees page order (synthetic data): active A–Z, then inactive A–Z, across pages.
const app = createApp();
const PASSWORD = 'Test@12345';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

async function person(email, role, firstName, lastName = '', { status = 'ACTIVE', accountStatus = 'ACTIVE' } = {}) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role, status: accountStatus });
  const employee = await Employee.create({ userId: user._id, firstName, lastName, status, joiningDate: new Date('2025-01-01') });
  user.employeeId = employee._id;
  await user.save();
  return { user, employee };
}
const names = (res) => res.body.data.map((e) => `${e.firstName} ${e.lastName}`.trim());
const list = (token, query = '') => request(app).get(`/api/employees${query}`).set(bearer(token));

let hrToken;
let ownerToken;
beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Aaron', 'Owner');
  await person('hr@zorx.test', ROLES.ADMIN, 'Hema', 'HR');
  // Mixed case on purpose: binary order would put "NIDAL" before "Nahida" and "zoe" last.
  await person('nidal@zorx.test', ROLES.EMPLOYEE, 'NIDAL', 'ALI');
  await person('nahida@zorx.test', ROLES.EMPLOYEE, 'Nahida', 'K');
  await person('zoe@zorx.test', ROLES.EMPLOYEE, 'zoe', 'z');
  await person('mishab@zorx.test', ROLES.EMPLOYEE, 'Mishab', 'P');
  await person('arun@zorx.test', ROLES.EMPLOYEE, 'Arun', '.', { status: 'INACTIVE', accountStatus: 'INACTIVE' });
  await person('shamila@zorx.test', ROLES.EMPLOYEE, 'Shamila', 'K.P', { status: 'INACTIVE', accountStatus: 'INACTIVE' });
  await person('ajmal@zorx.test', ROLES.EMPLOYEE, 'Mohammed Ajmal', 'M', { status: 'INACTIVE', accountStatus: 'INACTIVE' });
  // Account suspended although the profile still says ACTIVE: counts as inactive.
  await person('bala@zorx.test', ROLES.EMPLOYEE, 'Bala', 'S', { accountStatus: 'SUSPENDED' });
  hrToken = (await request(app).post('/api/auth/login').send({ email: 'hr@zorx.test', password: PASSWORD })).body.data.token;
  ownerToken = (await request(app).post('/api/auth/login').send({ email: 'owner@zorx.test', password: PASSWORD })).body.data.token;
});

const ACTIVE = ['Hema HR', 'Mishab P', 'Nahida K', 'NIDAL ALI', 'zoe z'];
const INACTIVE = ['Arun .', 'Bala S', 'Mohammed Ajmal M', 'Shamila K.P'];

test('all employees: active A–Z (case-insensitive), then inactive A–Z; Super Admins excluded', async () => {
  for (const token of [hrToken, ownerToken]) {
    const res = await list(token, '?limit=50');
    expect(res.status).toBe(200);
    expect(names(res)).toEqual([...ACTIVE, ...INACTIVE]);
    expect(res.body.meta.total).toBe(9);
  }
});

test('the order holds across pages: inactive employees only after every active one', async () => {
  const pages = [];
  for (let page = 1; page <= 4; page += 1) pages.push(...names(await list(hrToken, `?limit=3&page=${page}`)));
  expect(pages).toEqual([...ACTIVE, ...INACTIVE]);
  const p2 = await list(hrToken, '?limit=3&page=2');
  expect(names(p2)).toEqual(['NIDAL ALI', 'zoe z', 'Arun .']); // the page that crosses the boundary
  expect(p2.body.meta).toMatchObject({ total: 9, page: 2, pages: 3 });
  expect(names(await list(hrToken, '?limit=3&page=4'))).toEqual([]);
});

test('Active and Inactive filters keep their own A–Z order', async () => {
  expect(names(await list(hrToken, '?status=ACTIVE&limit=50'))).toEqual([...ACTIVE, 'Bala S']);
  expect(names(await list(hrToken, '?status=INACTIVE&limit=50'))).toEqual(['Arun .', 'Mohammed Ajmal M', 'Shamila K.P']);
});

test('search keeps the same grouping', async () => {
  expect(names(await list(hrToken, '?search=a&limit=50'))).toEqual(['Hema HR', 'Mishab P', 'Nahida K', 'NIDAL ALI', 'Arun .', 'Bala S', 'Mohammed Ajmal M', 'Shamila K.P']);
});

test('deactivating moves an employee to the inactive group; reactivating moves them back', async () => {
  const nahida = await Employee.findOne({ firstName: 'Nahida' });
  expect((await request(app).patch(`/api/employees/${nahida._id}/status`).set(bearer(hrToken)).send({ status: 'INACTIVE' })).status).toBe(200);
  expect(names(await list(hrToken, '?limit=50'))).toEqual(['Hema HR', 'Mishab P', 'NIDAL ALI', 'zoe z', 'Arun .', 'Bala S', 'Mohammed Ajmal M', 'Nahida K', 'Shamila K.P']);
  expect((await request(app).patch(`/api/employees/${nahida._id}/status`).set(bearer(hrToken)).send({ status: 'ACTIVE' })).status).toBe(200);
  expect(names(await list(hrToken, '?limit=50'))).toEqual([...ACTIVE, ...INACTIVE]);
});

test('pickers (eligible=true) still list only active employees, A–Z', async () => {
  const eligible = names(await list(hrToken, '?eligible=true&limit=50'));
  expect(eligible.every((n) => !INACTIVE.includes(n))).toBe(true);
  expect(eligible).toEqual([...eligible].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
});
