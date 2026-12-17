import { PayrollEntry } from '../models/PayrollEntry.js';
import { eligibleEmployeeFilter } from '../services/employeeEligibility.js';
import { Employee } from '../models/Employee.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { sendSuccess } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import * as payroll from '../services/payrollService.js';
import * as signatures from '../services/signatureService.js';
import { PayrollImport } from '../models/PayrollImport.js';
import { payrollTemplate } from '../services/payrollImportService.js';

const toPaise = (lines) => lines?.map((l) => ({ label: l.label, amountPaise: Math.round(l.amount * 100) }));

/** GET /payroll?period=YYYY-MM — active employees with this month's entry (if any). */
export const listPayroll = asyncHandler(async (req, res) => {
  const { period } = req.query;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period || '')) throw ApiError.badRequest('Please choose a valid month (YYYY-MM).');
  const [entries, employees] = await Promise.all([
    PayrollEntry.find({ period }).select('-revisions.fileId').lean(),
    // Eligible employees only (no administrative accounts, no inactive / resigned).
    eligibleEmployeeFilter().then((f) => Employee.find(f).select('firstName lastName employeeCode designation departmentId').populate('departmentId', 'name').sort({ firstName: 1, lastName: 1 }).lean()),
  ]);
  const byEmployee = new Map(entries.map((e) => [String(e.employeeId), { ...e, reviewState: payroll.reviewState(e), blockingErrors: payroll.blockingErrors(e).length }]))
  // Employees no longer eligible appear only with an already PUBLISHED payslip (history).
  const extraIds = entries.filter((e) => e.status === 'PUBLISHED' && !employees.some((x) => String(x._id) === String(e.employeeId))).map((e) => e.employeeId);
  const extra = extraIds.length ? await Employee.find({ _id: { $in: extraIds } }).select('firstName lastName employeeCode designation departmentId').populate('departmentId', 'name').lean() : [];
  const rows = [...employees, ...extra].map((e) => ({ employee: e, entry: byEmployee.get(String(e._id)) || null }));
  sendSuccess(res, { data: rows });
});

export const prepare = asyncHandler(async (req, res) => {
  const created = await payroll.prepareDrafts(req.body.period, req.body.employeeIds, req.user);
  sendSuccess(res, { message: created ? `${created} draft(s) prepared.` : 'Every selected employee already has an entry for this month.', data: { created } });
});

export const update = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Payroll entry not found.');
  const body = { ...req.body, earnings: toPaise(req.body.earnings), deductions: toPaise(req.body.deductions) };
  const saved = await payroll.updateDraft(req.params.id, body, req.user);
  sendSuccess(res, { message: 'Draft saved. Review it again before publishing.', data: { ...saved.toObject(), reviewState: payroll.reviewState(saved) } });
});

export const refreshAttendance = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Payroll entry not found.');
  sendSuccess(res, { message: 'Attendance figures refreshed.', data: await payroll.refreshAttendance(req.params.id) });
});

export const preview = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Payroll entry not found.');
  const { buffer, name } = await payroll.previewPdf(req.params.id, req.user);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}"`);
  res.send(buffer);
});

export const publish = asyncHandler(async (req, res) => {
  const results = await payroll.publishEntries(req.body.ids, req.user);
  const ok = results.filter((r) => r.ok).length;
  sendSuccess(res, { message: `${ok} of ${results.length} payslip(s) published.`, data: results });
});

export const revise = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Payroll entry not found.');
  sendSuccess(res, { message: 'Revision started. The employee keeps the current payslip until you publish the correction.', data: await payroll.startRevision(req.params.id, req.body.reason, req.user) });
});

/** GET /payroll/template — the Excel template in HR's existing column order. */
export const template = asyncHandler(async (req, res) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="ZORX-payroll-template.xlsx"');
  res.send(payrollTemplate());
});

const importView = (imp) => ({ ...(imp.toObject?.() ?? imp), summary: payroll.importSummary(imp) });

/** POST /payroll/imports (multipart: file, period) — parse, validate, match, draft. */
export const importExcel = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Choose the payroll Excel (.xlsx) file.');
  if (req.file.buffer.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') throw ApiError.badRequest('This is not an .xlsx file. Save it as "Excel Workbook (.xlsx)" and try again.');
  const imp = await payroll.importPayroll(req.file.buffer, req.file.originalname, req.body.period, req.user);
  sendSuccess(res, { statusCode: 201, message: 'Payroll imported. Review the drafts before publishing.', data: importView(imp) });
});

export const listImports = asyncHandler(async (req, res) => {
  const { period } = req.query;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period || '')) throw ApiError.badRequest('Please choose a valid month (YYYY-MM).');
  const imports = await PayrollImport.find({ period }).sort({ createdAt: -1 }).limit(5);
  sendSuccess(res, { data: imports.map(importView) });
});

export const matchRow = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Import not found.');
  sendSuccess(res, { message: 'Row matched and draft prepared.', data: importView(await payroll.resolveImportRow(req.params.id, req.params.rowNumber, req.body.employeeId, req.user)) });
});

export const review = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Payroll entry not found.');
  const e = await payroll.markReviewed(req.params.id, req.body, req.user);
  sendSuccess(res, { message: 'Marked as reviewed.', data: { ...e.toObject(), reviewState: payroll.reviewState(e) } });
});

export const remap = asyncHandler(async (req, res) => {
  if (!payroll.isObjectId(req.params.id)) throw ApiError.notFound('Payroll entry not found.');
  sendSuccess(res, { message: 'Employee mapping changed. Review the record again.', data: await payroll.remapEntry(req.params.id, req.body.employeeId, req.user) });
});

// ── The caller's OWN payslip signature (owner-only: there is no route to anyone else's) ──
export const mySignature = asyncHandler(async (req, res) => {
  sendSuccess(res, { data: await signatures.getOwnSignature(req.user) });
});

export const mySignatureImage = asyncHandler(async (req, res) => {
  const png = await signatures.getOwnSignatureImage(req.user);
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', 'inline; filename="signature.png"');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(png);
});

export const saveMySignature = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Choose a signature image (PNG with a transparent background).');
  const data = await signatures.saveOwnSignature(req.user, req.file.buffer, { signatoryName: req.body?.signatoryName, signatoryTitle: req.body?.signatoryTitle });
  sendSuccess(res, { message: 'Signature saved. It is added only to payslips you review and choose to sign.', data });
});

export const deleteMySignature = asyncHandler(async (req, res) => {
  await signatures.deleteOwnSignature(req.user);
  sendSuccess(res, { message: 'Signature removed. Payslips already published keep theirs.' });
});
