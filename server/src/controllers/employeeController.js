import { getStartOfDayUTC } from '../utils/dateUtils.js';
import { eligibleEmployeeFilter, assertEligibleEmployee } from '../services/employeeEligibility.js';
import { OfficeSettings } from '../models/OfficeSettings.js';
import mongoose from 'mongoose';
import { revokeAllSessions } from '../services/authSessionService.js';
import { Employee } from '../models/Employee.js';
import { User } from '../models/User.js';
import { Attendance } from '../models/Attendance.js';
import { Task } from '../models/Task.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { recordAudit } from '../services/auditService.js';
import { notify } from '../services/notificationService.js';
import { profilePicturePublicPath, deleteProfilePicture, saveProfilePictureLocally, assertContentMatchesType } from '../services/fileStorageService.js';
import { isCloudinaryEnabled, isCloudinaryRequiredButMissing, uploadImageBuffer, ownedPublicIdFromUrl, destroyImage } from '../services/cloudinaryService.js';
import { env } from '../config/env.js';
import { TASK_STATUS, ATTENDANCE_STATUS, USER_STATUS, NOTIFICATION_TYPE } from '../utils/constants.js';

export async function generateEmployeeCode() {
  const count = await Employee.countDocuments();
  const next = count + 1;
  return `ZX${String(next).padStart(4, '0')}`;
}

export function isUnassignedCode(code) {
  if (code === undefined || code === null) return true;
  const str = String(code).trim().toLowerCase();
  return (
    str === '' ||
    str === '0' ||
    str === 'null' ||
    str === 'undefined' ||
    str === 'none' ||
    str === 'nil' ||
    str === 'nill' ||
    str === 'na' ||
    str === 'n/a' ||
    str === '—' ||
    str === '-' ||
    str === 'unassigned'
  );
}

export const createEmployee = asyncHandler(async (req, res) => {
  const { email, password, role, employeeCode, ...employeeFields } = req.body;

  const existingUser = await User.findOne({ email: email.toLowerCase() });
  if (existingUser) {
    throw ApiError.conflict('A user with this email already exists.');
  }

  const passwordHash = await User.hashPassword(password || 'Password');
  const codeToUse = isUnassignedCode(employeeCode) ? '' : String(employeeCode).trim();

  if (codeToUse) {
    const existingCode = await Employee.findOne({ employeeCode: codeToUse });
    if (existingCode) {
      throw ApiError.conflict(`Employee ID ${codeToUse} is already assigned to another employee.`);
    }
  }

  const user = await User.create({ email: email.toLowerCase(), passwordHash, role: role || 'EMPLOYEE' });

  const employee = await Employee.create({
    ...employeeFields,
    userId: user._id,
    employeeCode: codeToUse,
  });

  user.employeeId = employee._id;
  await user.save();

  await recordAudit({
    actorId: req.user._id,
    action: 'EMPLOYEE_CREATED',
    targetType: 'Employee',
    targetId: employee._id,
    description: `Created employee ${employee.firstName} ${employee.lastName}`,
  });

  sendSuccess(res, { statusCode: 201, message: 'Employee created successfully.', data: employee });
});

