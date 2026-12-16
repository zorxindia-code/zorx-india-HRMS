export const APP_VERSION = 'v2.0.0';

export const ROLES = Object.freeze({
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
  EMPLOYEE: 'EMPLOYEE',
});

export const ROLE_VALUES = Object.values(ROLES);

// Roles that can manage employees, departments, settings, and view org-wide data.
export const BACK_OFFICE_ROLES = [ROLES.SUPER_ADMIN, ROLES.ADMIN];

// Fine-grained capabilities layered on top of a role. A user's effective
// permission set is (role defaults) UNION (this user's explicit `permissions`
// array) — see utils/permissions.js. This is how "Creator" is modeled: an
// EMPLOYEE with an explicit CONTENT_CALENDAR_MANAGE grant, not a new base role.
export const PERMISSIONS = Object.freeze({
  CONTENT_CALENDAR_VIEW: 'CONTENT_CALENDAR_VIEW',
  CONTENT_CALENDAR_MANAGE: 'CONTENT_CALENDAR_MANAGE',
  // Review (approve/reject) Onsite Work Requests. Super Admin by default; any
  // other user only through an explicit grant on their own account.
  ONSITE_WORK_REVIEW: 'ONSITE_WORK_REVIEW',
});

export const PERMISSION_VALUES = Object.values(PERMISSIONS);

// Permissions every user of a given role has automatically, before any
// explicit per-user grants are layered on top.
export const ROLE_DEFAULT_PERMISSIONS = Object.freeze({
  [ROLES.SUPER_ADMIN]: [PERMISSIONS.CONTENT_CALENDAR_VIEW, PERMISSIONS.CONTENT_CALENDAR_MANAGE, PERMISSIONS.ONSITE_WORK_REVIEW],
  [ROLES.ADMIN]: [PERMISSIONS.CONTENT_CALENDAR_VIEW],
  [ROLES.EMPLOYEE]: [PERMISSIONS.CONTENT_CALENDAR_VIEW],
});

export const CONTENT_CALENDAR_STATUS = Object.freeze({
  REMAINING: 'REMAINING',
  ONGOING: 'ONGOING',
  COMPLETED: 'COMPLETED',
});

export const USER_STATUS = Object.freeze({
  PENDING_APPROVAL: 'PENDING_APPROVAL',
  ACTIVE: 'ACTIVE',
  INACTIVE: 'INACTIVE',
  REJECTED: 'REJECTED',
  SUSPENDED: 'SUSPENDED',
});

export const EMPLOYMENT_TYPE = Object.freeze({
  FULL_TIME: 'FULL_TIME',
  PART_TIME: 'PART_TIME',
  CONTRACT: 'CONTRACT',
  INTERN: 'INTERN',
});

export const ATTENDANCE_STATUS = Object.freeze({
  PRESENT: 'PRESENT',
  LATE: 'LATE',
  HALF_DAY: 'HALF_DAY',
  ABSENT: 'ABSENT',
  LEAVE: 'LEAVE',
  HOLIDAY: 'HOLIDAY',
  WEEKEND: 'WEEKEND',
});

// Where a day's attendance was worked from. Records created before this field
// existed have no attendanceMode at all and are treated as OFFICE.
export const ATTENDANCE_MODE = Object.freeze({
  OFFICE: 'OFFICE',
  WFH: 'WFH',
  // Approved onsite work (outside the employee's assigned site) — see onsiteWorkService.
  ONSITE: 'ONSITE',
});

// An employee's standing work arrangement. WFH employees never need a WFH
// request — every working day is treated as WFH for attendance.
export const WORK_MODE = Object.freeze({
  OFFICE: 'OFFICE',
  WFH: 'WFH',
});

// How office attendance (check-in/check-out) is verified, chosen by Admin in
// Office Settings. WIFI = the request must come from an allowlisted company
// public IP (configured server-side only, see utils/networkAllowlist.js).
export const ATTENDANCE_VERIFICATION_MODE = Object.freeze({
  GPS: 'GPS',
  WIFI: 'WIFI',
});

export const WFH_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
});

export const ONSITE_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
});

export const BREAK_TYPE = Object.freeze({
  TEA: 'TEA',
  WASHROOM: 'WASHROOM',
  LUNCH: 'LUNCH',
  PERSONAL: 'PERSONAL',
  OTHER: 'OTHER',
});

export const LEAVE_TYPE = Object.freeze({
  CASUAL: 'CASUAL',
  SICK: 'SICK',
  // LoP (Loss of Pay): no allowance, taken at the employee's own risk.
  LOP: 'LOP',
  // Retired types — kept only so historical records still load. Not requestable.
  // PAID was the old name of LoP (records migrated to LOP; old clients' 'PAID' is mapped to LOP).
  PAID: 'PAID',
  EARNED: 'EARNED',
  UNPAID: 'UNPAID',
});

