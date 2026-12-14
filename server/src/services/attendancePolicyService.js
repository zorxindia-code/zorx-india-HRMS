// The one place that classifies a working day from its check-in and check-out times
// (IST, minute precision). Check-in/check-out store its result on the attendance record,
// and every dashboard, report, export and payroll screen reads those stored values — so
// they can never disagree.
//
// Effective-dated and INACTIVE until approved: OfficeSettings.attendancePolicy.enabled
// plus an effectiveFrom date. Days before that date (and every day while it is off) keep
// the original rule (late minutes after the grace period; half day when worked time is
// under the half-day threshold). Nothing is ever recalculated retroactively.
import { ATTENDANCE_STATUS } from '../utils/constants.js';
import { minutesSinceMidnight, parseTimeToMinutes } from '../utils/dateUtils.js';

export const POLICY_VERSION = '2026-12-v1';

/** Defaults proposed for approval (company rules of Dec 2026). Every value is a setting. */
export const DEFAULT_ATTENDANCE_POLICY = Object.freeze({
  enabled: false,
  effectiveFrom: null, // Date (IST day key, UTC midnight). Required to activate.
  onTimeUntil: '09:35', // check-in at or before: normal arrival
  lateUntil: '11:00', // 09:36–11:00: LATE
  halfDayArrivalUntil: '13:30', // 11:01–13:30: HALF_DAY. Later: original rule (pending decision)
  halfDayCheckoutBefore: '17:00', // check-out before this: HALF_DAY
  // Check-out at exactly 17:00 (pending decision): 'HALF_DAY' or 'EARLY_CHECKOUT'.
  boundaryAtHalfDayCheckout: 'EARLY_CHECKOUT',
  // Late minutes measured from: 'GRACE_END' (after 09:35, today's behaviour) or 'START' (09:30).
  lateCountFrom: 'GRACE_END',
});

export const ARRIVAL = Object.freeze({ ON_TIME: 'ON_TIME', LATE: 'LATE', HALF_DAY: 'HALF_DAY', AFTER_CUTOFF: 'AFTER_CUTOFF' });
export const CHECKOUT = Object.freeze({ NORMAL: 'NORMAL', EARLY: 'EARLY_CHECKOUT', HALF_DAY: 'HALF_DAY' });

const toPolicy = (settings) => ({ ...DEFAULT_ATTENDANCE_POLICY, ...(settings?.attendancePolicy?.toObject?.() ?? settings?.attendancePolicy ?? {}) });

/** The approved policy if it applies to this attendance day (day key = UTC midnight of the IST date), else null. */
export function activePolicyFor(officeSettings, dateKey) {
  const p = toPolicy(officeSettings);
  if (!p.enabled || !p.effectiveFrom || !dateKey) return null;
  return new Date(dateKey).getTime() >= new Date(p.effectiveFrom).getTime() ? p : null;
}

/**
 * Employee-specific scheduled check-out for a day: the override in force on that date
 * (Employee.checkoutOverrides, effective-dated), else the employee's working end time,
 * else the office's. Returns { time: 'HH:mm', source: 'override' | 'employee' | 'office', note }.
 * Overtime never reads this: it has its own rule (overtimeService).
 */
export function scheduledCheckoutFor(employee, officeSettings, dateKey) {
  const t = dateKey ? new Date(dateKey).getTime() : Date.now();
  const override = (employee?.checkoutOverrides || [])
    .filter((o) => o?.time && new Date(o.effectiveFrom).getTime() <= t && (!o.effectiveTo || new Date(o.effectiveTo).getTime() >= t))
    .sort((a, b) => new Date(b.effectiveFrom) - new Date(a.effectiveFrom))[0];
  if (override) return { time: override.time, source: 'override', note: override.note || '' };
  if (employee?.workingEndTime) return { time: employee.workingEndTime, source: 'employee', note: '' };
  return { time: officeSettings.workingEndTime, source: 'office', note: '' };
}