export const listEmployees = asyncHandler(async (req, res) => {
  const { search = '', departmentId, status, authStatus, page = 1, limit = 20 } = req.query;

  // Exclude SUPER_ADMIN users from the employee directory. The account-status lookup (when
  // filtered) runs alongside it: one database round trip instead of two.
  // One query gives both the Super Admins (excluded) and the accounts that are not active
  // (deactivated, suspended, pending…), which sort after the active employees.
  const [specialUsers, matchingUsers] = await Promise.all([
    User.find({ $or: [{ role: 'SUPER_ADMIN' }, { status: { $ne: USER_STATUS.ACTIVE } }] }).select('_id role status').lean(),
    authStatus ? User.find({ status: authStatus }).select('_id') : null,
  ]);
  const superAdminUserIds = specialUsers.filter((u) => u.role === 'SUPER_ADMIN').map((u) => u._id);
  const inactiveUserIds = specialUsers.filter((u) => u.status !== USER_STATUS.ACTIVE).map((u) => u._id);

  const filter = {
    userId: { $nin: superAdminUserIds },
  };
  if (status) filter.status = status;
  // Pickers (payroll, payslips, attendance, reports, tasks…): eligible employees only,
  // decided on the server (services/employeeEligibility.js).
  if (req.query.eligible === 'true') Object.assign(filter, await eligibleEmployeeFilter());
  if (departmentId) filter.departmentId = departmentId;
  if (authStatus) {
    filter.userId = { $in: matchingUsers.map((u) => u._id), $nin: superAdminUserIds };
  }
  if (search) {
    filter.$and = [
      { userId: filter.userId },
      {
        $or: [
          { firstName: { $regex: search, $options: 'i' } },
          { lastName: { $regex: search, $options: 'i' } },
          { employeeCode: { $regex: search, $options: 'i' } },
          { designation: { $regex: search, $options: 'i' } },
        ],
      },
    ];
    delete filter.userId;
  }

  const pageNum = Number(page) || 1;
  const limitNum = Number(limit) || 20;

  // Order of the whole list (decided before paging, so it holds across pages):
  // active employees A–Z, then inactive / deactivated / resigned employees A–Z.
  // "Inactive" = the employment status or the sign-in account is not active.
  // Case-insensitive names (collation), with _id as a stable tie-breaker.
  const activeFilter = { $and: [filter, { status: 'ACTIVE' }, { userId: { $nin: inactiveUserIds } }] };
  const inactiveFilter = { $and: [filter, { $or: [{ status: { $ne: 'ACTIVE' } }, { userId: { $in: inactiveUserIds } }] }] };
  const NAME_ORDER = { firstName: 1, lastName: 1, _id: 1 };
  const NAME_COLLATION = { locale: 'en', strength: 2 };
  const pageOf = (query, skip, limit) =>
    Employee.find(query)
      .collation(NAME_COLLATION)
      .sort(NAME_ORDER)
      .skip(skip)
      .limit(limit)
      .populate('departmentId', 'name')
      .populate('managerId', 'firstName lastName')
      .populate('userId', 'email status role mustChangePassword');

  const skip = (pageNum - 1) * limitNum;
  // Counts and the active part of this page together (one round trip); inactive employees
  // are read only when the page reaches past the last active one.
  const [total, activeTotal, activePart] = await Promise.all([
    Employee.countDocuments(filter),
    Employee.countDocuments(activeFilter),
    pageOf(activeFilter, skip, limitNum),
  ]);
  const inactiveOnPage = limitNum - activePart.length;
  const inactivePart = inactiveOnPage > 0 && total > activeTotal ? await pageOf(inactiveFilter, Math.max(0, skip - activeTotal), inactiveOnPage) : [];
  const employees = [...activePart, ...inactivePart];

  sendSuccess(res, {
    data: employees,
    meta: { total, page: pageNum, limit: limitNum, pages: Math.ceil(total / limitNum) },
  });
});

export const getEmployeeById = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id)
    .populate('departmentId', 'name')
    .populate('managerId', 'firstName lastName')
    .populate('userId', 'email status role');
  if (!employee) throw ApiError.notFound('Employee not found.');

  const [presentCount, lateCount, absentCount, leaveCount, tasksCompleted, tasksPending] = await Promise.all([
    Attendance.countDocuments({ employeeId: employee._id, status: ATTENDANCE_STATUS.PRESENT }),
    Attendance.countDocuments({ employeeId: employee._id, status: ATTENDANCE_STATUS.LATE }),
    Attendance.countDocuments({ employeeId: employee._id, status: ATTENDANCE_STATUS.ABSENT }),
    Attendance.countDocuments({ employeeId: employee._id, status: ATTENDANCE_STATUS.LEAVE }),
    Task.countDocuments({ assignedTo: employee._id, status: TASK_STATUS.COMPLETED }),
    Task.countDocuments({ assignedTo: employee._id, status: { $in: [TASK_STATUS.TODO, TASK_STATUS.IN_PROGRESS, TASK_STATUS.IN_REVIEW] } }),
  ]);

  sendSuccess(res, {
    data: {
      employee,
      stats: { presentCount, lateCount, absentCount, leaveCount, tasksCompleted, tasksPending },
    },
  });
});

