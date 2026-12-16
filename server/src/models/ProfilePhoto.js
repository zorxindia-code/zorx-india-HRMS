import mongoose from 'mongoose';

/**
 * The one current profile photo of an employee, stored in MongoDB (no external service,
 * nothing on the server's temporary disk). Only the final optimised image is kept: WebP,
 * at most 512 × 512 pixels and 50 000 bytes. A new upload replaces it in place, so the
 * collection never grows beyond one small document per employee.
 */
export const PROFILE_PHOTO_MAX_BYTES = 50_000;

const profilePhotoSchema = new mongoose.Schema(
  {
    employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Employee', required: true },
    data: { type: Buffer, required: true },
    mimeType: { type: String, enum: ['image/webp'], default: 'image/webp' },
    sizeBytes: { type: Number, required: true, min: 1, max: PROFILE_PHOTO_MAX_BYTES },
    width: { type: Number, required: true, min: 1, max: 512 },
    height: { type: Number, required: true, min: 1, max: 512 },
    version: { type: Number, required: true, min: 1 },
  },
  { timestamps: true }
);

profilePhotoSchema.index({ employeeId: 1 }, { unique: true, name: 'one_photo_per_employee' });

export const ProfilePhoto = mongoose.model('ProfilePhoto', profilePhotoSchema);