export const REQUESTABLE_LEAVE_TYPES = [LEAVE_TYPE.CASUAL, LEAVE_TYPE.SICK, LEAVE_TYPE.LOP];

/** Display names, used in messages and notifications. */
export const LEAVE_TYPE_LABEL = Object.freeze({
  [LEAVE_TYPE.CASUAL]: 'Casual Leave',
  [LEAVE_TYPE.SICK]: 'Sick Leave',
  [LEAVE_TYPE.LOP]: 'LoP',
  [LEAVE_TYPE.PAID]: 'LoP',
  [LEAVE_TYPE.EARNED]: 'Earned Leave',
  [LEAVE_TYPE.UNPAID]: 'Unpaid Leave',
});

// Non-accumulating limits: days per calendar month (by leave start date).
// None remain: Casual and Sick Leave accrue (LEAVE_ACCRUAL); LoP has no
// allowance (taken at the employee's own risk).
export const MONTHLY_LEAVE_ALLOWANCE = Object.freeze({});

// Accruing leave types: DAYS_PER_MONTH credited per calendar month. Credits start
// from the later of the policy start (START_YEAR/START_MONTH_INDEX — no back-dated
// credits before it) and the joining month + ELIGIBLE_AFTER_JOINING_MONTHS. One
// shared calculation for both (leaveService.creditStart / creditsThrough / getAvailable).
//  - no YEARLY_RESET: unused days carry forward with no cap (Casual);
//  - YEARLY_RESET 'JOINING_MONTH': the leave year starts in the employee's joining
//    month every year; credits and usage count within one leave year only, at most
//    MAX_PER_YEAR, and unused days lapse when the next leave year starts (Sick).
export const LEAVE_ACCRUAL = Object.freeze({
  // Casual: from the joining month itself.
  [LEAVE_TYPE.CASUAL]: Object.freeze({ DAYS_PER_MONTH: 1, START_YEAR: 2026, START_MONTH_INDEX: 9, ELIGIBLE_AFTER_JOINING_MONTHS: 0 }),
  // Sick (rule of 2026-11-23): 12 days per leave year, credited 1 per month; first credit in
  // the second calendar month after the joining month (Sep → Nov, Dec → Feb); the leave year
  // resets every year in the joining month. Needs a joining date. Policy start October 2026.
  [LEAVE_TYPE.SICK]: Object.freeze({
    DAYS_PER_MONTH: 1,
    START_YEAR: 2026,
    START_MONTH_INDEX: 9,
    ELIGIBLE_AFTER_JOINING_MONTHS: 2,
    REQUIRES_JOINING_DATE: true,
    MAX_PER_YEAR: 12,
    YEARLY_RESET: 'JOINING_MONTH',
  }),
});
export const ACCRUING_LEAVE_TYPES = Object.freeze(Object.keys(LEAVE_ACCRUAL));

// Kept for existing imports: the Casual Leave accrual settings.
export const CASUAL_LEAVE_ACCRUAL = LEAVE_ACCRUAL[LEAVE_TYPE.CASUAL];

// Sick Leave starts this many calendar months after the joining month.
export const SICK_LEAVE_ELIGIBILITY_MONTHS = LEAVE_ACCRUAL[LEAVE_TYPE.SICK].ELIGIBLE_AFTER_JOINING_MONTHS;

// Half-day leave: a duration of one single date, not a leave category. Leave
// records created before this have no `duration` and are FULL_DAY.
export const LEAVE_DURATION = Object.freeze({ FULL_DAY: 'FULL_DAY', HALF_DAY: 'HALF_DAY' });
export const HALF_DAY_SESSION = Object.freeze({ MORNING: 'MORNING', EVENING: 'EVENING' });
export const HALF_DAY_DAYS = 0.5;

export const LEAVE_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
});

export const TASK_STATUS = Object.freeze({
  TODO: 'TODO',
  IN_PROGRESS: 'IN_PROGRESS',
  IN_REVIEW: 'IN_REVIEW',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
});

export const TASK_PRIORITY = Object.freeze({
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  URGENT: 'URGENT',
});

export const ANNOUNCEMENT_PRIORITY = Object.freeze({
  LOW: 'LOW',
  NORMAL: 'NORMAL',
  HIGH: 'HIGH',
  CRITICAL: 'CRITICAL',
});

export const ANNOUNCEMENT_AUDIENCE = Object.freeze({
  ALL: 'ALL',
  MANAGERS: 'MANAGERS',
  DEPARTMENT: 'DEPARTMENT',
});