export const updateEmployee = asyncHandler(async (req, res) => {
  const { email, ...employeeUpdates } = req.body;

  const targetEmployee = await Employee.findById(req.params.id);
  if (!targetEmployee) throw ApiError.notFound('Employee not found.');

  if (email) {
    const normalizedEmail = email.toLowerCase().trim();
    const existingUser = await User.findOne({
      email: normalizedEmail,
      _id: { $ne: targetEmployee.userId },
    });
    if (existingUser) {
      throw ApiError.conflict('A user with this email address already exists.');
    }
    await User.findByIdAndUpdate(targetEmployee.userId, { email: normalizedEmail });
  }

  if (employeeUpdates.employeeCode !== undefined) {
    if (isUnassignedCode(employeeUpdates.employeeCode)) {
      employeeUpdates.employeeCode = '';
    } else {
      const code = String(employeeUpdates.employeeCode).trim();
      employeeUpdates.employeeCode = code;
      const existing = await Employee.findOne({
        employeeCode: code,
        _id: { $ne: req.params.id },
      });
      if (existing) {
        throw ApiError.conflict(`Employee ID ${code} is already assigned to another employee.`);
      }
    }
  }

  const employee = await Employee.findByIdAndUpdate(req.params.id, employeeUpdates, { new: true, runValidators: true })
    .populate('departmentId', 'name')
    .populate('managerId', 'firstName lastName')
    .populate('userId', 'email status role');

  await recordAudit({
    actorId: req.user._id,
    action: 'EMPLOYEE_UPDATED',
    targetType: 'Employee',
    targetId: employee._id,
    description: `Updated employee ${employee.firstName} ${employee.lastName} (${employee.employeeCode})`,
  });

  sendSuccess(res, { message: 'Employee updated successfully.', data: employee });
});

