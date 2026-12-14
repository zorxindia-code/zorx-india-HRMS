import mongoose from 'mongoose';
import { assertEligibleEmployee } from '../services/employeeEligibility.js';
import { ProfileDocument } from '../models/ProfileDocument.js';
import { PayrollEntry } from '../models/PayrollEntry.js';
import { Employee } from '../models/Employee.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { recordAudit } from '../services/auditService.js';
import { storeDocumentFile, deleteStoredDocument, safeOriginalName } from '../services/fileStorageService.js';
import { User } from '../models/User.js';
import { DOCUMENT_TYPE } from '../utils/constants.js';

// Payslips are ProfileDocuments of type PAYSLIP: same private storage and the same
// owner-or-back-office download route (GET /documents/:id/download). The stored
// filename is never sent to clients.
const PUBLIC_FIELDS = '-storedFileName -storage';
const PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

function currentPeriodIST() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  return `${parts.find((p) => p.type === 'year').value}-${parts.find((p) => p.type === 'month').value}`;
}

const periodLabel = (period) => {
  const [y, m] = period.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};

/** GET /documents/payslips/me — only the signed-in employee's own payslips. */
export const listMyPayslips = asyncHandler(async (req, res) => {
  const employeeId = req.user.employeeId?._id;
  if (!employeeId) throw ApiError.forbidden('Only employees can view payslips.');
  const [payslips, entries] = await Promise.all([
    ProfileDocument.find({ employeeId, documentType: DOCUMENT_TYPE.PAYSLIP }).select(PUBLIC_FIELDS).sort({ payslipPeriod: -1 }).lean(),
    // Published payroll (net salary, published date and publisher); uploaded PDFs have none.
    PayrollEntry.find({ employeeId, status: 'PUBLISHED' }).select('period payslipDocumentId netPaise publishedAt publishedByName reference').lean(),
  ]);
  const byDoc = new Map(entries.map((e) => [String(e.payslipDocumentId), e]));
  res.setHeader('Cache-Control', 'private, no-store');
  sendSuccess(res, {
    data: payslips.map((p) => {
      const e = byDoc.get(String(p._id));
      return e ? { ...p, netPaise: e.netPaise, publishedAt: e.publishedAt, publishedByName: e.publishedByName, reference: e.reference } : p;
    }),
  });
});

/** GET /documents/payslips — back office; optional employeeId / year / month filters. */
export const listPayslips = asyncHandler(async (req, res) => {
  const { employeeId, year, month } = req.query;
  const filter = { documentType: DOCUMENT_TYPE.PAYSLIP };
  if (employeeId) {
    if (!mongoose.isValidObjectId(employeeId)) throw ApiError.badRequest('Invalid employee filter.');
    filter.employeeId = employeeId;
  }
  if (year && !/^\d{4}$/.test(String(year))) throw ApiError.badRequest('Invalid year filter.');
  if (month && !/^(0?[1-9]|1[0-2])$/.test(String(month))) throw ApiError.badRequest('Invalid month filter.');
  if (year && month) filter.payslipPeriod = `${year}-${String(month).padStart(2, '0')}`;
  else if (year) filter.payslipPeriod = { $regex: `^${year}-` };
  else if (month) filter.payslipPeriod = { $regex: `-${String(month).padStart(2, '0')}$` };

  const payslips = await ProfileDocument.find(filter)
    .select(PUBLIC_FIELDS)
    .populate({ path: 'employeeId', select: 'firstName lastName employeeCode' })
    .populate({ path: 'uploadedBy', select: 'email' })
    .sort({ payslipPeriod: -1, updatedAt: -1 })
    .limit(500)
    .lean();
  // The payroll reference, for payslips published from payroll (uploaded PDFs have none).
  const refs = await PayrollEntry.find({ payslipDocumentId: { $in: payslips.map((p) => p._id) } }).select('payslipDocumentId reference').lean();
  const refBy = new Map(refs.map((r) => [String(r.payslipDocumentId), r.reference]));
  res.setHeader('Cache-Control', 'private, no-store');
  sendSuccess(res, { data: payslips.map((p) => ({ ...p, reference: refBy.get(String(p._id)) || null })) });
});

/**
 * POST /documents/payslips — back office. Multipart: file (PDF), employeeId,
 * period (YYYY-MM), replace ('true' to overwrite that employee's payslip for the
 * period; otherwise an existing one is a 409 and nothing changes).
 */
