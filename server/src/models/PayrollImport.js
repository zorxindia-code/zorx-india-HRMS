import mongoose from 'mongoose';

// One upload of HR's monthly payroll Excel: every row, its employee match and its
// validation result. Rows that match one employee become DRAFT payroll entries; the rest
// wait for HR to choose the employee. No full bank account number is stored.
const rowSchema = new mongoose.Schema(
  {
    rowNumber: Number,
    slNo: String,
    name: String,
    employeeCode: String,
    matchStatus: { type: String, enum: ['MATCHED', 'UNMATCHED', 'AMBIGUOUS', 'DUPLICATE', 'PUBLISHED', 'EXCLUDED'] },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    candidates: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Employee' }],
    values: { type: mongoose.Schema.Types.Mixed },
    issues: [{ _id: false, level: String, field: String, message: String }],
    entryId: { type: mongoose.Schema.Types.ObjectId, ref: 'PayrollEntry', default: null },
  },
  { _id: false }
);

const payrollImportSchema = new mongoose.Schema(
  {
    period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    fileName: String,
    sheet: String,
    headerRow: Number,
    mapped: { type: mongoose.Schema.Types.Mixed },
    fileIssues: [{ _id: false, level: String, field: String, message: String }],
    rows: [rowSchema],
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    uploadedByName: String,
  },
  { timestamps: true }
);
payrollImportSchema.index({ period: 1, createdAt: -1 });

export const PayrollImport = mongoose.model('PayrollImport', payrollImportSchema);
