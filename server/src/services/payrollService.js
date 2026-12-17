// Monthly payroll: drafts → review → publish (PDF payslip to the employee's private
// Payslips page). Amounts are entered by Super Admin / HR; this service only adds them up.
// Attendance figures come from the Attendance Report service (one source of truth).
import mongoose from 'mongoose';
import { eligibleEmployeeFilter, eligibleEmployeeIds, assertEligibleEmployee, ineligibilityReason } from './employeeEligibility.js';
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
import { storeDocumentFile, deleteStoredDocument } from './fileStorageService.js';
import { parsePayrollWorkbook, matchEmployees, markDuplicates, validateValues, maskAccount } from './payrollImportService.js';
import { PayrollImport } from '../models/PayrollImport.js';
import { renderPayslipPdf, periodLabel } from './pdf/payslipPdf.js';
import { recordAudit } from './auditService.js';
import { signatureForReview, signatureForPdf } from './signatureService.js';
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
  const eligible = await eligibleEmployeeFilter();
  const filter = employeeIds?.length ? { ...eligible, _id: { $in: employeeIds } } : eligible;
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

const EXCEL_MONEY = ['basic', 'gross', 'otAllowance', 'punchingFine', 'otherFine', 'totalDeduction', 'net'];

/** Totals of an EXCEL entry: the sheet's own values (never recalculated). */
function applyExcel(entry, values) {
  entry.excel = { ...(entry.excel?.toObject?.() ?? entry.excel ?? {}), ...values };
  const x = entry.excel?.toObject?.() ?? entry.excel; // plain values, not the Mongoose subdocument
  entry.earnings = [
    { label: 'Gross salary', amountPaise: x.grossPaise ?? 0 },
    { label: 'Overtime allowance', amountPaise: x.otAllowancePaise ?? 0 },
  ];
  entry.deductions = [
    { label: 'Punching fine', amountPaise: x.punchingFinePaise ?? 0 },
    { label: 'Other fine', amountPaise: x.otherFinePaise ?? 0 },
  ];
  entry.grossPaise = (x.grossPaise ?? 0) + (x.otAllowancePaise ?? 0);
  entry.deductionsPaise = x.totalDeductionPaise ?? 0;
  entry.netPaise = x.netPaise ?? 0; // as approved in the sheet
  entry.issues = validateValues({ ...x, bank: entry.bank?.toObject?.() ?? entry.bank });
}

/** Saves amounts/details on a DRAFT. MANUAL: totals recomputed from the lines. EXCEL: values revalidated, never corrected. */
export async function updateDraft(id, body, actor) {
  const entry = await PayrollEntry.findById(id);
  if (!entry) throw ApiError.notFound('Payroll entry not found.');
  if (entry.status !== 'DRAFT') throw ApiError.conflict('This payslip is published. Start a revision to correct it.');
  if (body.version !== undefined && body.version !== entry.version) throw ApiError.conflict('This draft was changed by someone else since you opened it. Reload it and try again.');
  if (body.notes !== undefined) entry.notes = body.notes;
  if (body.paymentStatus !== undefined) entry.paymentStatus = body.paymentStatus;
  if (body.paymentDate !== undefined) entry.paymentDate = body.paymentDate ? new Date(`${body.paymentDate}T00:00:00+05:30`) : null;
  if (entry.source === 'EXCEL') {
    const v = {};
    for (const f of EXCEL_MONEY) if (body.excel?.[f] !== undefined) v[`${f}Paise`] = body.excel[f] === null ? null : Math.round(body.excel[f] * 100);
    for (const f of ['workingDays', 'leave', 'otHours']) if (body.excel?.[f] !== undefined) v[f] = body.excel[f];
    if (body.excel?.np !== undefined) v.np = String(body.excel.np);
    if (body.bank) {
      const b = { ...(entry.bank?.toObject?.() ?? entry.bank ?? {}) };
      for (const f of ['name', 'ifsc', 'branch']) if (body.bank[f] !== undefined) b[f] = f === 'ifsc' ? body.bank[f].toUpperCase() : body.bank[f];
      if (body.bank.account) {
        const m = maskAccount(body.bank.account); // only the masked form is kept
        b.accountMasked = m.masked;
        b.accountLast4 = m.last4;
      }
      entry.bank = b;
    }
    const keptBankIssues = body.bank?.account ? [] : (entry.issues || []).filter((i) => i.field === 'bankAccount').map((i) => ({ level: i.level, field: i.field, message: i.message }));
    applyExcel(entry, v);
    entry.issues.push(...keptBankIssues);
  } else {
    for (const f of ['earnings', 'deductions', 'payableDays']) if (body[f] !== undefined) entry[f] = body[f];
    entry.grossPaise = sum(entry.earnings);
    entry.deductionsPaise = sum(entry.deductions);
    entry.netPaise = entry.grossPaise - entry.deductionsPaise;
    if (entry.netPaise < 0) throw ApiError.badRequest('Total deductions cannot exceed gross earnings.');
  }
  entry.preparedBy = actor._id;
  entry.preparedByName = await userDisplayName(actor._id);
  resetReview(entry); // any change must be reviewed again
  const { _id, __v, createdAt, updatedAt, ...fields } = entry.toObject();
  const saved = await PayrollEntry.findOneAndUpdate({ _id, status: 'DRAFT', version: entry.version - 1 }, { $set: fields }, { new: true });
  if (!saved) throw ApiError.conflict('This draft was changed by someone else. Reload it and try again.');
  return saved;
}