export const uploadProfilePicture = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw ApiError.badRequest('No image was uploaded.');
  }
  // The bytes must really be a JPG / PNG / WEBP, whatever the browser claimed.
  assertContentMatchesType(req.file);

  const employee = mongoose.isValidObjectId(req.params.id) ? await Employee.findById(req.params.id) : null;
  if (!employee) {
    throw ApiError.notFound('Employee not found.');
  }

  const previousImage = employee.profileImage ?? null;
  if (isCloudinaryRequiredButMissing()) {
    // Never store on the server's disk where Cloudinary is expected (Render's disk is
    // wiped on every restart and deploy) — refuse clearly instead.
    console.error(`[cloudinary] profile picture upload refused: ${env.cloudinary.problem}`);
    throw new ApiError(503, 'Profile picture storage is not configured. Please contact HR/Admin.');
  }

  let newImage;
  let discardNew = async () => {};
  if (isCloudinaryEnabled()) {
    // Straight from memory to Cloudinary (resized and compressed there); nothing touches a disk.
    let uploaded;
    try {
      uploaded = await uploadImageBuffer(req.file.buffer, { subfolder: 'profile-pictures', mimeType: req.file.mimetype });
    } catch (err) {
      console.error(`[cloudinary] profile picture upload failed: ${err.message}`);
      throw new ApiError(502, 'Could not store the image right now. Please try again.');
    }
    newImage = uploaded.url;
    discardNew = () => destroyImage(uploaded.publicId);
  } else {
    // Local development without Cloudinary only (production refuses above).
    const fileName = await saveProfilePictureLocally(req.file);
    const rawProtocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.get('host');
    const scheme = (rawProtocol === 'http' && !host.includes('localhost')) ? 'https' : rawProtocol;
    newImage = `${scheme}://${host}${profilePicturePublicPath(fileName)}`;
    discardNew = async () => deleteProfilePicture(fileName);
  }

  // Swap only if this employee's record still has the picture we read: two uploads at
  // once can never leave an image that no record points at (the loser's is removed),
  // and the update is scoped to this one employee.
  let updated;
  try {
    updated = await Employee.findOneAndUpdate({ _id: employee._id, profileImage: previousImage }, { $set: { profileImage: newImage } }, { new: true });
  } catch (err) {
    await discardNew();
    throw err;
  }
  if (!updated) {
    await discardNew();
    throw ApiError.conflict('The profile picture was just changed. Please try again.');
  }

  // Only remove the old image if it was one of our own uploads (never a static
  // seed-data asset from the frontend's public/ folder or someone else's URL).
  // Also never one still used by another employee (records from before profileImage was
  // locked to this endpoint could share a URL).
  const previousPublicId = ownedPublicIdFromUrl(previousImage);
  const sharedElsewhere = previousImage ? await Employee.exists({ _id: { $ne: employee._id }, profileImage: previousImage }) : null;
  if (sharedElsewhere) {
    // keep it: another employee's picture
  } else if (previousPublicId) {
    await destroyImage(previousPublicId);
  } else if (previousImage && previousImage.includes('/uploads/profile-pictures/')) {
    deleteProfilePicture(previousImage.split('/uploads/profile-pictures/').pop());
  }

  await recordAudit({
    actorId: req.user._id,
    action: 'EMPLOYEE_PROFILE_PICTURE_UPDATED',
    targetType: 'Employee',
    targetId: employee._id,
    description: `Updated profile picture for ${employee.firstName} ${employee.lastName}`,
  });

  sendSuccess(res, { message: 'Profile picture uploaded successfully.', data: updated });
});

export const updateEmployeeStatus = asyncHandler(async (req, res) => {
  const { status, reason } = req.body;
  const update = status === 'ACTIVE' ? { status, $unset: { inactiveReason: 1, inactiveSince: 1 } } : { status, inactiveReason: reason || null, inactiveSince: new Date() };
  const employee = await Employee.findByIdAndUpdate(req.params.id, update, { new: true });
  if (!employee) throw ApiError.notFound('Employee not found.');

  const account = await User.findOneAndUpdate({ employeeId: employee._id }, { status: status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE' });
  // A deactivated employee is signed out of every device (each request also re-checks the status).
  if (status !== 'ACTIVE' && account) await revokeAllSessions(account._id, 'deactivated');

  await recordAudit({
    actorId: req.user._id,
    action: status === 'ACTIVE' ? 'EMPLOYEE_REACTIVATED' : 'EMPLOYEE_DEACTIVATED',
    targetType: 'Employee',
    targetId: employee._id,
    description: `${status === 'ACTIVE' ? 'Reactivated' : 'Deactivated'} employee ${employee.firstName} ${employee.lastName}${status !== 'ACTIVE' && reason ? ` (reason: ${reason.toLowerCase()})` : ''}`,
  });

  sendSuccess(res, { message: `Employee ${status === 'ACTIVE' ? 'reactivated' : 'deactivated'} successfully.`, data: employee });
});

export const approveUserAccount = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('Employee not found.');

  const user = await User.findOne({ employeeId: employee._id });
  if (!user) throw ApiError.notFound('Account not found for this employee.');
  if (user.status !== USER_STATUS.PENDING_APPROVAL) {
    throw ApiError.badRequest('Only accounts pending approval can be approved.');
  }
  if (user._id.equals(req.user._id)) {
    throw ApiError.forbidden('You cannot approve your own account.');
  }

  user.status = USER_STATUS.ACTIVE;
  await user.save();

  await notify({
    userId: user._id,
    type: NOTIFICATION_TYPE.ACCOUNT_APPROVED,
    title: 'Account approved',
    message: 'Your account has been approved. You can now log in.',
    link: '/login',
  });

  await recordAudit({
    actorId: req.user._id,
    action: 'ACCOUNT_APPROVED',
    targetType: 'User',
    targetId: user._id,
    description: `Approved account for ${employee.firstName} ${employee.lastName}`,
  });

  sendSuccess(res, { message: 'Account approved successfully.', data: { employeeId: employee._id, status: user.status } });
});

