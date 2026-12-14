import { jest } from '@jest/globals';
import request from 'supertest';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { Attendance } from '../src/models/Attendance.js';
import { OfficeSettings } from '../src/models/OfficeSettings.js';
import { ROLES } from '../src/utils/constants.js';
import {
  DEFAULT_ATTENDANCE_POLICY as P,
  classifyArrival,
  classifyCheckout,
  combineStatus,
  scheduledCheckoutFor,
  activePolicyFor,
  formatDuration,
} from '../src/services/attendancePolicyService.js';

const min = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

describe('attendance policy: boundary table (pure)', () => {
  test.each([
    ['09:00', 'ON_TIME', 0],
    ['09:35', 'ON_TIME', 0],
    ['09:36', 'LATE', 1],
    ['10:59', 'LATE', 84],
    ['11:00', 'LATE', 85],
    ['11:01', 'HALF_DAY', 86],
    ['13:29', 'HALF_DAY', 234],
    ['13:30', 'HALF_DAY', 235],
    ['13:31', 'AFTER_CUTOFF', 236],
  ])('check-in %s → %s, %i late minutes (counted after 09:35)', (t, arrival, late) => {
    expect(classifyArrival(min(t), P, '09:30')).toEqual({ arrival, lateMinutes: late });
  });

  test('late minutes from 09:30 instead, when that setting is chosen', () => {
    expect(classifyArrival(min('09:36'), { ...P, lateCountFrom: 'START' }, '09:30').lateMinutes).toBe(6);
    expect(classifyArrival(min('09:35'), { ...P, lateCountFrom: 'START' }, '09:30').lateMinutes).toBe(0);
  });

  test.each([
    // time, normal employee (18:00) class & early minutes, Shijin (17:20) class & early minutes
    ['16:59', 'HALF_DAY', 61, 'HALF_DAY', 21],
    ['17:00', 'EARLY_CHECKOUT', 60, 'EARLY_CHECKOUT', 20],
    ['17:01', 'EARLY_CHECKOUT', 59, 'EARLY_CHECKOUT', 19],
    ['17:19', 'EARLY_CHECKOUT', 41, 'EARLY_CHECKOUT', 1],
    ['17:20', 'EARLY_CHECKOUT', 40, 'NORMAL', 0],
    ['17:59', 'EARLY_CHECKOUT', 1, 'NORMAL', 0],
    ['18:00', 'NORMAL', 0, 'NORMAL', 0],
    ['19:30', 'NORMAL', 0, 'NORMAL', 0],
  ])('check-out %s → normal %s (%i), Shijin %s (%i)', (t, c1, e1, c2, e2) => {
    expect(classifyCheckout(min(t), P, '18:00')).toEqual({ checkout: c1, earlyCheckoutMinutes: e1 });
    expect(classifyCheckout(min(t), P, '17:20')).toEqual({ checkout: c2, earlyCheckoutMinutes: e2 });
  });

  test('exactly 17:00 follows the boundary setting (pending decision)', () => {
    expect(classifyCheckout(min('17:00'), { ...P, boundaryAtHalfDayCheckout: 'HALF_DAY' }, '18:00').checkout).toBe('HALF_DAY');
    expect(classifyCheckout(min('17:00'), P, '18:00').checkout).toBe('EARLY_CHECKOUT');
  });

  test('combined status: half day beats late; a normal check-out never erases a late arrival', () => {
    expect(combineStatus({ arrival: 'ON_TIME', checkout: 'NORMAL' })).toBe('PRESENT');
    expect(combineStatus({ arrival: 'LATE', checkout: 'NORMAL' })).toBe('LATE');
    expect(combineStatus({ arrival: 'ON_TIME', checkout: 'EARLY_CHECKOUT' })).toBe('LATE');
    expect(combineStatus({ arrival: 'LATE', checkout: 'HALF_DAY' })).toBe('HALF_DAY');
    expect(combineStatus({ arrival: 'HALF_DAY', checkout: 'NORMAL' })).toBe('HALF_DAY');
    expect(combineStatus({ arrival: 'AFTER_CUTOFF', checkout: 'NORMAL' })).toBe('HALF_DAY'); // after 13:30: half day, never absent
  });

  test('scheduled check-out: effective-dated override, then personal end time, then office', () => {
    const office = { workingEndTime: '18:00' };
    const day = (d) => new Date(`${d}T00:00:00Z`);
    const emp = { checkoutOverrides: [{ time: '17:20', effectiveFrom: day('2026-12-15'), effectiveTo: null, note: 'Approved by management' }] };
    expect(scheduledCheckoutFor(emp, office, day('2026-12-14'))).toMatchObject({ time: '18:00', source: 'office' });
    expect(scheduledCheckoutFor(emp, office, day('2026-12-15'))).toMatchObject({ time: '17:20', source: 'override' });
    expect(scheduledCheckoutFor({ ...emp, checkoutOverrides: [{ ...emp.checkoutOverrides[0], effectiveTo: day('2026-12-20') }] }, office, day('2026-12-21')).time).toBe('18:00');
    expect(scheduledCheckoutFor({ workingEndTime: '19:30' }, office, day('2026-12-15'))).toMatchObject({ time: '19:30', source: 'employee' });
  });

  test('inactive unless enabled with an effective date; never before that date', () => {
    const day = (d) => new Date(`${d}T00:00:00Z`);
    expect(activePolicyFor({ attendancePolicy: { enabled: false, effectiveFrom: day('2026-12-01') } }, day('2026-12-15'))).toBeNull();
    expect(activePolicyFor({ attendancePolicy: { enabled: true, effectiveFrom: null } }, day('2026-12-15'))).toBeNull();
    const s = { attendancePolicy: { enabled: true, effectiveFrom: day('2026-12-15') } };
    expect(activePolicyFor(s, day('2026-12-14'))).toBeNull();
    expect(activePolicyFor(s, day('2026-12-15'))).not.toBeNull();
  });

  test('durations read as hours and minutes', () => {
    expect(formatDuration(155)).toBe('2h 35m');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(0)).toBe('0m');
  });
});