/** Arrival class and late minutes for a check-in minute-of-day under policy p. */
export function classifyArrival(checkInMin, p, workingStartTime) {
  const onTime = parseTimeToMinutes(p.onTimeUntil);
  const late = parseTimeToMinutes(p.lateUntil);
  const halfDay = parseTimeToMinutes(p.halfDayArrivalUntil);
  const from = p.lateCountFrom === 'START' ? parseTimeToMinutes(workingStartTime) : onTime;
  const lateMinutes = checkInMin > onTime ? Math.max(0, checkInMin - from) : 0;
  let arrival = ARRIVAL.ON_TIME;
  if (checkInMin > halfDay) arrival = ARRIVAL.AFTER_CUTOFF;
  else if (checkInMin > late) arrival = ARRIVAL.HALF_DAY;
  else if (checkInMin > onTime) arrival = ARRIVAL.LATE;
  return { arrival, lateMinutes };
}

/** Check-out class and early-checkout minutes for a check-out minute-of-day. */
export function classifyCheckout(checkOutMin, p, scheduledCheckoutTime) {
  const halfDayBefore = parseTimeToMinutes(p.halfDayCheckoutBefore);
  const scheduled = parseTimeToMinutes(scheduledCheckoutTime);
  const earlyCheckoutMinutes = Math.max(0, scheduled - checkOutMin);
  if (checkOutMin < halfDayBefore) return { checkout: CHECKOUT.HALF_DAY, earlyCheckoutMinutes };
  if (checkOutMin === halfDayBefore && p.boundaryAtHalfDayCheckout === 'HALF_DAY') return { checkout: CHECKOUT.HALF_DAY, earlyCheckoutMinutes };
  if (checkOutMin >= scheduled) return { checkout: CHECKOUT.NORMAL, earlyCheckoutMinutes: 0 };
  return { checkout: CHECKOUT.EARLY, earlyCheckoutMinutes };
}

/**
 * Day status from the two classes. Half day beats late; a normal check-out never erases
 * a late or half-day arrival; an early check-out makes an on-time day LATE.
 * AFTER_CUTOFF arrivals keep the original rule (legacyStatus) until that case is decided.
 */
export function combineStatus({ arrival, checkout, legacyStatus }) {
  if (arrival === ARRIVAL.AFTER_CUTOFF) return legacyStatus || ATTENDANCE_STATUS.HALF_DAY;
  if (arrival === ARRIVAL.HALF_DAY || checkout === CHECKOUT.HALF_DAY) return ATTENDANCE_STATUS.HALF_DAY;
  if (arrival === ARRIVAL.LATE || checkout === CHECKOUT.EARLY) return ATTENDANCE_STATUS.LATE;
  return ATTENDANCE_STATUS.PRESENT;
}

/** Fields stored at check-in under policy p. */
export function checkInFields(checkInAt, p, officeSettings, workingStartTime) {
  const { arrival, lateMinutes } = classifyArrival(minutesSinceMidnight(checkInAt, officeSettings.timezone), p, workingStartTime);
  // AFTER_CUTOFF keeps the original check-in rule (LATE) until that case is decided.
  const status = arrival === ARRIVAL.ON_TIME ? ATTENDANCE_STATUS.PRESENT : arrival === ARRIVAL.HALF_DAY ? ATTENDANCE_STATUS.HALF_DAY : ATTENDANCE_STATUS.LATE;
  return { lateMinutes, status, arrivalClass: arrival, lateArrival: arrival !== ARRIVAL.ON_TIME, policyVersion: POLICY_VERSION };
}

/** Fields stored at check-out under policy p (legacyStatus = what the original rule says). */
export function checkOutFields(existing, checkOutAt, p, officeSettings, scheduled, legacyStatus) {
  const { checkout, earlyCheckoutMinutes } = classifyCheckout(minutesSinceMidnight(checkOutAt, officeSettings.timezone), p, scheduled.time);
  const arrival = existing.arrivalClass || ARRIVAL.ON_TIME;
  return {
    status: combineStatus({ arrival, checkout, legacyStatus }),
    checkoutClass: checkout,
    earlyCheckout: checkout !== CHECKOUT.NORMAL,
    earlyCheckoutMinutes,
    scheduledCheckout: scheduled.time,
    scheduledCheckoutSource: scheduled.source,
    policyVersion: POLICY_VERSION,
  };
}

/** 155 → "2h 35m"; 0 → "0m". */
export function formatDuration(minutes) {
  const m = Math.max(0, Math.round(Number(minutes) || 0));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}