export const rejectUserAccount = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('Employee not found.');

  const user = await User.findOne({ employeeId: employee._id });
  if (!user) throw ApiError.notFound('Account not found for this employee.');
  if (user.status !== USER_STATUS.PENDING_APPROVAL) {
    throw ApiError.badRequest('Only accounts pending approval can be rejected.');
  }
  if (user._id.equals(req.user._id)) {
    throw ApiError.forbidden('You cannot reject your own account.');
  }

  user.status = USER_STATUS.REJECTED;
  await user.save();

  await notify({
    userId: user._id,
    type: NOTIFICATION_TYPE.ACCOUNT_REJECTED,
    title: 'Account not approved',
    message: 'Your account registration has not been approved. Please contact HR/Admin.',
    link: '/login',
  });

  await recordAudit({
    actorId: req.user._id,
    action: 'ACCOUNT_REJECTED',
    targetType: 'User',
    targetId: user._id,
    description: `Rejected account for ${employee.firstName} ${employee.lastName}`,
  });

  sendSuccess(res, { message: 'Account rejected.', data: { employeeId: employee._id, status: user.status } });
});

export const getMyProfile = asyncHandler(async (req, res) => {
  // Virtual test account — req.user.employeeId is already the complete,
  // in-memory virtual profile (see utils/virtualTestUser.js); never queried
  // from MongoDB, since no such Employee document exists.
  if (req.user.isVirtualTestUser) {
    return sendSuccess(res, { data: req.user.employeeId });
  }

  let employee = null;
  const empId = req.user.employeeId?._id || req.user.employeeId;
  if (empId) {
    employee = await Employee.findById(empId)
      .populate('departmentId', 'name')
      .populate('managerId', 'firstName lastName');
  }
  if (!employee) {
    employee = await Employee.findOne({ $or: [{ userId: req.user._id }, { email: req.user.email }] })
      .populate('departmentId', 'name')
      .populate('managerId', 'firstName lastName');
  }

  if (!employee) {
    const nameParts = (req.user.name || '').trim().split(/\s+/);
    const firstName = nameParts[0] || req.user.email.split('@')[0];
    const lastName = nameParts.slice(1).join(' ') || '.';
    employee = {
      _id: req.user._id,
      userId: req.user._id,
      firstName,
      lastName,
      email: req.user.email,
      role: req.user.role,
      status: req.user.status,
      employeeCode: 'N/A',
      designation: req.user.role === 'SUPER_ADMIN' ? 'Super Administrator' : req.user.role === 'ADMIN' ? 'Administrator' : req.user.role,
      departmentId: null,
      employmentType: 'FULL_TIME',
      joiningDate: req.user.createdAt,
    };
  }

  sendSuccess(res, { data: employee });
});

