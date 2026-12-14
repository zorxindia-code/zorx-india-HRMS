import mongoose from 'mongoose';
import { DOCUMENT_TYPE } from '../utils/constants.js';

const profileDocumentSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    documentType: { type: String, enum: Object.values(DOCUMENT_TYPE), required: true },
    originalFileName: { type: String, required: true },
    // Where the file is kept: 'gridfs' (MongoDB GridFS bucket "documents") or 'disk'
    // (server uploads directory). Missing = 'disk' — every record created before GridFS.
    storage: { type: String, enum: ['disk', 'gridfs'] },
    // GridFS file id, or the file name on disk — never a public URL, never sent to clients.
    storedFileName: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    status: { type: String, enum: ['PENDING', 'APPROVED', 'REJECTED'], default: 'PENDING' },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    rejectionReason: { type: String, default: '' },
    // PAYSLIP only: the pay month as 'YYYY-MM'.
    payslipPeriod: { type: String, default: null },
  },
  {
    timestamps: true,
    // Where and under which name a file is stored is internal: never sent to clients.
    toJSON: {
      transform: (doc, ret) => {
        delete ret.storedFileName;
        delete ret.storage;
        return ret;
      },
    },
  }
);

profileDocumentSchema.index({ employeeId: 1, createdAt: -1 });
// At most one payslip per employee and month, even when two uploads race (the upload
// treats a duplicate-key error exactly like "a payslip already exists"). Built on startup:
// a NEW production index — listed in docs/STORAGE_DEPLOYMENT_CHECKLIST.md.
profileDocumentSchema.index(
  { employeeId: 1, payslipPeriod: 1 },
  { unique: true, partialFilterExpression: { documentType: 'PAYSLIP' }, name: 'one_payslip_per_employee_month' }
);

export const ProfileDocument = mongoose.model('ProfileDocument', profileDocumentSchema);
