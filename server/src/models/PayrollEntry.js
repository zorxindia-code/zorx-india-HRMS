import mongoose from 'mongoose';

// One employee's payroll for one month. Amounts are whole paise (integers: no rounding
// drift). Every amount is entered by Super Admin / HR — the app only adds them up; it
// never invents tax, deductions or formulas. Attendance figures are a snapshot taken
// from the Attendance Report and frozen when the payslip is published.
const lineSchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 60 },
    // ≥ 0 is enforced for HR-entered lines by the request validator; imported Excel values
    // are stored exactly as written (a negative fine is flagged for HR, not refused here).
    amountPaise: { type: Number, required: true, min: -1e11, max: 1e11 },
  },
  { _id: false }
);

const attendanceSnapshotSchema = new mongoose.Schema(
  {
    workingDays: Number,
    presentDays: Number,
    lateDays: Number,
    halfDays: Number,
    absentDays: Number,
    leaveDays: Number,
    lopDays: Number,
    holidays: Number,
    weeklyOffs: Number,
    lateMinutes: Number,
    earlyCheckoutMinutes: Number,
    overtimeMinutes: Number,
    takenAt: Date,
  },
  { _id: false }
);

const revisionSchema = new mongoose.Schema(
  {
    revision: Number,
    publishedAt: Date,
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    publishedByName: String,
    reviewedByName: String,
    reviewedAt: Date,
    // The reviewer signed this revision with their own stored signature (name/title as printed).
    signedByName: String,
    signedByTitle: String,
    signedAt: Date,
    adjustmentReason: String,
    netPaise: Number,
    grossPaise: Number,
    reference: String,
    previousFileId: String, // the file the employee saw before (e.g. an uploaded PDF), kept for audit
    // The PDF that revision published (kept in GridFS for audit; never shown to employees).
    fileId: String,
    reason: String,
  },
  { _id: false }
);

// code CONSISTENCY = a totals mismatch, the only kind HR may approve as an audited adjustment.
const issueSchema = new mongoose.Schema({ level: { type: String, enum: ['error', 'warning'] }, field: String, message: String, code: String }, { _id: false });

// Values exactly as approved in HR's Excel sheet (source EXCEL). Money in paise.
const excelSchema = new mongoose.Schema(
  {
    rowNumber: Number,
    sheetName: String, // NAME as written in the sheet
    basicPaise: Number, // reference only: never added to the totals
    workingDays: Number,
    leave: Number,
    np: String, // kept as written until HR confirms what NP means
    grossPaise: Number,
    otHours: Number,
    otAllowancePaise: Number,
    punchingFinePaise: Number,
    otherFinePaise: Number,
    totalDeductionPaise: Number,
    netPaise: Number,
  },
  { _id: false }
);

// Bank details for the payslip. The full account number is never stored.
const bankSchema = new mongoose.Schema({ name: String, accountMasked: String, accountLast4: String, ifsc: String, branch: String }, { _id: false });

const payrollEntrySchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    // PUBLISHING: claimed by a publish request (released on failure; reclaimable after 5 min).
    status: { type: String, enum: ['DRAFT', 'PUBLISHING', 'PUBLISHED'], default: 'DRAFT' },
    publishingAt: { type: Date, default: null },
    lastPublishError: { type: String, default: '' },
    source: { type: String, enum: ['MANUAL', 'EXCEL'], default: 'MANUAL' },
    importId: { type: mongoose.Schema.Types.ObjectId, ref: 'PayrollImport', default: null },
    excel: { type: excelSchema, default: undefined },
    bank: { type: bankSchema, default: undefined },
    issues: { type: [issueSchema], default: [] }, // validation of the current values; errors block publishing
    // The values exactly as extracted from the Excel file (never changed by edits).
    excelOriginal: { type: excelSchema, default: undefined },
    bankOriginal: { type: bankSchema, default: undefined },
    // Every saved change bumps the version and resets the review: only the version HR
    // reviewed can be published (checked atomically when publishing).
    version: { type: Number, default: 1 },
    review: {
      status: { type: String, enum: ['PENDING', 'REVIEWED'], default: 'PENDING' },
      reviewedVersion: { type: Number, default: null },
      reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      reviewedByName: { type: String, default: '' },
      reviewedAt: { type: Date, default: null },
      // The reviewer chose to sign THIS version with their own signature (StaffSignature of
      // reviewedBy). Cleared with the rest of the review by any edit (resetReview).
      signature: {
        applied: { type: Boolean, default: false },
        signatureId: { type: mongoose.Schema.Types.ObjectId, ref: 'StaffSignature', default: null },
        signatureVersion: { type: Number, default: null },
        name: { type: String, default: '' },
        title: { type: String, default: '' },
        signedAt: { type: Date, default: null },
      },
    },
    // An approved, audited exception for a totals mismatch (reason required).
    adjustment: {
      reason: { type: String, default: '' },
      approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      approvedByName: { type: String, default: '' },
      approvedAt: { type: Date, default: null },
      version: { type: Number, default: null },
    },
    preparedByName: { type: String, default: '' },
    revision: { type: Number, default: 1 },
    reference: { type: String, default: '' },

    payableDays: { type: Number, default: null, min: 0, max: 31 },
    attendance: { type: attendanceSnapshotSchema, default: () => ({}) },
    earnings: { type: [lineSchema], default: [] },
    deductions: { type: [lineSchema], default: [] },
    grossPaise: { type: Number, default: 0 },
    deductionsPaise: { type: Number, default: 0 },
    netPaise: { type: Number, default: 0 },
    paymentDate: { type: Date, default: null },
    paymentStatus: { type: String, enum: ['PENDING', 'PAID'], default: 'PENDING' },
    notes: { type: String, default: '', maxlength: 300 },

    // Employee details as printed (frozen at publish).
    employeeSnapshot: {
      name: String,
      code: String,
      department: String,
      designation: String,
      joiningDate: Date,
    },

    preparedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    publishedAt: { type: Date, default: null },
    publishedByName: { type: String, default: '' },
    revisionReason: { type: String, default: '' }, // why the current revision was opened
    payslipDocumentId: { type: mongoose.Schema.Types.ObjectId, ref: 'ProfileDocument', default: null },
    revisions: { type: [revisionSchema], default: [] },
  },
  { timestamps: true }
);

// One payroll entry per employee and month; corrections are revisions of it.
payrollEntrySchema.index({ employeeId: 1, period: 1 }, { unique: true, name: 'one_payroll_per_employee_month' });
payrollEntrySchema.index({ period: 1, status: 1 });

export const PayrollEntry = mongoose.model('PayrollEntry', payrollEntrySchema);