export const updateMyProfile = asyncHandler(async (req, res) => {
  // Virtual test account — simulate a successful save without writing to
  // MongoDB. Merge the submitted fields onto the in-memory virtual profile
  // shape so the UI reflects the edit for the rest of this session, exactly
  // like a real save would, with nothing persisted.
  if (req.user.isVirtualTestUser) {
    return sendSuccess(res, {
      message: 'Profile updated successfully. (Virtual test account — not saved.)',
      data: { ...req.user.employeeId, ...req.body },
    });
  }

  const empId = req.user.employeeId?._id || req.user.employeeId;
  let employee = null;
  if (empId) {
    employee = await Employee.findByIdAndUpdate(empId, req.body, {
      new: true,
      runValidators: true,
    });
  }
  if (!employee) {
    employee = await Employee.findOneAndUpdate({ $or: [{ userId: req.user._id }, { email: req.user.email }] }, req.body, {
      new: true,
      runValidators: true,
    });
  }
  if (!employee) throw ApiError.notFound('Employee profile not found.');
  sendSuccess(res, { message: 'Profile updated successfully.', data: employee });
});

/**
 * POST /employees/:id/checkout-overrides — HR/Super Admin. Adds an approved personal
 * check-out time from a date (today or later: never retroactive). Any open-ended earlier
 * override is closed the day before. Used only by the attendance policy, never overtime.
 */
export const addCheckoutOverride = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Employee not found.');
  const settings = await OfficeSettings.getSingleton();
  const todayKey = getStartOfDayUTC(new Date(), settings.timezone);
  const from = new Date(`${req.body.effectiveFrom}T00:00:00Z`);
  if (from.getTime() < todayKey.getTime()) throw ApiError.badRequest('The effective date cannot be in the past.');
  const to = req.body.effectiveTo ? new Date(`${req.body.effectiveTo}T00:00:00Z`) : null;
  const employee = await Employee.findById(req.params.id);
  if (!employee) throw ApiError.notFound('Employee not found.');
  const dayBefore = new Date(from.getTime() - 86400000);
  for (const o of employee.checkoutOverrides) {
    if (!o.effectiveTo && o.effectiveFrom < from) o.effectiveTo = dayBefore;
    else if (o.effectiveFrom >= from) throw ApiError.conflict('An override already starts on or after that date. Remove it first.');
  }
  employee.checkoutOverrides.push({ time: req.body.time, effectiveFrom: from, effectiveTo: to, note: req.body.note || '', setBy: req.user._id });
  await employee.save();
  await recordAudit({
    actorId: req.user._id,
    action: 'EMPLOYEE_CHECKOUT_OVERRIDE_SET',
    targetType: 'Employee',
    targetId: employee._id,
    description: `Scheduled check-out ${req.body.time} from ${req.body.effectiveFrom}${req.body.effectiveTo ? ` to ${req.body.effectiveTo}` : ''} for ${employee.firstName} ${employee.lastName} (${employee.employeeCode})`,
  });
  sendSuccess(res, { message: 'Check-out time saved.', data: employee.checkoutOverrides });
});

/** DELETE /employees/:id/checkout-overrides/:overrideId — only an override that has not started yet. */
export const removeCheckoutOverride = asyncHandler(async (req, res) => {
  const employee = mongoose.isValidObjectId(req.params.id) ? await Employee.findById(req.params.id) : null;
  if (!employee) throw ApiError.notFound('Employee not found.');
  const o = employee.checkoutOverrides.id(req.params.overrideId);
  if (!o) throw ApiError.notFound('Override not found.');
  const settings = await OfficeSettings.getSingleton();
  if (o.effectiveFrom.getTime() <= getStartOfDayUTC(new Date(), settings.timezone).getTime()) {
    throw ApiError.badRequest('This override is already in effect; add a new one from a future date instead (history is kept).');
  }
  o.deleteOne();
  await employee.save();
  await recordAudit({ actorId: req.user._id, action: 'EMPLOYEE_CHECKOUT_OVERRIDE_REMOVED', targetType: 'Employee', targetId: employee._id, description: `Removed a future check-out override for ${employee.firstName} ${employee.lastName}` });
  sendSuccess(res, { message: 'Override removed.', data: employee.checkoutOverrides });
});
