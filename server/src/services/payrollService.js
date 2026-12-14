// Monthly payroll: drafts → review → publish (PDF payslip to the employee's private
// Payslips page). Amounts are entered by Super Admin / HR; this service only adds them up.
// Attendance figures come from the Attendance Report service (one source of truth).
import mongoose from 'mongoose';
import { Attendance } from '../models/Attendance.js';
import { Employee } from '../models/Employee.js';
import { Holiday } from '../models/Holiday.js';
import { Leave } from '../models/Leave.js';
import { OfficeSettings } from '../models/OfficeSettings.js';
import { PayrollEntry } from '../models/PayrollEntry.js';
import { ProfileDocument } from '../models/ProfileDocument.js';
import { User } from '../models/User.js';
import { buildAttendanceCalendar } from './attendanceCalendarService.js';
import { monthRange } from './salaryReportService.js';
import { storeDocumentFile } from './fileStorageService.js';
import { renderPayslipPdf, periodLabel } from './pdf/payslipPdf.js';
import { recordAudit } from './auditService.js';
import { notify } from './notificationService.js';
import { ApiError } from '../utils/ApiError.js';
import { DOCUMENT_TYPE, LEAVE_STATUS, NOTIFICATION_TYPE } from '../utils/constants.js';

const sum = (lines) => lines.reduce((s, l) => s + Math.round(l.amountPaise || 0), 0);
const employeeName = (e) => `${e?.firstName || ''} ${e?.lastName || ''}`.replace(/\s+/g, ' ').trim();

/** Attendance figures for one employee's month, from the Attendance Report calendar. */
export async function attendanceSnapshot(employee, period) {
  const range = monthRange(period);
  if (!range) throw ApiError.badRequest('Please choose a valid month (YYYY-MM).');
  const lastDay = new Date(range.end.getTime() - 86400000);
  const [records, leaves, holidays, officeSettings] = await Promise.all([
    Attendance.find({ employeeId: employee._id, date: { $gte: range.start, $lt: range.end } })
      .select('date status attendanceMode checkIn.timestamp checkOut.timestamp totalWorkingMinutes lateMinutes earlyCheckout earlyCheckoutMinutes checkoutClass')
      .lean(),
    Leave.find({ employeeId: employee._id, status: LEAVE_STATUS.APPROVED, startDate: { $lte: lastDay }, endDate: { $gte: range.start } }).select('leaveType status startDate endDate duration halfDaySession').lean(),
    Holiday.find({ date: { $gte: range.start, $lt: range.end } }).select('date name').lean(),
    OfficeSettings.getSingleton(),
  ]);
  const cal = buildAttendanceCalendar({ range, employee, records, leaves, holidays, officeSettings });
  const lopDays = cal.weeks.flat().filter((c) => c?.status === 'LOP_LEAVE').reduce((s, c) => s + (c.leaveHalfDay ? 0.5 : 1), 0);
  const t = cal.totals;
  return {
    workingDays: t.workingDays,
    presentDays: t.presentDays,
    lateDays: t.lateDays,
    halfDays: t.halfDays,
    absentDays: t.absentDays,
    leaveDays: t.leaveDays,
    lopDays,
    holidays: t.holidays,
    weeklyOffs: t.weeklyOffs,
    lateMinutes: t.lateMinutes,
    earlyCheckoutMinutes: t.earlyCheckoutMinutes,
    overtimeMinutes: t.overtimeMinutes,
    takenAt: new Date(),
  };
}

const EMPLOYEE_FIELDS = 'firstName lastName employeeCode designation joiningDate departmentId status workingEndTime overtimeCutoffTime';