/** A save makes a new version and clears any review/adjustment of the previous one. */
function resetReview(entry) {
  entry.version = (entry.version || 0) + (entry.isNew ? 0 : 1);
  entry.review = { status: 'PENDING', reviewedVersion: null, reviewedBy: null, reviewedByName: '', reviewedAt: null, signature: { applied: false, signatureId: null, signatureVersion: null, name: '', title: '', signedAt: null } };
  entry.adjustment = { reason: '', approvedBy: null, approvedByName: '', approvedAt: null, version: null };
  entry.lastPublishError = '';
}

const adjustmentApplies = (e) => Boolean(e.adjustment?.reason && e.adjustment.version === e.version);
/** Errors that block publishing: a totals mismatch is excused only by an approved adjustment of this version. */
export function blockingErrors(e) {
  return (e.issues || []).filter((i) => i.level === 'error' && !(i.code === 'CONSISTENCY' && adjustmentApplies(e)));
}

/**
 * The review column: PUBLISHED, PUBLISHING, FAILED (last publish failed), REQUIRES_CORRECTION
 * (blocking errors), PENDING_REVIEW, REVIEWED (reviewed, warnings noted), READY_TO_PUBLISH.
 */
export function reviewState(e) {
  if (e.status === 'PUBLISHED') return 'PUBLISHED';
  if (e.status === 'PUBLISHING') return 'PUBLISHING';
  if (e.lastPublishError) return 'FAILED';
  if (blockingErrors(e).length) return 'REQUIRES_CORRECTION';
  const reviewed = e.review?.status === 'REVIEWED' && e.review.reviewedVersion === e.version;
  if (!reviewed) return 'PENDING_REVIEW';
  return (e.issues || []).some((i) => i.level === 'warning') || adjustmentApplies(e) ? 'REVIEWED' : 'READY_TO_PUBLISH';
}
export const isPublishable = (e) => ['REVIEWED', 'READY_TO_PUBLISH', 'FAILED'].includes(reviewState({ ...e, lastPublishError: '' })) && e.status === 'DRAFT';

/**
 * HR confirms this exact version (employee mapping, attendance and salary). Requires the
 * explicit confirmation, no blocking errors — or, for a totals mismatch only, an
 * adjustment reason, which is recorded and audited.
 */
