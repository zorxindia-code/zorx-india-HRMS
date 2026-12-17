import mongoose from 'mongoose';

export const SIGNATURE_MAX_BYTES = 150_000;

/**
 * A back-office user's OWN handwritten signature (transparent PNG), used only on
 * payslips that this same user reviews and explicitly chooses to sign. One per
 * login account; only the owner can upload, view, replace or remove it. Never
 * served publicly and never in Git or the frontend bundle.
 */
const staffSignatureSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', default: null },
    data: { type: Buffer, required: true },
    mimeType: { type: String, enum: ['image/png'], default: 'image/png' },
    sizeBytes: { type: Number, required: true, max: SIGNATURE_MAX_BYTES },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    sha256: { type: String, required: true },
    // Bumped on every replacement: a payslip reviewed with an older signature must be reviewed again.
    version: { type: Number, default: 1 },
    signatoryName: { type: String, required: true, trim: true, maxlength: 60 },
    signatoryTitle: { type: String, required: true, trim: true, maxlength: 60 },
  },
  { timestamps: true }
);

staffSignatureSchema.index({ userId: 1 }, { unique: true, name: 'one_signature_per_user' });

export const StaffSignature = mongoose.model('StaffSignature', staffSignatureSchema);
