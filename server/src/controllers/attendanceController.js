import { Employee } from '../models/Employee.js';
import { eligibleEmployeeIds } from '../services/employeeEligibility.js';
import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { OfficeSettings } from '../models/OfficeSettings.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import * as attendanceService from '../services/attendanceService.js';
import { isValidCoordinate } from '../utils/geo.js';
import { getStartOfDayUTC } from '../utils/dateUtils.js';
import { overtimeForRecord } from '../services/overtimeService.js';
import { approvedOnsiteFor } from '../services/onsiteWorkService.js';
import { displayTimeZoneFor } from '../config/employeeTimeZones.js';
import { env } from '../config/env.js';
import {
  VIRTUAL_EMPLOYEE_ID,
  isVirtualTestUserEnabled,
  getVirtualAttendanceSnapshot,
  setVirtualAttendanceSnapshot,
  resetVirtualAttendanceSnapshot,
} from '../utils/virtualTestUser.js';
import { ROLES, ATTENDANCE_STATUS, ATTENDANCE_MODE, ATTENDANCE_VERIFICATION_MODE, BREAK_TYPE } from '../utils/constants.js';
import { parseAllowlist, isIpAllowed } from '../utils/networkAllowlist.js';

function requireEmployee(req) {
  const employeeId = req.user.employeeId?._id;
  if (!employeeId) {
    throw ApiError.forbidden('Only employees can perform attendance actions.');
  }
  return employeeId;
}

// Super Admin is an administrative/monitoring role, not an attendance-punching
// employee — enforced server-side since frontend hiding of the buttons is not security.
function rejectSuperAdmin(req) {
  if (req.user.role === ROLES.SUPER_ADMIN) {
    throw ApiError.forbidden('Super Admin accounts do not record attendance.');
  }
}

function requireValidCoords(req) {
  const coords = req.body;
  if (!coords || !isValidCoordinate(coords.latitude, coords.longitude)) {
    throw ApiError.badRequest('Invalid location coordinates were received.');
  }
  return coords;
}

/**
 * The virtual test user has no real Employee document, so the normal
 * attendanceService persistence functions can never run for it. These
 * branches reuse every existing PURE validation/calculation function
 * (canCheckIn, calculateLateMinutes, deriveStatus, etc.) unchanged — only
 * the final write is replaced with an in-memory snapshot instead of
 * Attendance.create()/.save(). Real employees never take this branch.
 * Office-radius rejection is intentionally not enforced here (so testing
 * doesn't require being physically at the office); it remains fully
 * enforced for every real employee via attendanceService.validateLocation,
 * untouched below.
 */
const VIRTUAL_NOTE = ' (Virtual test account — not saved.)';

export const checkIn = asyncHandler(async (req, res) => {
  rejectSuperAdmin(req);

  if (req.user.isVirtualTestUser) {
    const officeSettings = await OfficeSettings.getSingleton();
    attendanceService.canCheckIn(getVirtualAttendanceSnapshot());
    const coords = requireValidCoords(req);
    const distance = attendanceService.calculateDistance(coords, officeSettings);
    const now = new Date();
    const lateMinutes = attendanceService.calculateLateMinutes(now, officeSettings);
    const snapshot = setVirtualAttendanceSnapshot({
      employeeId: VIRTUAL_EMPLOYEE_ID,
      date: getStartOfDayUTC(now, officeSettings.timezone),
      checkIn: { timestamp: now, latitude: coords.latitude, longitude: coords.longitude, distanceFromOffice: distance },
      checkOut: null,
      breaks: [],
      breakMinutes: 0,
      extraBreakMinutes: 0,
      totalWorkingMinutes: 0,
      status: lateMinutes > 0 ? ATTENDANCE_STATUS.LATE : ATTENDANCE_STATUS.PRESENT,
      lateMinutes,
      overtimeMinutes: 0,
    });
    return sendSuccess(res, { message: `Checked in successfully.${VIRTUAL_NOTE}`, data: snapshot });
  }

  const employeeId = requireEmployee(req);
  const attendance = await attendanceService.performCheckIn(employeeId, req.body, { clientIp: req.ip, employee: req.user.employeeId, wfhSource: req.wfhSourceToday });
  sendSuccess(res, { message: 'Checked in successfully.', data: attendance });
});

