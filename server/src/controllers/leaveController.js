import { Leave } from '../models/Leave.js';
import { eligibleEmployeeIds } from '../services/employeeEligibility.js';
import { Employee } from '../models/Employee.js';
import { User } from '../models/User.js';
import { ProfileDocument } from '../models/ProfileDocument.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import {
  leaveDaysFor,
  assertNoOverlap,
  assertLeaveAllowed,
  getLeaveSummary,
  withEmployeeLeaveLock,
} from '../services/leaveService.js';
import { notify } from '../services/notificationService.js';
import { recordAudit } from '../services/auditService.js';
import { VIRTUAL_EMPLOYEE_ID } from '../utils/virtualTestUser.js';
import { LEAVE_STATUS, LEAVE_DURATION, NOTIFICATION_TYPE, BACK_OFFICE_ROLES, ROLES, LEAVE_TYPE_LABEL } from '../utils/constants.js';

// "casual leave" / "sick leave" / "LoP" in notification sentences.
const typeInSentence = (t) => {
  const label = LEAVE_TYPE_LABEL[t] || `${t} leave`;
  return label === 'LoP' ? label : label.toLowerCase();
};

function requireEmployee(req) {
  const employeeId = req.user.employeeId?._id;
  if (!employeeId) {
    throw ApiError.forbidden('Only employees can perform this action.');
  }
  return employeeId;
}

