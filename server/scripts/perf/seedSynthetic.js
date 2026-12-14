// SYNTHETIC data shaped like production (read-only counts taken 14 Dec 2026:
// 19 users/employees, 642 attendance, 602 notifications, 61 leaves, 361 audit logs,
// 105 content-calendar items, 16 clients, 6 departments, 4 announcements).
// Names and emails are invented (@perf.test). Used only by the local perf lab.
import { User } from '../../src/models/User.js';
import { Employee } from '../../src/models/Employee.js';
import { Department } from '../../src/models/Department.js';
import { Attendance } from '../../src/models/Attendance.js';
import { Leave } from '../../src/models/Leave.js';
import { Notification } from '../../src/models/Notification.js';
import { AuditLog } from '../../src/models/AuditLog.js';
import { Announcement } from '../../src/models/Announcement.js';
import { Holiday } from '../../src/models/Holiday.js';
import { OfficeSettings } from '../../src/models/OfficeSettings.js';
import { Client } from '../../src/models/Client.js';
import { ContentCalendarItem } from '../../src/models/ContentCalendarItem.js';
import { getStartOfDayUTC } from '../../src/utils/dateUtils.js';
import { ROLES, USER_STATUS, ATTENDANCE_STATUS, LEAVE_STATUS, NOTIFICATION_TYPE } from '../../src/utils/constants.js';

export const PERF_PASSWORD = 'Perf@Lab2026';
const DAY = 86_400_000;

export async function seedSynthetic({ employees: n = 17, days = 60 } = {}) {
  await Promise.all(Object.values((await import('mongoose')).default.models).map((m) => m.syncIndexes().catch(() => {})));
  await OfficeSettings.create({ officeName: 'ZORX INDIA (perf lab)', latitude: 10.991401, longitude: 76.442772, attendanceRadius: 200, workingStartTime: '09:30', workingEndTime: '18:00', breakDurationMinutes: 60 });
  const depts = await Department.insertMany(['Marketing', 'Design', 'Development', 'Content', 'Accounts', 'Management'].map((name) => ({ name })));
  const passwordHash = await User.hashPassword(PERF_PASSWORD);

  const accounts = [
    { email: 'owner@perf.test', role: ROLES.SUPER_ADMIN, firstName: 'Olivia' },
    { email: 'hr@perf.test', role: ROLES.ADMIN, firstName: 'Hari' },
    ...Array.from({ length: n }, (_, i) => ({ email: `emp${i + 1}@perf.test`, role: ROLES.EMPLOYEE, firstName: `Emp${i + 1}` })),
  ];
  const users = await User.insertMany(accounts.map((a) => ({ email: a.email, passwordHash, role: a.role, status: USER_STATUS.ACTIVE })));
  const emps = await Employee.insertMany(
    accounts.map((a, i) => ({
      userId: users[i]._id,
      employeeCode: `ZP-${String(i + 1).padStart(3, '0')}`,
      firstName: a.firstName,
      lastName: 'Tester',
      designation: 'Specialist',
      departmentId: depts[i % depts.length]._id,
      joiningDate: new Date('2026-06-01'),
    }))
  );
  await User.bulkWrite(users.map((u, i) => ({ updateOne: { filter: { _id: u._id }, update: { $set: { employeeId: emps[i]._id } } } })));

  // Attendance: weekdays of the last `days` days (today excluded, so check-in can be tested).
  const today = getStartOfDayUTC(new Date());
  const attendance = [];
  for (let d = days; d >= 1; d -= 1) {
    const date = new Date(today.getTime() - d * DAY);
    const dow = new Date(date.getTime() + 6 * 3600_000).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    emps.slice(2).forEach((e, i) => {
      if ((d + i) % 11 === 0) return; // occasional absence
      const late = (d + i) % 7 === 0 ? 20 : 0;
      const inAt = new Date(date.getTime() + (4 * 60 + late) * 60_000); // 09:30 IST = 04:00 UTC
      const outAt = new Date(inAt.getTime() + (8 * 60 + 40) * 60_000);
      attendance.push({
        employeeId: e._id,
        date,
        checkIn: { timestamp: inAt, latitude: 10.9914, longitude: 76.4427, distanceFromOffice: 12 },
        checkOut: { timestamp: outAt, latitude: 10.9914, longitude: 76.4427, distanceFromOffice: 12 },
        breakMinutes: 60,
        totalWorkingMinutes: 8 * 60 + 40 - 60,
        status: late ? ATTENDANCE_STATUS.LATE : ATTENDANCE_STATUS.PRESENT,
        lateMinutes: late,
      });
    });
  }
  await Attendance.insertMany(attendance);

  const leaves = [];
  emps.slice(2).forEach((e, i) => {
    for (let k = 0; k < 4; k += 1) {
      const start = new Date(today.getTime() + (k * 9 - 20 + i) * DAY);
      leaves.push({ employeeId: e._id, leaveType: k % 2 ? 'SICK' : 'CASUAL', startDate: start, endDate: start, days: 1, reason: 'Synthetic leave', status: k === 3 ? LEAVE_STATUS.PENDING : LEAVE_STATUS.APPROVED });
    }
  });
  await Leave.insertMany(leaves);

  const notifications = [];
  users.forEach((u) => {
    for (let k = 0; k < 32; k += 1) notifications.push({ userId: u._id, type: NOTIFICATION_TYPE.ANNOUNCEMENT_PUBLISHED, title: `Update ${k}`, message: 'Synthetic notification', read: k > 4, createdAt: new Date(Date.now() - k * 3 * 3600_000) });
  });
  await Notification.insertMany(notifications);

  await AuditLog.insertMany(Array.from({ length: 360 }, (_, k) => ({ actorId: users[k % 2]._id, action: 'EMPLOYEE_UPDATED', targetType: 'Employee', targetId: emps[2 + (k % n)]._id, createdAt: new Date(Date.now() - k * 3600_000) })));
  await Announcement.insertMany(Array.from({ length: 4 }, (_, k) => ({ title: `Announcement ${k + 1}`, content: 'Synthetic announcement text. '.repeat(8), createdBy: users[0]._id, publishDate: new Date(Date.now() - k * 5 * DAY) })));
  await Holiday.create({ date: new Date(today.getTime() + 11 * DAY), name: 'Synthetic Holiday', createdBy: users[0]._id });
  const clients = await Client.insertMany(Array.from({ length: 16 }, (_, k) => ({ name: `Client ${k + 1}` })));
  await ContentCalendarItem.insertMany(
    Array.from({ length: 105 }, (_, k) => ({ clientId: clients[k % 16]._id, date: new Date(today.getTime() + ((k % 40) - 20) * DAY), assignedEmployee: emps[2 + (k % n)]._id, work: `Post ${k + 1}`, assignedBy: users[1]._id, deadline: new Date(today.getTime() + ((k % 40) - 18) * DAY) }))
  );

  return { password: PERF_PASSWORD, admin: 'hr@perf.test', owner: 'owner@perf.test', employees: accounts.slice(2).map((a) => a.email), attendance: attendance.length };
}