export const resetVirtualAttendance = asyncHandler(async (req, res) => {
  if (
    !isVirtualTestUserEnabled() ||
    !req.user?.isVirtualTestUser ||
    (env.testUser.email && req.user?.email?.toLowerCase() !== env.testUser.email.toLowerCase())
  ) {
    throw ApiError.forbidden('Only available for virtual test user.');
  }
  resetVirtualAttendanceSnapshot();
  sendSuccess(res, { message: 'Virtual test attendance reset successfully.', data: null });
});

export const checkOut = asyncHandler(async (req, res) => {
  rejectSuperAdmin(req);

  if (req.user.isVirtualTestUser) {
    const officeSettings = await OfficeSettings.getSingleton();
    const existing = getVirtualAttendanceSnapshot();
    attendanceService.canCheckOut(existing);
    const coords = requireValidCoords(req);
    const distance = attendanceService.calculateDistance(coords, officeSettings);
    const now = new Date();
    const breakMinutes = attendanceService.totalCompletedBreakMinutes(existing);
    const totalWorkingMinutes = attendanceService.calculateWorkingMinutes(existing.checkIn.timestamp, now, breakMinutes);
    const overtimeMinutes = overtimeForRecord({ date: getStartOfDayUTC(now), checkOut: { timestamp: now } }, null, officeSettings) ?? 0;
    const status = attendanceService.deriveStatus(existing.lateMinutes, totalWorkingMinutes, officeSettings);
    const snapshot = setVirtualAttendanceSnapshot({
      ...existing,
      checkOut: { timestamp: now, latitude: coords.latitude, longitude: coords.longitude, distanceFromOffice: distance },
      breakMinutes,
      extraBreakMinutes: Math.max(0, breakMinutes - officeSettings.breakDurationMinutes),
      totalWorkingMinutes,
      overtimeMinutes,
      status,
    });
    return sendSuccess(res, { message: `Checked out successfully.${VIRTUAL_NOTE}`, data: snapshot });
  }

  const employeeId = requireEmployee(req);
  const attendance = await attendanceService.performCheckOut(employeeId, req.body, { clientIp: req.ip, employee: req.user.employeeId, wfhSource: req.wfhSourceToday, attendanceToday: req.attendanceToday });
  sendSuccess(res, { message: 'Checked out successfully.', data: attendance });
});

export const startBreak = asyncHandler(async (req, res) => {
  rejectSuperAdmin(req);

  if (req.user.isVirtualTestUser) {
    const existing = getVirtualAttendanceSnapshot();
    attendanceService.canStartBreak(existing);
    if (!Object.values(BREAK_TYPE).includes(req.body.type)) {
      throw ApiError.badRequest('Invalid break type.');
    }
    const now = new Date();
    const snapshot = setVirtualAttendanceSnapshot({
      ...existing,
      breaks: [...existing.breaks, { type: req.body.type, startTime: now, endTime: null, durationMinutes: 0 }],
    });
    return sendSuccess(res, { message: `Break started.${VIRTUAL_NOTE}`, data: snapshot });
  }

  const employeeId = requireEmployee(req);
  const attendance = await attendanceService.performStartBreak(employeeId, req.body.type);
  sendSuccess(res, { message: 'Break started.', data: attendance });
});