export const createLeave = asyncHandler(async (req, res) => {
  const employeeId = requireEmployee(req);
  const { leaveType, startDate, endDate, reason, supportingDocumentId, duration } = req.body;
  const halfDaySession = duration === LEAVE_DURATION.HALF_DAY ? req.body.halfDaySession : null;

  // Virtual test account — simulate a submission without touching Leave,
  // LeaveBalance, notifications, or audit logs. leaveDaysFor is the
  // same real pure function real submissions use, so the day-count and
  // date-order validation behave identically; nothing else here persists.
  if (req.user.isVirtualTestUser) {
    const days = leaveDaysFor({ startDate, endDate, duration });
    const simulatedLeave = {
      _id: 'virtual-leave-request',
      employeeId: VIRTUAL_EMPLOYEE_ID,
      leaveType,
      startDate: new Date(startDate),
      endDate: new Date(endDate),
      days,
      duration,
      halfDaySession,
      reason,
      supportingDocumentId: null,
      status: LEAVE_STATUS.PENDING,
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    return sendSuccess(res, {
      statusCode: 201,
      message: 'Leave request submitted successfully. (Virtual test account — not saved.)',
      data: simulatedLeave,
    });
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const start = new Date(startDate);
  start.setHours(0, 0, 0, 0);

  if (start < today) {
    throw ApiError.badRequest('Leave request start date cannot be before today.');
  }

  // Always computed here — never taken from the request.
  const days = leaveDaysFor({ startDate, endDate, duration });

  if (supportingDocumentId) {
    const document = await ProfileDocument.findOne({ _id: supportingDocumentId, employeeId });
    if (!document) {
      throw ApiError.badRequest('The supporting document could not be found.');
    }
  }

  // Checks and insert run under the employee's lock so two simultaneous
  // requests can't both spend the same remaining balance or overlap.
  const leave = await withEmployeeLeaveLock(employeeId, async () => {
    await assertLeaveAllowed(req.user.employeeId, leaveType, startDate, days);
    await assertNoOverlap(employeeId, startDate, endDate, null, halfDaySession);
    return Leave.create({
      employeeId,
      leaveType,
      startDate,
      endDate,
      days,
      duration,
      halfDaySession,
      reason,
      supportingDocumentId: supportingDocumentId || null,
    });
  });

  const backOfficeUsers = await User.find({ role: { $in: BACK_OFFICE_ROLES }, status: 'ACTIVE' });
  await Promise.all(
    backOfficeUsers.map((u) =>
      notify({
        userId: u._id,
        type: NOTIFICATION_TYPE.LEAVE_SUBMITTED,
        title: 'New leave request',
        message: `${req.user.employeeId.firstName} ${req.user.employeeId.lastName} submitted a ${halfDaySession ? `half-day (${halfDaySession.toLowerCase()}) ` : ''}${typeInSentence(leaveType)} request.`,
        link: '/admin/leaves',
      })
    )
  );

  sendSuccess(res, { statusCode: 201, message: 'Leave request submitted successfully.', data: leave });
});

export const getMyLeaves = asyncHandler(async (req, res) => {
  const employeeId = requireEmployee(req);
  // Read-only for everyone (including the virtual test account, whose
  // reserved id simply matches no leaves) — nothing is created here.
  // The list and the balance summary are independent: read them in parallel.
  const [leaves, summary] = await Promise.all([
    req.user.isVirtualTestUser
      ? []
      : Leave.find({ employeeId })
          .populate('supportingDocumentId', 'documentType originalFileName mimeType')
          .sort({ createdAt: -1 }),
    getLeaveSummary(req.user.employeeId),
  ]);
  sendSuccess(res, { data: { leaves, summary } });
});

/** GET /leaves/balance/:employeeId — HR/Admin view of one employee's balances (the same calculation the employee sees). */
export const getEmployeeLeaveBalance = asyncHandler(async (req, res) => {
  const { employeeId } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(employeeId)) throw ApiError.badRequest('Invalid employee.');
  const employee = await Employee.findById(employeeId).select('firstName lastName joiningDate').lean();
  if (!employee) throw ApiError.notFound('Employee not found.');
  sendSuccess(res, { data: await getLeaveSummary(employee) });
});

export const listLeaves = asyncHandler(async (req, res) => {
  const { status, employeeId, page = 1, limit = 20 } = req.query;
  const filter = {};
  if (status) filter.status = status;
  // Leave management: eligible employees only (filtered on the server).
  const eligible = await eligibleEmployeeIds();
  filter.employeeId = employeeId ? (eligible.some((i) => String(i) === String(employeeId)) ? employeeId : { $in: [] }) : { $in: eligible };

  const pageNum = Number(page) || 1;
  const limitNum = Number(limit) || 20;

  const [leaves, total] = await Promise.all([
    Leave.find(filter)
      .populate('employeeId', 'firstName lastName employeeCode')
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum),
    Leave.countDocuments(filter),
  ]);

  // Additive field: the requester's account role, so reviewers can see HR / Admin
  // requests (which only a Super Admin may review — see assertCanReviewLeave).
  const employeeIds = [...new Set(leaves.map((l) => String(l.employeeId?._id || l.employeeId)).filter(Boolean))];
  const users = employeeIds.length ? await User.find({ employeeId: { $in: employeeIds } }).select('employeeId role').lean() : [];
  const roleByEmployee = new Map(users.map((u) => [String(u.employeeId), u.role]));
  const data = leaves.map((l) => ({ ...l.toObject(), requesterRole: roleByEmployee.get(String(l.employeeId?._id || l.employeeId)) || null }));

  sendSuccess(res, { data, meta: { total, page: pageNum, limit: limitNum } });
});

/**
 * Who may approve or reject a leave request (server-enforced):
 *  - nobody reviews their own leave request;
 *  - a request from an HR / Admin (back-office) user is reviewed only by a Super Admin.
 * Every other request keeps the existing rule (any back-office user, via requireRole).
 */
export async function assertCanReviewLeave(reviewer, leave) {
  const leaveEmployeeId = String(leave.employeeId?._id || leave.employeeId);
  const ownEmployeeId = reviewer.employeeId?._id || reviewer.employeeId;
  if (ownEmployeeId && String(ownEmployeeId) === leaveEmployeeId) {
    throw ApiError.forbidden('You cannot approve or reject your own leave request. A Super Admin must review it.');
  }
  if (reviewer.role !== ROLES.SUPER_ADMIN) {
    const requester = await User.findOne({ employeeId: leaveEmployeeId }).select('role').lean();
    if (requester && BACK_OFFICE_ROLES.includes(requester.role)) {
      throw ApiError.forbidden('Leave requests from HR / Admin users can only be reviewed by a Super Admin.');
    }
  }
}