/** Creates drafts for the employees that have none for the month. Amount lines are copied from their latest earlier entry. */
export async function prepareDrafts(period, employeeIds, actor) {
  if (!monthRange(period)) throw ApiError.badRequest('Please choose a valid month (YYYY-MM).');
  const filter = employeeIds?.length ? { _id: { $in: employeeIds } } : { status: 'ACTIVE' };
  const employees = await Employee.find(filter).select(EMPLOYEE_FIELDS).lean();
  const existing = new Set((await PayrollEntry.find({ period, employeeId: { $in: employees.map((e) => e._id) } }).select('employeeId').lean()).map((p) => String(p.employeeId)));
  const created = [];
  for (const e of employees.filter((x) => !existing.has(String(x._id)))) {
    const previous = await PayrollEntry.findOne({ employeeId: e._id, period: { $lt: period } }).sort({ period: -1 }).select('earnings deductions').lean();
    const earnings = previous?.earnings?.map((l) => ({ label: l.label, amountPaise: l.amountPaise })) || [];
    const deductions = []; // never carried over: deductions are month-specific and must be entered
    try {
      created.push(
        await PayrollEntry.create({
          employeeId: e._id,
          period,
          attendance: await attendanceSnapshot(e, period),
          earnings,
          deductions,
          grossPaise: sum(earnings),
          deductionsPaise: 0,
          netPaise: sum(earnings),
          preparedBy: actor._id,
        })
      );
    } catch (err) {
      if (err?.code !== 11000) throw err; // prepared at the same moment elsewhere: keep that one
    }
  }
  if (created.length) {
    await recordAudit({ actorId: actor._id, action: 'PAYROLL_DRAFTS_PREPARED', targetType: 'PayrollEntry', targetId: created[0]._id, description: `Prepared ${created.length} payroll draft(s) for ${period}` });
  }
  return created.length;
}

/** Saves amounts/details on a DRAFT. Totals are always recomputed here. */
export async function updateDraft(id, body, actor) {
  const entry = await PayrollEntry.findById(id);
  if (!entry) throw ApiError.notFound('Payroll entry not found.');
  if (entry.status !== 'DRAFT') throw ApiError.conflict('This payslip is published. Start a revision to correct it.');
  const fields = ['earnings', 'deductions', 'payableDays', 'paymentStatus', 'notes'];
  for (const f of fields) if (body[f] !== undefined) entry[f] = body[f];
  if (body.paymentDate !== undefined) entry.paymentDate = body.paymentDate ? new Date(`${body.paymentDate}T00:00:00+05:30`) : null;
  entry.grossPaise = sum(entry.earnings);
  entry.deductionsPaise = sum(entry.deductions);
  entry.netPaise = entry.grossPaise - entry.deductionsPaise;
  if (entry.netPaise < 0) throw ApiError.badRequest('Total deductions cannot exceed gross earnings.');
  entry.preparedBy = actor._id;
  await entry.save();
  return entry;
}

/** Re-reads the attendance figures for a DRAFT (published entries keep theirs). */
export async function refreshAttendance(id) {
  const entry = await PayrollEntry.findById(id);
  if (!entry) throw ApiError.notFound('Payroll entry not found.');
  if (entry.status !== 'DRAFT') throw ApiError.conflict('Published payslips keep the attendance they were issued with.');
  const employee = await Employee.findById(entry.employeeId).select(EMPLOYEE_FIELDS).lean();
  entry.attendance = await attendanceSnapshot(employee, entry.period);
  await entry.save();
  return entry;
}

async function printable(entry, { publishedAt = new Date(), publisher = null } = {}) {
  const employee = await Employee.findById(entry.employeeId).select(EMPLOYEE_FIELDS).populate('departmentId', 'name').lean();
  if (!employee) throw ApiError.notFound('Employee not found.');
  const office = await OfficeSettings.getSingleton();
  const code = employee.employeeCode || String(employee._id).slice(-6).toUpperCase();
  const plain = entry.toObject();
  return {
    employee,
    office,
    data: {
      ...plain,
      reference: `ZX-${entry.period.replace('-', '')}-${code}-R${entry.revision}`,
      publishedAt,
      employeeSnapshot: { name: employeeName(employee), code: employee.employeeCode || '', department: employee.departmentId?.name || '', designation: employee.designation || '', joiningDate: employee.joiningDate || null },
    },
    publisherName: publisher ? publisher : '',
  };
}

function assertReady(entry) {
  if (!entry.earnings?.length) throw ApiError.badRequest('Add at least one earning before publishing.');
  if (entry.payableDays === null || entry.payableDays === undefined) throw ApiError.badRequest('Enter the payable days before publishing.');
  if (entry.netPaise < 0) throw ApiError.badRequest('Total deductions cannot exceed gross earnings.');
}

/** PDF preview of a DRAFT (not stored). Published payslips are read from storage instead. */
export async function previewPdf(id, actor) {
  const entry = await PayrollEntry.findById(id);
  if (!entry) throw ApiError.notFound('Payroll entry not found.');
  if (entry.status !== 'DRAFT') throw ApiError.conflict('Open the published payslip instead.');
  const p = await printable(entry, { publishedAt: new Date(), publisher: actor.email });
  return { buffer: renderPayslipPdf({ ...p.data, reference: `${p.data.reference} (PREVIEW)` }, { companyName: p.office.officeName || 'ZORX INDIA', publisherName: 'Preview - not issued' }), name: `${p.data.reference}-preview.pdf` };
}