export async function markReviewed(id, { version, confirm, adjustmentReason, applySignature = false }, actor) {
  if (confirm !== true) throw ApiError.badRequest('Confirm that you have verified the employee mapping, attendance details and salary information.');
  const entry = await PayrollEntry.findById(id);
  if (!entry) throw ApiError.notFound('Payroll entry not found.');
  if (entry.status !== 'DRAFT') throw ApiError.conflict('Only a draft can be reviewed.');
  if (entry.version !== version) throw ApiError.conflict('This draft changed since you opened it. Reload and review again.');
  const name = await userDisplayName(actor._id);
  const errors = (entry.issues || []).filter((i) => i.level === 'error');
  const mismatches = errors.filter((i) => i.code === 'CONSISTENCY');
  if (errors.length > mismatches.length) throw ApiError.badRequest(`Fix ${errors.length - mismatches.length} error(s) first: ${errors.find((i) => i.code !== 'CONSISTENCY').message}`);
  const reviewedAt = new Date();
  const set = { 'review.status': 'REVIEWED', 'review.reviewedVersion': version, 'review.reviewedBy': actor._id, 'review.reviewedByName': name, 'review.reviewedAt': reviewedAt, lastPublishError: '' };
  // Signing is a separate, explicit choice of the reviewer, with their OWN stored signature only.
  if (applySignature === true) {
    const sig = await signatureForReview(actor);
    set['review.signature'] = { applied: true, signatureId: sig._id, signatureVersion: sig.version, name: sig.signatoryName, title: sig.signatoryTitle, signedAt: reviewedAt };
  } else {
    set['review.signature'] = { applied: false, signatureId: null, signatureVersion: null, name: '', title: '', signedAt: null };
  }
  if (mismatches.length) {
    const reason = String(adjustmentReason || '').trim();
    if (reason.length < 10) throw ApiError.badRequest(`The totals do not add up (${mismatches[0].message}). Correct them, or approve them as an adjustment with a reason (at least 10 characters).`);
    Object.assign(set, { 'adjustment.reason': reason.slice(0, 300), 'adjustment.approvedBy': actor._id, 'adjustment.approvedByName': name, 'adjustment.approvedAt': new Date(), 'adjustment.version': version });
  }
  const updated = await PayrollEntry.findOneAndUpdate({ _id: id, status: 'DRAFT', version }, { $set: set }, { new: true });
  if (!updated) throw ApiError.conflict('This draft changed since you opened it. Reload and review again.');
  await recordAudit({
    actorId: actor._id,
    action: mismatches.length ? 'PAYROLL_ADJUSTMENT_APPROVED' : 'PAYROLL_REVIEWED',
    targetType: 'PayrollEntry',
    targetId: updated._id,
    description: `Reviewed payroll ${updated.period} (version ${version})${applySignature === true ? `, signed as ${set['review.signature'].name} (${set['review.signature'].title})` : ''}${mismatches.length ? `; approved totals adjustment: ${set['adjustment.reason']}` : ''}`,
  });
  return updated;
}

/** Re-maps a DRAFT to another employee (wrong match). The review starts again. */
export async function remapEntry(id, employeeId, actor) {
  const entry = await PayrollEntry.findById(id);
  if (!entry) throw ApiError.notFound('Payroll entry not found.');
  if (entry.status !== 'DRAFT' || entry.revision > 1) throw ApiError.conflict('Only a first draft can be moved to another employee.');
  await assertEligibleEmployee(employeeId);
  const employee = await Employee.findById(employeeId).select('firstName lastName employeeCode').lean();
  if (!employee) throw ApiError.badRequest('Employee not found.');
  if (String(employee._id) === String(entry.employeeId)) return entry;
  if (await PayrollEntry.exists({ employeeId: employee._id, period: entry.period })) throw ApiError.conflict('That employee already has payroll for this month.');
  const from = entry.employeeId;
  entry.employeeId = employee._id;
  entry.issues = (entry.issues || []).filter((i) => i.field !== 'name').concat([{ level: 'warning', field: 'name', message: `Mapped by HR to ${employeeName(employee)}${employee.employeeCode ? ` (${employee.employeeCode})` : ''}.` }]);
  resetReview(entry);
  try {
    await entry.save();
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('That employee already has payroll for this month.');
    throw err;
  }
  if (entry.importId) await PayrollImport.updateOne({ _id: entry.importId, 'rows.entryId': entry._id }, { $set: { 'rows.$.employeeId': employee._id } });
  await recordAudit({ actorId: actor._id, action: 'PAYROLL_REMAPPED', targetType: 'PayrollEntry', targetId: entry._id, description: `Payroll ${entry.period} moved from employee ${from} to ${employeeName(employee)}` });
  return entry;
}