export const uploadPayslip = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Please choose a PDF payslip to upload.');
  const { employeeId, period } = req.body;
  const replace = req.body.replace === 'true';
  if (!mongoose.isValidObjectId(employeeId)) throw ApiError.badRequest('Please select an employee.');
  if (!PERIOD_RE.test(period || '')) throw ApiError.badRequest('Please select the payslip month and year.');
  if (period > currentPeriodIST()) throw ApiError.badRequest('Payslips cannot be uploaded for a future month.');

  const employee = await Employee.findById(employeeId).select('firstName lastName');
  if (!employee) throw ApiError.badRequest('The selected employee could not be found.');
  await assertEligibleEmployee(employeeId); // no new payslips for administrative or inactive accounts

  // Written only after validation (GridFS; content checked against its type).
  const stored = await storeDocumentFile(req.file);
  let kept = false; // once a record points at the new file, it must never be deleted

  try {
    const fileFields = {
      uploadedBy: req.user._id,
      originalFileName: safeOriginalName(req.file.originalname, 'payslip.pdf'),
      ...stored,
      mimeType: req.file.mimetype,
      sizeBytes: req.file.size,
      status: 'APPROVED',
    };
    const key = { employeeId, documentType: DOCUMENT_TYPE.PAYSLIP, payslipPeriod: period };

    // Insert only if there's no payslip for this employee + month yet. Two uploads
    // racing for the same month: the unique index lets one insert; the other gets
    // a duplicate-key error and is treated exactly as "a payslip already exists".
    let existing = null;
    try {
      const result = await ProfileDocument.findOneAndUpdate(key, { $setOnInsert: { ...key, ...fileFields } }, { upsert: true, new: false, includeResultMetadata: true });
      existing = result.lastErrorObject?.updatedExisting ? result.value : null;
    } catch (err) {
      if (err?.code !== 11000) throw err;
      existing = await ProfileDocument.findOne(key);
      if (!existing) throw err;
    }
    let payslip;
    if (!existing) {
      kept = true;
      payslip = await ProfileDocument.findOne(key);
    } else if (!replace) {
      throw ApiError.conflict(`A payslip for ${periodLabel(period)} already exists for this employee. Choose "Replace" to overwrite it.`);
    } else {
      // The new file is already saved. Point the record at it ONLY if the record still
      // points at the file we read — so the old file is deleted only after the
      // replacement is stored and referenced, and two replacements racing can never
      // leave a file nobody points at.
      const previous = await ProfileDocument.findOneAndUpdate(
        { _id: existing._id, storedFileName: existing.storedFileName },
        { $set: fileFields },
        { new: false }
      );
      if (!previous) {
        throw ApiError.conflict('This payslip was just changed by someone else. Please check it and try again.');
      }
      kept = true;
      payslip = await ProfileDocument.findById(existing._id);
      await deleteStoredDocument(previous); // the replaced file, from wherever it was stored
    }

    const name = `${employee.firstName} ${employee.lastName || ''}`.trim();
    await recordAudit({
      actorId: req.user._id,
      action: existing ? 'PAYSLIP_REPLACED' : 'PAYSLIP_UPLOADED',
      targetType: 'ProfileDocument',
      targetId: payslip._id,
      description: `${existing ? 'Replaced' : 'Uploaded'} ${periodLabel(period)} payslip for ${name}`,
    });

    const data = payslip.toObject();
    delete data.storedFileName;
    delete data.storage;
    sendSuccess(res, { statusCode: existing ? 200 : 201, message: existing ? 'Payslip replaced.' : 'Payslip uploaded.', data });
  } catch (err) {
    if (!kept) await deleteStoredDocument(stored);
    throw err;
  }
});

/**
 * DELETE /documents/payslips/:id — Super Admin / HR. Permanently removes ONE payslip:
 * the record first (the employee can no longer list or download it), then its file
 * (GridFS, or a legacy disk file — already missing is fine). Refused while the payslip is
 * being published or if it was replaced meanwhile. A payroll entry that published it keeps
 * its financial history; only its link to the deleted file is cleared. Audited.
 */
export const deletePayslip = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Payslip not found.');
  const doc = await ProfileDocument.findOne({ _id: req.params.id, documentType: DOCUMENT_TYPE.PAYSLIP }).populate('employeeId', 'firstName lastName employeeCode').lean();
  if (!doc) throw ApiError.notFound('Payslip not found.');
  if (await PayrollEntry.exists({ payslipDocumentId: doc._id, status: 'PUBLISHING' })) throw ApiError.conflict('This payslip is being published right now. Try again in a moment.');
  // Only the exact version that was read (a replacement in between changes storedFileName).
  const removed = await ProfileDocument.deleteOne({ _id: doc._id, storedFileName: doc.storedFileName });
  if (!removed.deletedCount) throw ApiError.conflict('This payslip was just replaced or deleted. Reload and try again.');
  await deleteStoredDocument(doc); // never throws; a missing file is fine
  await PayrollEntry.updateMany({ payslipDocumentId: doc._id }, { $set: { payslipDocumentId: null } });
  const name = `${doc.employeeId?.firstName || ''} ${doc.employeeId?.lastName || ''}`.trim();
  const actor = await User.findById(req.user._id).select('email').lean();
  await recordAudit({
    actorId: req.user._id,
    action: 'PAYSLIP_DELETED',
    targetType: 'ProfileDocument',
    targetId: doc._id,
    description: `Deleted ${periodLabel(doc.payslipPeriod)} payslip for ${name}`,
    metadata: { employeeId: String(doc.employeeId?._id || doc.employeeId), period: doc.payslipPeriod, storage: doc.storage || 'disk', deletedBy: actor?.email },
  });
  sendSuccess(res, { message: 'Payslip deleted successfully.' });
});