// Atomic PENDING -> next status: of several retried/concurrent review calls,
// exactly one succeeds; the rest see a non-pending request.
async function transitionPending(req, nextStatus, verb) {
  const leave = await Leave.findOneAndUpdate(
    { _id: req.params.id, status: LEAVE_STATUS.PENDING },
    { $set: { status: nextStatus, reviewedBy: req.user._id, reviewedAt: new Date(), reviewNote: req.body.reviewNote || '' } },
    { new: true }
  ).populate('employeeId');
  if (!leave) throw ApiError.badRequest(`Only pending leave requests can be ${verb}.`);
  return leave;
}

export const approveLeave = asyncHandler(async (req, res) => {
  const existing = await Leave.findById(req.params.id).populate('employeeId');
  if (!existing) throw ApiError.notFound('Leave request not found.');
  if (existing.status !== LEAVE_STATUS.PENDING) {
    throw ApiError.badRequest('Only pending leave requests can be approved.');
  }
  await assertCanReviewLeave(req.user, existing);

  // Balance check + status change under the employee's lock, so two approvals
  // can't both spend the same remaining Casual Leave.
  const leave = await withEmployeeLeaveLock(existing.employeeId._id, async () => {
    await assertLeaveAllowed(existing.employeeId, existing.leaveType, existing.startDate, existing.days, existing._id, { approving: true });
    return transitionPending(req, LEAVE_STATUS.APPROVED, 'approved');
  });

  const employeeUser = await User.findOne({ employeeId: leave.employeeId._id });
  if (employeeUser) {
    await notify({
      userId: employeeUser._id,
      type: NOTIFICATION_TYPE.LEAVE_APPROVED,
      title: 'Leave approved',
      message: `Your ${typeInSentence(leave.leaveType)} request has been approved.`,
      link: '/leave',
    });
  }

  await recordAudit({
    actorId: req.user._id,
    action: 'LEAVE_APPROVED',
    targetType: 'Leave',
    targetId: leave._id,
    description: `Approved leave for ${leave.employeeId.firstName} ${leave.employeeId.lastName}`,
  });

  sendSuccess(res, { message: 'Leave approved successfully.', data: leave });
});

export const rejectLeave = asyncHandler(async (req, res) => {
  const existing = await Leave.findById(req.params.id);
  if (!existing) throw ApiError.notFound('Leave request not found.');
  await assertCanReviewLeave(req.user, existing);
  const leave = await transitionPending(req, LEAVE_STATUS.REJECTED, 'rejected');

  const employeeUser = await User.findOne({ employeeId: leave.employeeId._id });
  if (employeeUser) {
    await notify({
      userId: employeeUser._id,
      type: NOTIFICATION_TYPE.LEAVE_REJECTED,
      title: 'Leave rejected',
      message: `Your ${typeInSentence(leave.leaveType)} request has been rejected.`,
      link: '/leave',
    });
  }

  await recordAudit({
    actorId: req.user._id,
    action: 'LEAVE_REJECTED',
    targetType: 'Leave',
    targetId: leave._id,
    description: `Rejected leave for ${leave.employeeId.firstName} ${leave.employeeId.lastName}`,
  });

  sendSuccess(res, { message: 'Leave rejected.', data: leave });
});

export const cancelLeave = asyncHandler(async (req, res) => {
  const employeeId = requireEmployee(req);
  const leave = await Leave.findOne({ _id: req.params.id, employeeId });
  if (!leave) throw ApiError.notFound('Leave request not found.');
  if (![LEAVE_STATUS.PENDING, LEAVE_STATUS.APPROVED].includes(leave.status)) {
    throw ApiError.badRequest('This leave request cannot be cancelled.');
  }
  leave.status = LEAVE_STATUS.CANCELLED;
  await leave.save();
  sendSuccess(res, { message: 'Leave cancelled.', data: leave });
});