async function userDisplayName(userId) {
  const u = await User.findById(userId).select('email employeeId').populate('employeeId', 'firstName lastName').lean();
  return employeeName(u?.employeeId) || u?.email || 'HR';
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
  if (!(entry.review?.status === 'REVIEWED' && entry.review.reviewedVersion === entry.version)) throw ApiError.badRequest('Not reviewed: open the record and "Save & Mark as Reviewed" first.');
  if (entry.source === 'EXCEL') {
    const errors = blockingErrors(entry);
    if (errors.length) throw ApiError.badRequest(`Fix ${errors.length} validation error(s) first: ${errors[0].message}`);
    return;
  }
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
  const reviewed = entry.review?.status === 'REVIEWED' && entry.review.reviewedVersion === entry.version;
  const sig = reviewed ? await signatureForPdf(entry.review) : { ok: true, image: null };
  const signature = sig.ok && sig.image ? { image: sig.image, name: entry.review.signature.name, title: entry.review.signature.title, approvedAt: entry.review.signature.signedAt } : null;
  const data = { ...p.data, publishedByName: 'Not published (draft)', preparedByName: entry.preparedByName || '-', reviewedByName: reviewed ? entry.review.reviewedByName : 'Pending review', publishedAt: null, signature };
  return { buffer: renderPayslipPdf(data, { companyName: p.office.officeName || 'ZORX INDIA', draft: true }), name: `${p.data.reference}-DRAFT-v${entry.version}.pdf` };
}

const CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Publishes DRAFT entries, each independently, retry-safe:
 *   1. claim the draft (DRAFT → PUBLISHING; a claim older than 5 min is reclaimable);
 *   2. render the PDF from the approved values and store it in private GridFS;
 *   3. point the employee's one PAYSLIP record for the month at it (previous file kept);
 *   4. mark the entry PUBLISHED (+ revision history), then notify.
 * Any failure undoes 2–3 and releases the claim, so a retry starts clean. An entry that is
 * already PUBLISHED is reported as such (not published twice).
 */
export async function publishEntries(ids, actor) {
  const publisherName = await userDisplayName(actor._id);
  const results = [];
  for (const id of ids) {
    let claimed = null;
    let stored = null;
    let doc = null;
    let previous = null;
    let createdDoc = false;
    try {
      const now = new Date();
      claimed = await PayrollEntry.findOneAndUpdate(
        // Only the exact version HR reviewed can be claimed (an edit bumps the version).
        { _id: id, 'review.status': 'REVIEWED', $expr: { $eq: ['$version', '$review.reviewedVersion'] }, $or: [{ status: 'DRAFT' }, { status: 'PUBLISHING', publishingAt: { $lt: new Date(now.getTime() - CLAIM_TIMEOUT_MS) } }] },
        { $set: { status: 'PUBLISHING', publishingAt: now, lastPublishError: '' } },
        { new: true }
      );
      if (!claimed) {
        const current = await PayrollEntry.findById(id).select('status reference').lean();
        if (!current) throw ApiError.notFound('Payroll entry not found.');
        results.push(
          current.status === 'PUBLISHED'
            ? { id: String(id), ok: true, alreadyPublished: true, reference: current.reference }
            : current.status === 'PUBLISHING'
              ? { id: String(id), ok: false, message: 'Being published by another request. Try again in a moment.' }
              : { id: String(id), ok: false, message: 'Not reviewed, or changed since it was reviewed. Review it before publishing.' }
        );
        continue;
      }
      assertReady(claimed);
      await assertEligibleEmployee(claimed.employeeId); // never publish to an administrative or inactive account
      const publishedAt = new Date();
      const p = await printable(claimed, { publishedAt, publisher: publisherName });
      // The reviewer's signature, only if they signed this exact version and it is unchanged since.
      const sig = await signatureForPdf(claimed.review);
      if (!sig.ok) throw ApiError.conflict(sig.reason);
      const rs = claimed.review?.signature;
      const signature = sig.image ? { image: sig.image, name: rs.name, title: rs.title, approvedAt: rs.signedAt } : null;
      const pdf = renderPayslipPdf({ ...p.data, publishedByName: publisherName, preparedByName: claimed.preparedByName || publisherName, reviewedByName: claimed.review?.reviewedByName || '', signature }, { companyName: p.office.officeName || 'ZORX INDIA' });
      stored = await storeDocumentFile({ buffer: pdf, mimetype: 'application/pdf', size: pdf.length, originalname: `${p.data.reference}.pdf` });

      const key = { employeeId: claimed.employeeId, documentType: DOCUMENT_TYPE.PAYSLIP, payslipPeriod: claimed.period };
      previous = await ProfileDocument.findOne(key).lean();
      const fileFields = { uploadedBy: actor._id, originalFileName: `Payslip-${claimed.period}.pdf`, ...stored, mimeType: 'application/pdf', sizeBytes: pdf.length, status: 'APPROVED' };
      doc = await ProfileDocument.findOneAndUpdate(key, { $set: fileFields, $setOnInsert: key }, { upsert: true, new: true });
      createdDoc = !previous;

      const updated = await PayrollEntry.findOneAndUpdate(
        { _id: claimed._id, status: 'PUBLISHING', publishingAt: claimed.publishingAt },
        {
          $set: { status: 'PUBLISHED', publishingAt: null, reference: p.data.reference, employeeSnapshot: p.data.employeeSnapshot, publishedBy: actor._id, publishedByName: publisherName, publishedAt, payslipDocumentId: doc._id },
          $push: { revisions: { revision: claimed.revision, publishedAt, publishedBy: actor._id, publishedByName: publisherName, netPaise: claimed.netPaise, grossPaise: claimed.grossPaise, reference: p.data.reference, fileId: stored.storedFileName, previousFileId: previous?.storedFileName || null, reason: claimed.revisionReason || '', reviewedByName: claimed.review?.reviewedByName || '', reviewedAt: claimed.review?.reviewedAt || null, signedByName: signature ? rs.name : '', signedByTitle: signature ? rs.title : '', signedAt: signature ? rs.signedAt : null, adjustmentReason: adjustmentApplies(claimed) ? claimed.adjustment.reason : '' } },
        },
        { new: true }
      );
      if (!updated) throw ApiError.conflict('This entry changed while publishing. Please review it and try again.');
      claimed = null; // published: nothing to undo below

      const employeeUser = await User.findOne({ employeeId: updated.employeeId }).select('_id').lean();
      if (employeeUser) {
        await notify({ userId: employeeUser._id, type: NOTIFICATION_TYPE.PAYSLIP_PUBLISHED, title: 'Payslip available', message: `Your payslip for ${periodLabel(updated.period)} is ready.`, link: '/payslips' }).catch(() => {});
      }
      await recordAudit({ actorId: actor._id, action: updated.revision > 1 ? 'PAYROLL_REVISION_PUBLISHED' : 'PAYROLL_PUBLISHED', targetType: 'PayrollEntry', targetId: updated._id, description: `Published payslip ${p.data.reference} (${p.data.employeeSnapshot.name})` });
      results.push({ id: String(updated._id), ok: true, reference: p.data.reference });
    } catch (err) {
      if (claimed) {
        // Undo: the employee keeps seeing what they saw before; the claim is released.
        if (doc && createdDoc) await ProfileDocument.deleteOne({ _id: doc._id, storedFileName: stored?.storedFileName }).catch(() => {});
        else if (doc && previous) {
          const { _id, createdAt, updatedAt, __v, ...restore } = previous;
          await ProfileDocument.updateOne({ _id: doc._id, storedFileName: stored?.storedFileName }, { $set: restore }).catch(() => {});
        }
        if (stored) await deleteStoredDocument(stored);
        await PayrollEntry.updateOne({ _id: claimed._id, status: 'PUBLISHING' }, { $set: { status: 'DRAFT', publishingAt: null, lastPublishError: String(err.message).slice(0, 200) } }).catch(() => {});
      }
      results.push({ id: String(id), ok: false, message: err.message });
    }
  }
  return results;
}

