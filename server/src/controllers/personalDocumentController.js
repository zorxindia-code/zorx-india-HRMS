import mongoose from 'mongoose';
import multer from 'multer';
import { ProfileDocument } from '../models/ProfileDocument.js';
import { Employee } from '../models/Employee.js';
import { User } from '../models/User.js';
import { ProfilePhoto } from '../models/ProfilePhoto.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { recordAudit } from '../services/auditService.js';
import { storeDocumentFile, deleteStoredDocument, assertContentMatchesType, safeOriginalName } from '../services/fileStorageService.js';
import { optimizePersonalDocument, PERSONAL_DOCUMENT_UPLOAD_MAX_BYTES, PERSONAL_DOCUMENT_MAX_BYTES, PERSONAL_DOCUMENT_TARGET_BYTES } from '../services/documentOptimizer.js';
import { ADMINISTRATIVE_ROLES } from '../services/employeeEligibility.js';
import { storageUsage, uploadLimitBytes } from '../services/storageGuard.js';
import { DOCUMENT_TYPE, PERSONAL_DOCUMENT_CATEGORY } from '../utils/constants.js';

// Personal documents are managed by HR / Super Admin only (routes enforce the role).
// Payslips share the same storage but are never touched here.
const NOT_PAYSLIP = { documentType: { $ne: DOCUMENT_TYPE.PAYSLIP } };
const ACCEPTED = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);

export const personalDocumentUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => (ACCEPTED.has(file.mimetype) ? cb(null, true) : cb(ApiError.badRequest('Allowed formats: PDF, JPG, PNG or WEBP.'))),
  limits: { fileSize: PERSONAL_DOCUMENT_UPLOAD_MAX_BYTES, files: 1, fields: 10, fieldSize: 2000 },
}).single('file');

export function handlePersonalDocumentUpload(req, res, next) {
  personalDocumentUpload(req, res, (err) => {
    if (!err) return next();
    if (err instanceof ApiError) return next(err);
    if (err.code === 'LIMIT_FILE_SIZE') return next(ApiError.badRequest('The selected file is larger than 15 MB. Please choose a smaller scan.'));
    return next(ApiError.badRequest('Could not read the uploaded file.'));
  });
}

const label = (category) => PERSONAL_DOCUMENT_CATEGORY[category]?.label || 'Document';
const describe = (doc) => doc.title || label(doc.category) || doc.documentType.replace(/_/g, ' ').toLowerCase();

function parseDate(value, name) {
  if (value === undefined || value === null || value === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw ApiError.badRequest(`${name} must be a date (YYYY-MM-DD).`);
  const d = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`${name} is not a valid date.`);
  return d;
}

