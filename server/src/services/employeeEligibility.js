// The ONE definition of "an employee for normal HRMS operations" (dashboards, attendance,
// reports, payroll, payslips, leave, tasks and every employee picker):
//   - the employee profile is ACTIVE, and
//   - its login account exists, is ACTIVE, and is not an administrative-only account
//     (SUPER_ADMIN). HR (ADMIN) staff are employees and stay eligible.
// Inactive / resigned employees stay in Employees Management and in their own history,
// but never in current operational lists, counts or new payroll.
import mongoose from 'mongoose';
import { Employee } from '../models/Employee.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { ROLES } from '../utils/constants.js';

export const ADMINISTRATIVE_ROLES = Object.freeze([ROLES.SUPER_ADMIN]);

/** User ids of administrative-only accounts (never treated as employees). */
export function administrativeUserIds() {
  return User.distinct('_id', { role: { $in: ADMINISTRATIVE_ROLES } });
}

/** Mongo filter on Employee for eligible employees (one small query on users). */
export async function eligibleEmployeeFilter() {
  const userIds = await User.distinct('_id', { status: 'ACTIVE', role: { $nin: ADMINISTRATIVE_ROLES } });
  return { status: 'ACTIVE', userId: { $in: userIds } };
}

/** Ids of eligible employees. */
export async function eligibleEmployeeIds() {
  return Employee.distinct('_id', await eligibleEmployeeFilter());
}

/** Why an employee is not eligible, or null when it is. */
export async function ineligibilityReason(employeeId) {
  if (!mongoose.isValidObjectId(employeeId)) return 'Employee not found.';
  const employee = await Employee.findById(employeeId).select('status userId firstName lastName').lean();
  if (!employee) return 'Employee not found.';
  const user = employee.userId ? await User.findById(employee.userId).select('role status').lean() : null;
  const name = `${employee.firstName || ''} ${employee.lastName || ''}`.trim();
  if (user && ADMINISTRATIVE_ROLES.includes(user.role)) return `${name} is an administrative account, not an employee.`;
  if (employee.status !== 'ACTIVE' || !user || user.status !== 'ACTIVE') return `${name} is not an active employee.`;
  return null;
}

/** Throws 400 unless the employee is eligible for new operations (payroll, payslips, tasks…). */
export async function assertEligibleEmployee(employeeId) {
  const reason = await ineligibilityReason(employeeId);
  if (reason) throw ApiError.badRequest(reason);
}