/** Re-opens a PUBLISHED entry as a new DRAFT revision (audited). The employee keeps seeing the published payslip until the revision is published. */
export async function startRevision(id, reason, actor) {
  const entry = await PayrollEntry.findOneAndUpdate({ _id: id, status: 'PUBLISHED' }, { $set: { status: 'DRAFT', revisionReason: reason, 'review.status': 'PENDING', 'review.reviewedVersion': null, 'review.signature.applied': false, 'review.signature.signatureId': null, 'review.signature.signatureVersion': null, 'adjustment.reason': '', 'adjustment.version': null }, $inc: { revision: 1, version: 1 } }, { new: true });
  if (!entry) throw ApiError.conflict('Only a published payslip can be revised.');
  await recordAudit({ actorId: actor._id, action: 'PAYROLL_REVISION_STARTED', targetType: 'PayrollEntry', targetId: entry._id, description: `Revision ${entry.revision} started for ${entry.period}: ${reason}` });
  return entry;
}

// ---------------------------------------------------------------------------
// Excel import
const IMPORT_EMPLOYEE_FIELDS = 'firstName lastName employeeCode status designation departmentId joiningDate workingEndTime overtimeCutoffTime';
const rowValuesToExcel = (row) => {
  const v = row.values;
  return { rowNumber: row.rowNumber, sheetName: row.name, basicPaise: v.basicPaise, workingDays: v.workingDays, leave: v.leave, np: v.np, grossPaise: v.grossPaise, otHours: v.otHours, otAllowancePaise: v.otAllowancePaise, punchingFinePaise: v.punchingFinePaise, otherFinePaise: v.otherFinePaise, totalDeductionPaise: v.totalDeductionPaise, netPaise: v.netPaise };
};

