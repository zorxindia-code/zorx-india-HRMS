import mongoose from 'mongoose';
import { ProfileDocument } from '../models/ProfileDocument.js';
import { PayrollEntry } from '../models/PayrollEntry.js';
import { Employee } from '../models/Employee.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { recordAudit } from '../services/auditService.js';
import { storeDocumentFile, deleteStoredDocument, safeOriginalName } from '../services/fileStorageService.js';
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
    .limit(500);
  sendSuccess(res, { data: payslips });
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