// ---------------------------------------------------------------------------
// End to end: real check-in/check-out requests at frozen IST times.
const app = createApp();
const PASSWORD = 'Test@12345';
const OFFICE = { latitude: 10.991401, longitude: 76.442772 };
const ist = (ymd, hhmm) => new Date(`${ymd}T${hhmm}:00+05:30`);
const setNow = (d) =>
  jest.useFakeTimers({ now: d, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });

async function person(email, extra = {}) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role: ROLES.EMPLOYEE });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${email}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-15'), ...extra });
  user.employeeId = employee._id;
  await user.save();
  return { user, employee };
}
const login = async (email) => (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
async function day(email, ymd, inAt, outAt) {
  setNow(ist(ymd, inAt));
  const token = await login(email);
  const a = await request(app).post('/api/attendance/check-in').set('Authorization', `Bearer ${token}`).send(OFFICE);
  expect(a.status).toBe(200);
  if (outAt) {
    setNow(ist(ymd, outAt));
    const b = await request(app).post('/api/attendance/check-out').set('Authorization', `Bearer ${await login(email)}`).send(OFFICE); // fresh token: hours have passed
    expect(b.status).toBe(200);
  }
  return Attendance.findOne({ date: new Date(`${ymd}T00:00:00Z`) }).sort({ updatedAt: -1 }).lean();
}

beforeAll(startTestDb);
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await OfficeSettings.create({ officeName: 'ZORX INDIA', ...OFFICE, attendanceRadius: 200, workingStartTime: '09:30', workingEndTime: '18:00', breakDurationMinutes: 60, timezone: 'Asia/Kolkata', lateThresholdMinutes: 5, halfDayThresholdMinutes: 240, overtimeEnabled: true });
});
afterEach(() => jest.useRealTimers());

const enable = (from = '2026-12-15') => OfficeSettings.updateOne({}, { $set: { 'attendancePolicy.enabled': true, 'attendancePolicy.effectiveFrom': new Date(`${from}T00:00:00Z`) } });