/** Creates or replaces the DRAFT for a matched row (never touches a published entry). */
async function draftFromRow(row, imp, employee, existing, preparedBy, preparedByName, extraIssues = []) {
  const entry = existing || new PayrollEntry({ employeeId: employee._id, period: imp.period });
  entry.source = 'EXCEL';
  entry.importId = imp._id;
  entry.bank = row.values.bank;
  entry.excelOriginal = rowValuesToExcel(row); // kept as extracted, never edited
  entry.bankOriginal = row.values.bank;
  resetReview(entry);
  entry.payableDays = null;
  applyExcel(entry, rowValuesToExcel(row));
  const seen = new Set();
  entry.issues = [...row.issues.filter((i) => !['duplicate', 'employeeCode'].includes(i.field) || i.level === 'warning'), ...extraIssues].filter((i) => !seen.has(i.message) && seen.add(i.message));
  entry.attendance = await attendanceSnapshot(employee, imp.period); // reference for HR; the sheet's figures are printed
  entry.preparedBy = preparedBy;
  entry.preparedByName = preparedByName;
  await entry.save();
  return entry;
}

const summarize = (imp) => {
  const rows = imp.rows || [];
  const count = (f) => rows.filter(f).length;
  return {
    rows: rows.length,
    drafted: count((r) => r.entryId),
    unmatched: count((r) => r.matchStatus === 'UNMATCHED'),
    ambiguous: count((r) => r.matchStatus === 'AMBIGUOUS'),
    duplicates: count((r) => r.matchStatus === 'DUPLICATE'),
    alreadyPublished: count((r) => r.matchStatus === 'PUBLISHED'),
    withErrors: count((r) => r.issues.some((i) => i.level === 'error')),
  };
};
export const importSummary = summarize;

/**
 * Imports HR's monthly Excel for `period`: parse → validate → match → DRAFT per matched
 * row (published months are never overwritten: use Correct). Returns the import record.
 */
export async function importPayroll(buffer, fileName, period, actor) {
  if (!monthRange(period)) throw ApiError.badRequest('Please choose a valid month (YYYY-MM).');
  let parsed;
  try {
    parsed = parsePayrollWorkbook(buffer);
  } catch (err) {
    throw ApiError.badRequest(err.message);
  }
  const [employees, eligibleIds] = await Promise.all([Employee.find({}).select(IMPORT_EMPLOYEE_FIELDS).lean(), eligibleEmployeeIds()]);
  matchEmployees(parsed.rows, employees);
  // Never draft payroll for administrative accounts or inactive / resigned employees.
  const eligibleSet = new Set(eligibleIds.map(String));
  for (const row of parsed.rows.filter((r) => r.employeeId && !eligibleSet.has(String(r.employeeId)))) {
    row.issues.push({ level: 'error', field: 'name', message: (await ineligibilityReason(row.employeeId)) || 'Not an active employee.' });
    row.matchStatus = 'EXCLUDED';
  }
  const ids = parsed.rows.filter((r) => r.employeeId).map((r) => r.employeeId);
  const [existingEntries, uploaded] = await Promise.all([
    PayrollEntry.find({ period, employeeId: { $in: ids } }),
    ProfileDocument.find({ documentType: DOCUMENT_TYPE.PAYSLIP, payslipPeriod: period, employeeId: { $in: ids } }).select('employeeId').lean(),
  ]);
  const entryBy = new Map(existingEntries.map((e) => [String(e.employeeId), e]));
  const uploadedFor = new Set(uploaded.map((d) => String(d.employeeId)));
  const preparedByName = await userDisplayName(actor._id);

  const extra = new Map();
  for (const row of parsed.rows.filter((r) => r.matchStatus === 'MATCHED')) {
    const existing = entryBy.get(row.employeeId);
    const notes = [];
    if (existing && existing.status !== 'DRAFT') {
      row.matchStatus = 'PUBLISHED';
      row.issues.push({ level: 'error', field: 'duplicate', message: `A payslip for this month is already published (${existing.reference}). Use "Correct" to revise it.` });
      continue;
    }
    if (existing) notes.push({ level: 'warning', field: 'source', message: 'Replaced the earlier draft for this month.' });
    if (uploadedFor.has(row.employeeId) && !existing) notes.push({ level: 'warning', field: 'source', message: 'An uploaded payslip PDF exists for this month: publishing replaces it (the uploaded file is kept for audit).' });
    extra.set(row.rowNumber, notes);
    row.issues.push(...notes);
  }
  const imp = await PayrollImport.create({
    period,
    fileName: String(fileName || 'payroll.xlsx').slice(0, 150),
    sheet: parsed.sheet,
    headerRow: parsed.headerRow,
    mapped: parsed.mapped,
    fileIssues: parsed.fileIssues,
    rows: parsed.rows.map((r) => ({ ...r, employeeId: r.employeeId || null })),
    uploadedBy: actor._id,
    uploadedByName: preparedByName,
  });
  const byId = new Map(employees.map((e) => [String(e._id), e]));
  await Promise.all(
    imp.rows.map(async (row) => {
      if (row.matchStatus !== 'MATCHED') return;
      const entry = await draftFromRow(row, imp, byId.get(String(row.employeeId)), entryBy.get(String(row.employeeId)), actor._id, preparedByName, extra.get(row.rowNumber) || []);
      row.entryId = entry._id;
    })
  );
  await imp.save();
  await recordAudit({ actorId: actor._id, action: 'PAYROLL_IMPORTED', targetType: 'PayrollImport', targetId: imp._id, description: `Imported payroll Excel for ${period}: ${imp.rows.length} row(s), ${summarize(imp).drafted} draft(s)` });
  return imp;
}