export const endBreak = asyncHandler(async (req, res) => {
  rejectSuperAdmin(req);

  if (req.user.isVirtualTestUser) {
    const existing = getVirtualAttendanceSnapshot();
    attendanceService.canEndBreak(existing);
    const activeBreak = attendanceService.getActiveBreak(existing);
    const now = new Date();
    const updatedBreaks = existing.breaks.map((b) =>
      b === activeBreak
        ? { ...b, endTime: now, durationMinutes: Math.max(0, Math.round((now.getTime() - new Date(b.startTime).getTime()) / 60000)) }
        : b
    );
    const snapshot = setVirtualAttendanceSnapshot({
      ...existing,
      breaks: updatedBreaks,
      breakMinutes: attendanceService.totalCompletedBreakMinutes({ breaks: updatedBreaks }),
    });
    return sendSuccess(res, { message: `Break ended.${VIRTUAL_NOTE}`, data: snapshot });
  }

  const employeeId = requireEmployee(req);
  const attendance = await attendanceService.performEndBreak(employeeId);
  sendSuccess(res, { message: 'Break ended.', data: attendance });
});

/**
 * Read-only pre-check for the Punch Station. Reveals only the active mode and
 * whether THIS request's source network is accepted — never the allowlist or
 * any IP address. The real enforcement still happens on check-in/check-out.
 */
export const getNetworkStatus = asyncHandler(async (req, res) => {
  const settings = await OfficeSettings.getSingleton();
  const mode = settings.attendanceVerificationMode;
  if (mode !== ATTENDANCE_VERIFICATION_MODE.WIFI) {
    return sendSuccess(res, { data: { mode } });
  }
  const allowlist = parseAllowlist(env.attendanceNetwork.allowedIps);
  sendSuccess(res, { data: { mode, configured: allowlist.ok, verified: isIpAllowed(req.ip, allowlist) } });
});

export const getMyAttendanceToday = asyncHandler(async (req, res) => {
  if (req.user.isVirtualTestUser) {
    const officeSettings = await OfficeSettings.getSingleton();
    return sendSuccess(res, { data: { attendance: getVirtualAttendanceSnapshot(), officeSettings } });
  }

  requireEmployee(req);
  sendSuccess(res, { data: await buildMyAttendanceToday(req.user) });
});

/**
 * GET /attendance/me/today's payload for a signed-in employee (also sent with
 * /auth/refresh?include=today so the app can enable Check-in after one request).
 */
export async function buildMyAttendanceToday(user) {
  const employeeId = user.employeeId._id;
  const [attendance, officeSettings, onsite] = await Promise.all([
    attendanceService.getTodayAttendance(employeeId),
    OfficeSettings.getSingleton(),
    approvedOnsiteFor(employeeId, getStartOfDayUTC()),
  ]);
  // Their own site's name and radius (if assigned), so the app requests GPS and
  // shows the right radius. Coordinates are not needed by the client.
  const own = attendanceService.assignedLocationRules(user.employeeId);
  const attendanceLocation = own ? { name: own.officeName, radiusMeters: own.attendanceRadius } : null;
  // This employee's own schedule (dashboard target, shift timing, overtime cutoff).
  const schedule = attendanceService.effectiveSchedule(user.employeeId, officeSettings);
  // Approved Onsite Work today (display + "request GPS"; check-in decides on its own).
  const onsiteToday = onsite ? { approved: true, workLocation: onsite.workLocation, reason: onsite.reason } : null;
  return { attendance, officeSettings, attendanceLocation, schedule, onsiteToday };
}