describe('approved policy (14 Dec 2026): examples', () => {
  test.each([['09:35', 0], ['09:36', 1], ['09:45', 10], ['10:00', 25]])('late from 09:35: %s → %i min', (t, m) => {
    expect(classifyArrival(min(t), P, '09:30').lateMinutes).toBe(m);
  });
  test('approved defaults: 17:00 exactly is early check-out; late counted from 09:35', () => {
    expect(P.boundaryAtHalfDayCheckout).toBe('EARLY_CHECKOUT');
    expect(P.lateCountFrom).toBe('GRACE_END');
    expect(classifyCheckout(min('17:59'), P, '18:00')).toEqual({ checkout: 'EARLY_CHECKOUT', earlyCheckoutMinutes: 1 });
  });
});

describe('attendance policy: real punches', () => {
  test('inactive by default: the original rule applies (late after grace, half day by worked hours)', async () => {
    await person('a@zorx.test');
    const rec = await day('a@zorx.test', '2026-12-16', '11:30', '17:10');
    expect(rec.status).toBe('LATE'); // 5h40m worked: original rule says LATE, not half day
    expect(rec.policyVersion).toBeUndefined();
    expect(rec.earlyCheckoutMinutes).toBeUndefined();
  });

  test('active: 11:30 arrival is HALF_DAY even with a normal check-out', async () => {
    await enable();
    await person('a@zorx.test');
    const rec = await day('a@zorx.test', '2026-12-16', '11:30', '18:05');
    expect(rec).toMatchObject({ status: 'HALF_DAY', arrivalClass: 'HALF_DAY', checkoutClass: 'NORMAL', lateArrival: true, earlyCheckout: false });
  });

  test('active: 09:40 arrival + 18:00 check-out stays LATE (5 late minutes)', async () => {
    await enable();
    await person('a@zorx.test');
    const rec = await day('a@zorx.test', '2026-12-16', '09:40', '18:00');
    expect(rec).toMatchObject({ status: 'LATE', lateMinutes: 5, checkoutClass: 'NORMAL', earlyCheckoutMinutes: 0 });
  });

  test('active: on time, check-out 16:59 → HALF_DAY; 17:30 → LATE with 30 early minutes', async () => {
    await enable();
    await person('a@zorx.test');
    await person('b@zorx.test');
    expect(await day('a@zorx.test', '2026-12-16', '09:30', '16:59')).toMatchObject({ status: 'HALF_DAY', checkoutClass: 'HALF_DAY' });
    const b = await Attendance.deleteMany({}).then(() => day('b@zorx.test', '2026-12-16', '09:30', '17:30'));
    expect(b).toMatchObject({ status: 'LATE', checkoutClass: 'EARLY_CHECKOUT', earlyCheckoutMinutes: 30, lateArrival: false });
  });

  test('Shijin-style override (17:20): 17:19 early by 1m; 17:20 PRESENT; overtime unchanged', async () => {
    await enable();
    const override = { checkoutOverrides: [{ time: '17:20', effectiveFrom: new Date('2026-12-15T00:00:00Z'), note: 'Approved 5:20 PM checkout' }] };
    await person('s@zorx.test', override);
    await person('n@zorx.test');
    expect(await day('s@zorx.test', '2026-12-16', '09:30', '17:19')).toMatchObject({ status: 'LATE', earlyCheckoutMinutes: 1, scheduledCheckout: '17:20', scheduledCheckoutSource: 'override' });
    await Attendance.deleteMany({});
    const ok = await day('s@zorx.test', '2026-12-16', '09:30', '17:20');
    expect(ok).toMatchObject({ status: 'PRESENT', checkoutClass: 'NORMAL', earlyCheckoutMinutes: 0, overtimeMinutes: 0 });
    // Overtime: same rule as everyone (a 19:30 check-out earns the same as a normal employee's).
    await Attendance.deleteMany({});
    const s = await day('s@zorx.test', '2026-12-16', '09:30', '19:30');
    await Attendance.deleteMany({});
    const n = await day('n@zorx.test', '2026-12-16', '09:30', '19:30');
    expect(s.overtimeMinutes).toBe(n.overtimeMinutes);
  });

  test('Shijin-style override: a late arrival is not turned into Present by the 17:20 check-out', async () => {
    await enable();
    await person('s@zorx.test', { checkoutOverrides: [{ time: '17:20', effectiveFrom: new Date('2026-12-15T00:00:00Z') }] });
    expect(await day('s@zorx.test', '2026-12-16', '09:50', '17:25')).toMatchObject({ status: 'LATE', lateMinutes: 15, earlyCheckoutMinutes: 0 });
  });

  test('check-in after 13:30 is HALF_DAY at check-in and stays HALF_DAY after a normal check-out', async () => {
    await enable();
    await person('a@zorx.test');
    const rec = await day('a@zorx.test', '2026-12-16', '13:31', '18:30');
    expect(rec).toMatchObject({ status: 'HALF_DAY', arrivalClass: 'AFTER_CUTOFF', checkoutClass: 'NORMAL', lateMinutes: 236 });
  });

  test('overtime is identical with the policy on and off (unchanged rule)', async () => {
    await person('a@zorx.test');
    const off = await day('a@zorx.test', '2026-12-16', '09:30', '19:45');
    await Attendance.deleteMany({});
    await enable();
    const on = await day('a@zorx.test', '2026-12-16', '09:30', '19:45');
    expect(on.overtimeMinutes).toBe(off.overtimeMinutes);
    expect(on.overtimeMinutes).toBeGreaterThan(0);
  });

  test('the day before the effective date keeps the original rule', async () => {
    await enable('2026-12-17');
    await person('a@zorx.test');
    const rec = await day('a@zorx.test', '2026-12-16', '11:30', '18:05');
    expect(rec.status).toBe('LATE');
    expect(rec.policyVersion).toBeUndefined();
  });
});