/** HR chooses the employee for an unmatched / ambiguous / duplicate row. */
export async function resolveImportRow(importId, rowNumber, employeeId, actor) {
  const imp = await PayrollImport.findById(importId);
  if (!imp) throw ApiError.notFound('Import not found.');
  const row = imp.rows.find((r) => r.rowNumber === Number(rowNumber));
  if (!row) throw ApiError.notFound('Row not found.');
  if (row.entryId) throw ApiError.conflict('This row already has a draft. Edit the draft instead.');
  await assertEligibleEmployee(employeeId);
  const employee = await Employee.findById(employeeId).select(IMPORT_EMPLOYEE_FIELDS).lean();
  if (!employee) throw ApiError.badRequest('Employee not found.');
  const taken = imp.rows.find((r) => r !== row && r.entryId && String(r.employeeId) === String(employee._id));
  if (taken) throw ApiError.conflict(`That employee is already matched to row ${taken.rowNumber}.`);
  const existing = await PayrollEntry.findOne({ period: imp.period, employeeId: employee._id });
  if (existing && existing.status !== 'DRAFT') throw ApiError.conflict(`A payslip for this month is already published for this employee (${existing.reference}). Use "Correct".`);
  row.employeeId = employee._id;
  row.matchStatus = 'MATCHED';
  row.issues = row.issues.filter((i) => !(i.level === 'error' && ['name', 'employeeCode', 'duplicate'].includes(i.field)));
  row.issues.push({ level: 'warning', field: 'name', message: `Matched by HR to ${employeeName(employee)}${employee.employeeCode ? ` (${employee.employeeCode})` : ''}.` });
  const rowsPlain = imp.rows.map((r) => ({ employeeId: r.employeeId ? String(r.employeeId) : null, matchStatus: r.matchStatus, issues: r.issues }));
  markDuplicates(rowsPlain);
  imp.rows.forEach((r, i) => {
    r.matchStatus = rowsPlain[i].matchStatus;
    r.issues = rowsPlain[i].issues;
  });
  if (row.matchStatus !== 'MATCHED') throw ApiError.conflict('That employee is already in another row of this file.');
  const entry = await draftFromRow(row, imp, employee, existing, actor._id, await userDisplayName(actor._id), existing ? [{ level: 'warning', field: 'source', message: 'Replaced the earlier draft for this month.' }] : []);
  row.entryId = entry._id;
  imp.markModified('rows');
  await imp.save();
  await recordAudit({ actorId: actor._id, action: 'PAYROLL_IMPORT_ROW_MATCHED', targetType: 'PayrollImport', targetId: imp._id, description: `Row ${row.rowNumber} ("${row.name}") matched to ${employeeName(employee)} for ${imp.period}` });
  return imp;
}

export const isObjectId = (v) => mongoose.isValidObjectId(v);