/**
 * Publishes DRAFT entries: PDF → private GridFS → the employee's one payslip record for
 * the month (created, or its file replaced on a revision; earlier files stay in GridFS
 * for audit) → in-app notification. Each entry is independent: one failure never
 * publishes half of another.
 */
export async function publishEntries(ids, actor) {
  const publisherUser = await User.findById(actor._id).select('email employeeId').populate('employeeId', 'firstName lastName').lean();
  const publisherName = employeeName(publisherUser?.employeeId) || publisherUser?.email || 'HR';
  const results = [];
  for (const id of ids) {
    try {
      const entry = await PayrollEntry.findById(id);
      if (!entry) throw ApiError.notFound('Payroll entry not found.');
      if (entry.status !== 'DRAFT') throw ApiError.conflict('Already published.');
      assertReady(entry);
      const publishedAt = new Date();
      const p = await printable(entry, { publishedAt, publisher: publisherName });
      const pdf = renderPayslipPdf(p.data, { companyName: p.office.officeName || 'ZORX INDIA', publisherName });
      const stored = await storeDocumentFile({ buffer: pdf, mimetype: 'application/pdf', size: pdf.length, originalname: `${p.data.reference}.pdf` });
      const key = { employeeId: entry.employeeId, documentType: DOCUMENT_TYPE.PAYSLIP, payslipPeriod: entry.period };
      const fileFields = { uploadedBy: actor._id, originalFileName: `Payslip-${entry.period}.pdf`, ...stored, mimeType: 'application/pdf', sizeBytes: pdf.length, status: 'APPROVED' };
      const doc = await ProfileDocument.findOneAndUpdate(key, { $set: fileFields, $setOnInsert: key }, { upsert: true, new: true });

      // Only now (file stored and referenced) is the entry marked published.
      const updated = await PayrollEntry.findOneAndUpdate(
        { _id: entry._id, status: 'DRAFT', revision: entry.revision },
        {
          $set: { status: 'PUBLISHED', reference: p.data.reference, employeeSnapshot: p.data.employeeSnapshot, publishedBy: actor._id, publishedByName: publisherName, publishedAt, payslipDocumentId: doc._id },
          $push: { revisions: { revision: entry.revision, publishedAt, publishedBy: actor._id, publishedByName: publisherName, netPaise: entry.netPaise, grossPaise: entry.grossPaise, reference: p.data.reference, fileId: stored.storedFileName, reason: entry.revisionReason || '' } },
        },
        { new: true }
      );
      if (!updated) throw ApiError.conflict('This entry changed while publishing. Please review it and try again.');
      const employeeUser = await User.findOne({ employeeId: entry.employeeId }).select('_id').lean();
      if (employeeUser) {
        await notify({ userId: employeeUser._id, type: NOTIFICATION_TYPE.PAYSLIP_PUBLISHED, title: 'Payslip available', message: `Your payslip for ${periodLabel(entry.period)} is ready.`, link: '/payslips' });
      }
      await recordAudit({ actorId: actor._id, action: entry.revision > 1 ? 'PAYROLL_REVISION_PUBLISHED' : 'PAYROLL_PUBLISHED', targetType: 'PayrollEntry', targetId: entry._id, description: `Published payslip ${p.data.reference} (${p.data.employeeSnapshot.name})` });
      results.push({ id: String(entry._id), ok: true, reference: p.data.reference });
    } catch (err) {
      results.push({ id: String(id), ok: false, message: err.message });
    }
  }
  return results;
}

/** Re-opens a PUBLISHED entry as a new DRAFT revision (audited). The employee keeps seeing the published payslip until the revision is published. */
export async function startRevision(id, reason, actor) {
  const entry = await PayrollEntry.findOneAndUpdate({ _id: id, status: 'PUBLISHED' }, { $set: { status: 'DRAFT', revisionReason: reason }, $inc: { revision: 1 } }, { new: true });
  if (!entry) throw ApiError.conflict('Only a published payslip can be revised.');
  await recordAudit({ actorId: actor._id, action: 'PAYROLL_REVISION_STARTED', targetType: 'PayrollEntry', targetId: entry._id, description: `Revision ${entry.revision} started for ${entry.period}: ${reason}` });
  return entry;
}

export const isObjectId = (v) => mongoose.isValidObjectId(v);