/** Validated metadata from the form (never taken from the request as a whole). */
function readMetadata(body) {
  const category = String(body.category || '');
  if (!Object.prototype.hasOwnProperty.call(PERSONAL_DOCUMENT_CATEGORY, category)) throw ApiError.badRequest('Choose a document category.');
  const title = String(body.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (category === 'OTHER_DOCUMENT' && !title) throw ApiError.badRequest('Enter a title for this document.');
  const issueDate = parseDate(body.issueDate, 'Issue date');
  const expiryDate = parseDate(body.expiryDate, 'Expiry date');
  if (issueDate && expiryDate && expiryDate < issueDate) throw ApiError.badRequest('Expiry date cannot be before the issue date.');
  const remarks = String(body.remarks || '').trim().slice(0, 500);
  return { category, title: title || label(category), issueDate, expiryDate, remarks };
}

/** The employee the document belongs to; never an administrative-only account. */
async function findEmployee(employeeId) {
  const employee = mongoose.isValidObjectId(employeeId) ? await Employee.findById(employeeId).select('firstName lastName userId').lean() : null;
  if (!employee) throw ApiError.notFound('Employee not found.');
  const user = employee.userId ? await User.findById(employee.userId).select('role').lean() : null;
  if (user && ADMINISTRATIVE_ROLES.includes(user.role)) throw ApiError.badRequest('Personal documents are kept for employees, not administrative accounts.');
  return employee;
}

async function prepareFile(req) {
  if (!req.file) throw ApiError.badRequest('Select a file to upload.');
  assertContentMatchesType(req.file); // real bytes, whatever the browser claimed
  const out = await optimizePersonalDocument(req.file);
  if (out.sizeBytes > PERSONAL_DOCUMENT_MAX_BYTES) throw new ApiError(422, 'The stored document would be larger than 2 MB.');
  return out;
}

const UPLOADER = { path: 'uploadedBy', select: 'role employeeId', populate: { path: 'employeeId', select: 'firstName lastName' } };

function shape(doc) {
  const d = doc.toJSON ? doc.toJSON() : { ...doc };
  delete d.storedFileName;
  delete d.storage;
  const by = d.uploadedBy;
  d.uploadedByName = by?.employeeId ? `${by.employeeId.firstName || ''} ${by.employeeId.lastName || ''}`.trim() : by?.role === 'SUPER_ADMIN' ? 'Super Admin' : '';
  d.uploadedBy = by?._id || by;
  d.categoryLabel = d.category ? label(d.category) : d.documentType.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
  return d;
}

/** GET /documents/employee/:employeeId — the employee's documents plus their storage totals. */
export const listEmployeeDocuments = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.employeeId)) throw ApiError.notFound('Employee not found.');
  const docs = await ProfileDocument.find({ employeeId: req.params.employeeId, ...NOT_PAYSLIP }).populate(UPLOADER).sort({ createdAt: -1 });
  const data = docs.map(shape);
  sendSuccess(res, { data, meta: { count: data.length, totalBytes: data.reduce((n, d) => n + (d.sizeBytes || 0), 0) } });
});

/** POST /documents/employee/:employeeId — HR adds a personal document. */
export const uploadEmployeeDocument = asyncHandler(async (req, res) => {
  const employee = await findEmployee(req.params.employeeId);
  const meta = readMetadata(req.body);
  const file = await prepareFile(req);
  // Storage check (400 MB guard, incoming size included) happens inside storeDocumentFile.
  const stored = await storeDocumentFile({ buffer: file.buffer, mimetype: file.mimeType, size: file.sizeBytes });
  let doc;
  try {
    doc = await ProfileDocument.create({
      employeeId: employee._id,
      uploadedBy: req.user._id,
      documentType: PERSONAL_DOCUMENT_CATEGORY[meta.category].documentType,
      ...meta,
      originalFileName: safeOriginalName(file.fileName),
      ...stored,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      originalSizeBytes: file.originalSizeBytes,
      status: 'APPROVED',
      reviewedBy: req.user._id,
      reviewedAt: new Date(),
    });
  } catch (err) {
    await deleteStoredDocument(stored); // nothing points at it
    throw err;
  }
  await recordAudit({
    actorId: req.user._id,
    action: 'PERSONAL_DOCUMENT_UPLOADED',
    targetType: 'ProfileDocument',
    targetId: doc._id,
    description: `Added "${meta.title}" for ${employee.firstName} ${employee.lastName} (${file.sizeBytes} bytes)`,
  });
  await doc.populate(UPLOADER);
  sendSuccess(res, { statusCode: 201, message: 'Document saved.', data: shape(doc) });
});

/** PUT /documents/:id/file — replace the file; the old one is removed only after the swap. */
export const replaceDocumentFile = asyncHandler(async (req, res) => {
  const current = mongoose.isValidObjectId(req.params.id) ? await ProfileDocument.findOne({ _id: req.params.id, ...NOT_PAYSLIP }) : null;
  if (!current) throw ApiError.notFound('Document not found.');
  const employee = await findEmployee(current.employeeId);
  const file = await prepareFile(req);
  const stored = await storeDocumentFile({ buffer: file.buffer, mimetype: file.mimeType, size: file.sizeBytes });
  let updated;
  try {
    // Only if the record still points at the file we read: a concurrent replace or delete wins cleanly.
    updated = await ProfileDocument.findOneAndUpdate(
      { _id: current._id, storedFileName: current.storedFileName, ...NOT_PAYSLIP },
      {
        $set: {
          ...stored,
          originalFileName: safeOriginalName(file.fileName),
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          originalSizeBytes: file.originalSizeBytes,
          uploadedBy: req.user._id,
          status: 'APPROVED',
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          rejectionReason: '',
        },
      },
      { new: true }
    ).populate(UPLOADER);
  } catch (err) {
    await deleteStoredDocument(stored);
    throw err;
  }
  if (!updated) {
    await deleteStoredDocument(stored);
    throw ApiError.conflict('This document was just changed or deleted. Please refresh and try again.');
  }
  await deleteStoredDocument(current); // the previous file, now unreferenced
  await recordAudit({
    actorId: req.user._id,
    action: 'PERSONAL_DOCUMENT_REPLACED',
    targetType: 'ProfileDocument',
    targetId: current._id,
    description: `Replaced "${describe(current)}" for ${employee.firstName} ${employee.lastName} (${file.sizeBytes} bytes)`,
  });
  sendSuccess(res, { message: 'Document replaced.', data: shape(updated) });
});