export const NOTIFICATION_TYPE = Object.freeze({
  TASK_ASSIGNED: 'TASK_ASSIGNED',
  TASK_STATUS_CHANGED: 'TASK_STATUS_CHANGED',
  CONTENT_CALENDAR_ASSIGNED: 'CONTENT_CALENDAR_ASSIGNED',
  LEAVE_SUBMITTED: 'LEAVE_SUBMITTED',
  LEAVE_APPROVED: 'LEAVE_APPROVED',
  LEAVE_REJECTED: 'LEAVE_REJECTED',
  ANNOUNCEMENT_PUBLISHED: 'ANNOUNCEMENT_PUBLISHED',
  ATTENDANCE_WARNING: 'ATTENDANCE_WARNING',
  TASK_DEADLINE_APPROACHING: 'TASK_DEADLINE_APPROACHING',
  SIGNUP_SUBMITTED: 'SIGNUP_SUBMITTED',
  ACCOUNT_APPROVED: 'ACCOUNT_APPROVED',
  ACCOUNT_REJECTED: 'ACCOUNT_REJECTED',
  EDIT_REQUEST_SUBMITTED: 'EDIT_REQUEST_SUBMITTED',
  EDIT_REQUEST_APPROVED: 'EDIT_REQUEST_APPROVED',
  EDIT_REQUEST_REJECTED: 'EDIT_REQUEST_REJECTED',
  WFH_SUBMITTED: 'WFH_SUBMITTED',
  WFH_APPROVED: 'WFH_APPROVED',
  WFH_REJECTED: 'WFH_REJECTED',
  ONSITE_SUBMITTED: 'ONSITE_SUBMITTED',
  ONSITE_APPROVED: 'ONSITE_APPROVED',
  ONSITE_REJECTED: 'ONSITE_REJECTED',
  PAYSLIP_PUBLISHED: 'PAYSLIP_PUBLISHED',
});

// Profile fields an employee may request HR to change. Only PHONE, ADDRESS, and
// DATE_OF_BIRTH map to a single unambiguous schema path and are auto-applied on
// approval; EMERGENCY_CONTACT/NAME/OTHER require HR to apply the change manually
// via the existing employee edit form after approving the request.
export const EDIT_REQUEST_FIELD = Object.freeze({
  PHONE: 'PHONE',
  ADDRESS: 'ADDRESS',
  EMERGENCY_CONTACT: 'EMERGENCY_CONTACT',
  DATE_OF_BIRTH: 'DATE_OF_BIRTH',
  NAME: 'NAME',
  OTHER: 'OTHER',
});

export const EDIT_REQUEST_AUTO_APPLY_PATH = Object.freeze({
  PHONE: 'phone',
  ADDRESS: 'address',
  DATE_OF_BIRTH: 'dateOfBirth',
});

export const EDIT_REQUEST_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
});

// Personal documents HR keeps for an employee (Employee Details → Personal Documents).
// Each maps onto one of the existing DOCUMENT_TYPE values, so older screens keep working.
export const PERSONAL_DOCUMENT_CATEGORY = Object.freeze({
  AADHAAR_CARD: { label: 'Aadhaar Card', documentType: 'ID_PROOF' },
  PAN_CARD: { label: 'PAN Card', documentType: 'ID_PROOF' },
  PASSPORT: { label: 'Passport', documentType: 'ID_PROOF' },
  EMIRATES_ID: { label: 'Emirates ID', documentType: 'ID_PROOF' },
  UAE_VISA: { label: 'UAE Visa', documentType: 'OTHER' },
  WORK_PERMIT: { label: 'Work Permit', documentType: 'OTHER' },
  DRIVING_LICENCE: { label: 'Driving Licence', documentType: 'ID_PROOF' },
  EDUCATIONAL_CERTIFICATE: { label: 'Educational Certificate', documentType: 'EDUCATIONAL_CERTIFICATE' },
  EXPERIENCE_CERTIFICATE: { label: 'Experience Certificate', documentType: 'OTHER' },
  APPOINTMENT_LETTER: { label: 'Appointment Letter', documentType: 'OTHER' },
  EMPLOYMENT_CONTRACT: { label: 'Employment Contract', documentType: 'OTHER' },
  RESIGNATION_LETTER: { label: 'Resignation Letter', documentType: 'OTHER' },
  OTHER_DOCUMENT: { label: 'Other Document', documentType: 'OTHER' },
});

export const DOCUMENT_TYPE = Object.freeze({
  PROFILE_PHOTO: 'PROFILE_PHOTO',
  ID_PROOF: 'ID_PROOF',
  ADDRESS_PROOF: 'ADDRESS_PROOF',
  EDUCATIONAL_CERTIFICATE: 'EDUCATIONAL_CERTIFICATE',
  MEDICAL_PROOF: 'MEDICAL_PROOF',
  OTHER: 'OTHER',
  // Uploaded by HR/Admin only, for one employee and month (payslipPeriod); never
  // part of the employee's profile documents or the document approval queue.
  PAYSLIP: 'PAYSLIP',
});