export const getMyAttendanceHistory = asyncHandler(async (req, res) => {
  const employeeId = requireEmployee(req);
  const { from, to, status, page = 1, limit = 31 } = req.query;

  const filter = { employeeId };
  if (from || to) {
    filter.date = {};
    if (from) filter.date.$gte = new Date(from);
    if (to) filter.date.$lte = new Date(to);
  }
  if (status) filter.status = status;

  const pageNum = Number(page) || 1;
  const limitNum = Number(limit) || 31;

  const [records, total] = await Promise.all([
    Attendance.find(filter)
      .sort({ date: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum),
    Attendance.countDocuments(filter),
  ]);

  // Display-only: minutes worked after 7:00 PM from the recorded check-out, the
  // same calculation as the Salary Report (null when there is no check-out). Not stored.
  // Overtime recalculated from the recorded check-out with the app's one rule
  // (stored values on older records used an earlier rule and are not shown).
  // overtimeAfter7Minutes is kept as an alias for older app versions.
  const officeSettings = await OfficeSettings.getSingleton();
  const data = records.map((r) => {
    const overtimeMinutes = overtimeForRecord(r, req.user.employeeId, officeSettings);
    return { ...r.toJSON(), overtimeMinutes, overtimeAfter7Minutes: overtimeMinutes };
  });
  sendSuccess(res, { data, meta: { total, page: pageNum, limit: limitNum } });
});

const PAGE_SIZES = [10, 20, 50];
const LIST_STATUSES = new Set(Object.values(ATTENDANCE_STATUS));

/**
 * The one filter for the admin attendance list, its totals and its export.
 * range: today | date (YYYY-MM-DD) | month (YYYY-MM) | all; legacy from/to still work.
 */
async function buildAttendanceFilter(q) {
  const filter = {};
  if (q.employeeId) {
    if (!mongoose.isValidObjectId(q.employeeId)) throw ApiError.badRequest('Invalid employee filter.');
    filter.employeeId = new mongoose.Types.ObjectId(String(q.employeeId));
  }
  if (q.status) {
    if (!LIST_STATUSES.has(q.status)) throw ApiError.badRequest('Invalid status filter.');
    filter.status = q.status;
  }
  // Records predating attendanceMode have no value and count as OFFICE.
  if (q.mode === ATTENDANCE_MODE.WFH) filter.attendanceMode = ATTENDANCE_MODE.WFH;
  if (q.mode === ATTENDANCE_MODE.ONSITE) filter.attendanceMode = ATTENDANCE_MODE.ONSITE;
  if (q.mode === ATTENDANCE_MODE.OFFICE) filter.attendanceMode = { $nin: [ATTENDANCE_MODE.WFH, ATTENDANCE_MODE.ONSITE] };

  const day = (k) => new Date(`${k}T00:00:00Z`);
  const isDay = (k) => /^\d{4}-\d{2}-\d{2}$/.test(k || '') && Number.isFinite(day(k).getTime());
  if (q.range === 'today') {
    filter.date = getStartOfDayUTC(new Date());
  } else if (q.range === 'date') {
    if (!isDay(q.date)) throw ApiError.badRequest('Please choose a valid date.');
    filter.date = day(q.date);
  } else if (q.range === 'month') {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(q.month || '');
    if (!m) throw ApiError.badRequest('Please choose a valid month.');
    filter.date = { $gte: new Date(Date.UTC(+m[1], +m[2] - 1, 1)), $lt: new Date(Date.UTC(+m[1], +m[2], 1)) };
  } else if (q.range !== 'all' && (q.from || q.to)) {
    filter.date = {};
    if (q.from) filter.date.$gte = new Date(q.from);
    if (q.to) filter.date.$lte = new Date(q.to);
  }
  // Current operational list: eligible employees only (no administrative accounts, no inactive).
  const eligible = (await eligibleEmployeeIds()).map(String);
  if (filter.employeeId) filter.employeeId = eligible.includes(String(filter.employeeId)) ? filter.employeeId : { $in: [] };
  else filter.employeeId = { $in: eligible.map((id) => new mongoose.Types.ObjectId(id)) };
  if (q.departmentId) {
    if (!mongoose.isValidObjectId(q.departmentId)) throw ApiError.badRequest('Invalid department filter.');
    const ids = await Employee.find({ departmentId: q.departmentId }).distinct('_id');
    const inDept = new Set(ids.map(String));
    filter.employeeId = filter.employeeId.$in ? { $in: filter.employeeId.$in.filter((i) => inDept.has(String(i))) } : inDept.has(String(filter.employeeId)) ? filter.employeeId : { $in: [] };
  }
  return filter;
}

const EMPLOYEE_POPULATE = { path: 'employeeId', select: 'firstName lastName employeeCode departmentId', populate: { path: 'departmentId', select: 'name' } };

export const listAttendance = asyncHandler(async (req, res) => {
  const filter = await buildAttendanceFilter(req.query);
  const limitNum = PAGE_SIZES.includes(Number(req.query.limit)) ? Number(req.query.limit) : 10;
  const pageNum = Math.max(1, Math.floor(Number(req.query.page) || 1));

  // Page, total and the status totals of ALL matching records, in parallel.
  const [records, total, byStatus, minutes] = await Promise.all([
    Attendance.find(filter).populate(EMPLOYEE_POPULATE).sort({ date: -1, _id: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum).lean(),
    Attendance.countDocuments(filter),
    Attendance.aggregate([{ $match: filter }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Attendance.aggregate([{ $match: filter }, { $group: { _id: null, worked: { $sum: '$totalWorkingMinutes' }, late: { $sum: '$lateMinutes' }, early: { $sum: { $ifNull: ['$earlyCheckoutMinutes', 0] } }, overtime: { $sum: '$overtimeMinutes' } } }]),
  ]);
  const summary = { total, byStatus: Object.fromEntries(byStatus.map((g) => [g._id, g.n])), workedMinutes: minutes[0]?.worked || 0, lateMinutes: minutes[0]?.late || 0, earlyCheckoutMinutes: minutes[0]?.early || 0, overtimeMinutes: minutes[0]?.overtime || 0 };
  // Each record says which clock its times are shown in (e.g. Dubai for the UAE office).
  const withZone = records.map((r) => ({ ...r, displayTimeZone: displayTimeZoneFor(r.employeeId) }));
  sendSuccess(res, { data: withZone, meta: { total, page: pageNum, limit: limitNum, pages: Math.max(1, Math.ceil(total / limitNum)), summary } });
});

const csvCell = (v) => {
  const t = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; // no spreadsheet formulas
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** GET /attendance/export — every matching record (same filter as the list), CSV. */
export const exportAttendance = asyncHandler(async (req, res) => {
  const filter = await buildAttendanceFilter(req.query);
  const records = await Attendance.find(filter).populate(EMPLOYEE_POPULATE).sort({ date: -1, _id: -1 }).limit(20000).lean();
  const time = (d, zone) => (d ? new Date(d).toLocaleTimeString('en-IN', { timeZone: zone || 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : '');
  const header = ['Date', 'Employee', 'Code', 'Department', 'Check in', 'Check out', 'Worked (min)', 'Late (min)', 'Early check-out (min)', 'Overtime (min)', 'Status', 'Mode'];
  const lines = records.map((r) => {
    const zone = displayTimeZoneFor(r.employeeId);
    return [new Date(r.date).toISOString().slice(0, 10), `${r.employeeId?.firstName || ''} ${r.employeeId?.lastName || ''}`.trim(), r.employeeId?.employeeCode || '', r.employeeId?.departmentId?.name || '', time(r.checkIn?.timestamp, zone), time(r.checkOut?.timestamp, zone), r.totalWorkingMinutes || 0, r.lateMinutes || 0, r.earlyCheckoutMinutes || 0, r.overtimeMinutes || 0, r.status, r.attendanceMode || 'OFFICE'].map(csvCell).join(',');
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="attendance.csv"');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(`\uFEFF${[header.join(','), ...lines].join('\n')}`);
});

export const getEmployeeAttendance = asyncHandler(async (req, res) => {
  const { employeeId } = req.params;
  const records = await Attendance.find({ employeeId }).sort({ date: -1 }).limit(90);
  const displayTimeZone = displayTimeZoneFor(employeeId);
  sendSuccess(res, { data: records.map((r) => ({ ...r.toObject(), displayTimeZone })), meta: { displayTimeZone } });
});