describe('attendance calendar: monthly totals from stored values', () => {
  test('late, early check-out, lost time, worked and leave totals; never offset by overtime', async () => {
    const { buildAttendanceCalendar } = await import('../src/services/attendanceCalendarService.js');
    const { monthRange } = await import('../src/services/salaryReportService.js');
    const d = (k) => new Date(`${k}T00:00:00Z`);
    const at = (k, hhmm) => new Date(`${k}T${hhmm}:00+05:30`);
    const rec = (k, inT, outT, extra) => ({ date: d(k), status: 'PRESENT', checkIn: { timestamp: at(k, inT) }, checkOut: outT ? { timestamp: at(k, outT) } : null, totalWorkingMinutes: 0, lateMinutes: 0, ...extra });
    const records = [
      rec('2026-12-01', '09:30', '18:00', { totalWorkingMinutes: 450 }),
      rec('2026-12-02', '09:50', '18:00', { status: 'LATE', lateMinutes: 15, totalWorkingMinutes: 430 }),
      rec('2026-12-03', '09:30', '17:25', { status: 'LATE', earlyCheckout: true, checkoutClass: 'EARLY_CHECKOUT', earlyCheckoutMinutes: 35, totalWorkingMinutes: 415, policyVersion: '2026-12-v1', scheduledCheckout: '18:00', scheduledCheckoutSource: 'office' }),
      rec('2026-12-04', '09:30', '20:00', { totalWorkingMinutes: 570 }), // overtime day
      rec('2026-12-05', '09:30', null, {}), // incomplete
    ];
    const leaves = [{ status: 'APPROVED', leaveType: 'CASUAL', duration: 'FULL_DAY', startDate: d('2026-12-08'), endDate: d('2026-12-08') }];
    const cal = buildAttendanceCalendar({ range: monthRange('2026-12'), employee: { _id: 'x', firstName: 'A', joiningDate: d('2024-01-01') }, records, leaves, holidays: [], officeSettings: null, today: at('2026-12-10', '12:00') });
    expect(cal.totals).toMatchObject({ lateMinutes: 15, late: '15m', earlyCheckoutMinutes: 35, lostMinutes: 50, lost: '50m', workedMinutes: 1865, worked: '31h 5m', leaveDays: 1, lateDays: 2, incompleteDays: 1 });
    expect(cal.totals.overtimeMinutes).toBeGreaterThan(0);
    expect(cal.totals.lostMinutes).toBe(50); // overtime never reduces lost time
    const dec3 = cal.weeks.flat().find((c) => c?.dateKey === '2026-12-03');
    expect(dec3).toMatchObject({ earlyCheckout: true, earlyCheckoutDuration: '35m', policy: { scheduledCheckout: '18:00', source: 'office' } });
    expect(dec3.label).toMatch(/Early checkout/);
    expect(cal.weeks.flat().find((c) => c?.dateKey === '2026-12-08').leave).toMatchObject({ type: 'CASUAL' });
  });
});
