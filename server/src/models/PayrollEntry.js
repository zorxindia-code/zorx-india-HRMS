import mongoose from 'mongoose';

// One employee's payroll for one month. Amounts are whole paise (integers: no rounding
// drift). Every amount is entered by Super Admin / HR — the app only adds them up; it
// never invents tax, deductions or formulas. Attendance figures are a snapshot taken
// from the Attendance Report and frozen when the payslip is published.
const lineSchema = new mongoose.Schema(
  {
    label: { type: String, required: true, trim: true, maxlength: 60 },
    amountPaise: { type: Number, required: true, min: 0, max: 1e11 },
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
    netPaise: Number,
    grossPaise: Number,
    reference: String,
    // The PDF that revision published (kept in GridFS for audit; never shown to employees).
    fileId: String,
    reason: String,
  },
  { _id: false }
);

const payrollEntrySchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    status: { type: String, enum: ['DRAFT', 'PUBLISHED'], default: 'DRAFT' },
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