/** DELETE /documents/:id — removes exactly this document and its stored file. */
export const deleteEmployeeDocument = asyncHandler(async (req, res) => {
  const doc = mongoose.isValidObjectId(req.params.id) ? await ProfileDocument.findOneAndDelete({ _id: req.params.id, ...NOT_PAYSLIP }) : null;
  if (!doc) throw ApiError.notFound('Document not found.');
  await deleteStoredDocument(doc);
  const employee = await Employee.findById(doc.employeeId).select('firstName lastName').lean();
  await recordAudit({
    actorId: req.user._id,
    action: 'PERSONAL_DOCUMENT_DELETED',
    targetType: 'ProfileDocument',
    targetId: doc._id,
    description: `Deleted "${describe(doc)}" for ${employee ? `${employee.firstName} ${employee.lastName}` : 'an employee'}`,
  });
  sendSuccess(res, { message: 'Document deleted.', data: { _id: doc._id } });
});

/** GET /documents/storage — document storage per employee and overall (sizes only). */
export const documentStorageSummary = asyncHandler(async (req, res) => {
  const [perEmployee, payslips, photos, usage] = await Promise.all([
    ProfileDocument.aggregate([
      { $match: NOT_PAYSLIP },
      { $group: { _id: '$employeeId', count: { $sum: 1 }, totalBytes: { $sum: '$sizeBytes' } } },
      { $lookup: { from: 'employees', localField: '_id', foreignField: '_id', as: 'e', pipeline: [{ $project: { firstName: 1, lastName: 1 } }] } },
      { $project: { _id: 0, employeeId: '$_id', count: 1, totalBytes: 1, name: { $trim: { input: { $concat: [{ $ifNull: [{ $first: '$e.firstName' }, ''] }, ' ', { $ifNull: [{ $first: '$e.lastName' }, ''] }] } } } } },
      { $sort: { totalBytes: -1 } },
    ]),
    ProfileDocument.aggregate([{ $match: { documentType: DOCUMENT_TYPE.PAYSLIP } }, { $group: { _id: null, count: { $sum: 1 }, totalBytes: { $sum: '$sizeBytes' } } }]),
    ProfilePhoto.aggregate([{ $group: { _id: null, count: { $sum: 1 }, totalBytes: { $sum: '$sizeBytes' } } }]),
    storageUsage().catch(() => null),
  ]);
  const documents = perEmployee.reduce((a, e) => ({ count: a.count + e.count, totalBytes: a.totalBytes + e.totalBytes }), { count: 0, totalBytes: 0 });
  sendSuccess(res, {
    data: {
      perEmployee,
      documents,
      payslips: { count: payslips[0]?.count || 0, totalBytes: payslips[0]?.totalBytes || 0 },
      profilePhotos: { count: photos[0]?.count || 0, totalBytes: photos[0]?.totalBytes || 0 },
      database: usage ? { usedBytes: usage.bytes, uploadLimitBytes: uploadLimitBytes() } : null,
      limits: { maxDocumentBytes: PERSONAL_DOCUMENT_MAX_BYTES, targetDocumentBytes: PERSONAL_DOCUMENT_TARGET_BYTES, maxUploadBytes: PERSONAL_DOCUMENT_UPLOAD_MAX_BYTES },
    },
  });
});
