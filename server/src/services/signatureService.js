import crypto from 'node:crypto';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { StaffSignature, SIGNATURE_MAX_BYTES } from '../models/StaffSignature.js';
import { User } from '../models/User.js';
import { assertStorageAvailable, recordStoredBytes } from './storageGuard.js';
import { recordAudit } from './auditService.js';
import { ApiError } from '../utils/ApiError.js';

sharp.concurrency(1);
sharp.cache(false);

const MAX_INPUT_PIXELS = 12_000_000;
const MAX_W = 600;
const MAX_H = 300;

/** "Safna ." → "Safna": drops a placeholder "." surname. */
function cleanName(first, last) {
  return [first, last]
    .map((s) => String(s || '').trim())
    .filter((s) => s && !/^\.+$/.test(s))
    .join(' ');
}

/**
 * A signature image as stored: real PNG/WebP content WITH transparency (a photo of
 * paper is refused: the background must already be removed), trimmed to its strokes,
 * fitted within 600 × 300, metadata dropped, saved as PNG ≤ 150 KB.
 */
export async function normalizeSignature(input) {
  let meta;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();
  } catch {
    throw ApiError.badRequest('This file is not a readable image.');
  }
  if (!['png', 'webp'].includes(meta.format)) throw ApiError.badRequest('Upload the signature as a PNG (or WebP) with a transparent background.');
  if (!meta.hasAlpha) throw ApiError.badRequest('The signature must have a transparent background (no paper behind it).');
  let png;
  try {
    png = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .trim({ threshold: 1 })
      .resize({ width: MAX_W, height: MAX_H, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch {
    throw ApiError.badRequest('The image looks empty: no signature strokes were found.');
  }
  if (png.length > SIGNATURE_MAX_BYTES) throw ApiError.badRequest('The signature image is too large after processing (over 150 KB). Crop it closer to the strokes.');
  const out = await sharp(png).metadata();
  return { data: png, width: out.width, height: out.height, sizeBytes: png.length, sha256: crypto.createHash('sha256').update(png).digest('hex') };
}

const publicMeta = (s) =>
  s && { signatoryName: s.signatoryName, signatoryTitle: s.signatoryTitle, width: s.width, height: s.height, sizeBytes: s.sizeBytes, version: s.version, updatedAt: s.updatedAt };

/** The caller's own signature details (never another user's), or null. */
export async function getOwnSignature(actor) {
  return publicMeta(await StaffSignature.findOne({ userId: actor._id }).select('-data').lean());
}

/** The caller's own signature image (PNG bytes), for their own preview only. */
export async function getOwnSignatureImage(actor) {
  const s = await StaffSignature.findOne({ userId: actor._id }).select('data').lean();
  if (!s) throw ApiError.notFound('You have no signature on file.');
  return Buffer.from(s.data.buffer || s.data);
}

/** Saves or replaces the caller's OWN signature. Replacing bumps the version. */
export async function saveOwnSignature(actor, buffer, { signatoryName, signatoryTitle } = {}) {
  const img = await normalizeSignature(buffer);
  await assertStorageAvailable(img.sizeBytes);
  const user = await User.findById(actor._id).select('employeeId').populate('employeeId', 'firstName lastName designation').lean();
  const name = String(signatoryName || '').trim() || cleanName(user?.employeeId?.firstName, user?.employeeId?.lastName) || 'HR';
  const title = String(signatoryTitle || '').trim() || user?.employeeId?.designation || 'HR';
  const saved = await StaffSignature.findOneAndUpdate(
    { userId: actor._id },
    { $set: { ...img, employeeId: user?.employeeId?._id || null, signatoryName: name.slice(0, 60), signatoryTitle: title.slice(0, 60) }, $inc: { version: 1 } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: false }
  ).select('-data').lean();
  recordStoredBytes(img.sizeBytes);
  await recordAudit({ actorId: actor._id, action: saved.version > 1 ? 'SIGNATURE_REPLACED' : 'SIGNATURE_UPLOADED', targetType: 'StaffSignature', targetId: saved._id, description: `Saved own payslip signature (${saved.signatoryName}, ${saved.signatoryTitle})` });
  return publicMeta(saved);
}

/** Removes the caller's OWN signature. Payslips already published keep theirs (inside the PDF). */
export async function deleteOwnSignature(actor) {
  const removed = await StaffSignature.findOneAndDelete({ userId: actor._id }).select('_id signatoryName').lean();
  if (!removed) throw ApiError.notFound('You have no signature on file.');
  await recordAudit({ actorId: actor._id, action: 'SIGNATURE_REMOVED', targetType: 'StaffSignature', targetId: removed._id, description: `Removed own payslip signature (${removed.signatoryName})` });
}

/**
 * The signature to apply when `actor` reviews a payslip with "add my signature".
 * Bound to the authenticated account: only the reviewer's own signature, never anyone else's.
 */
export async function signatureForReview(actor) {
  const s = await StaffSignature.findOne({ userId: actor._id }).select('_id version signatoryName signatoryTitle').lean();
  if (!s) throw ApiError.badRequest('You have no signature on file. Add your signature first, or review without it.');
  return s;
}

/**
 * The reviewer's signature, ready for the PDF (RGB + alpha, deflated), if the review of
 * this exact version was signed and the signature has not been replaced since.
 * Returns { ok: false, reason } when it no longer matches.
 */
export async function signatureForPdf(review) {
  const sig = review?.signature;
  if (!sig?.applied) return { ok: true, image: null };
  const s = await StaffSignature.findOne({ _id: sig.signatureId, userId: review.reviewedBy }).lean();
  if (!s) return { ok: false, reason: 'The reviewer removed their signature after reviewing. Review it again.' };
  if (s.version !== sig.signatureVersion) return { ok: false, reason: 'The reviewer replaced their signature after reviewing. Review it again.' };
  return { ok: true, image: await pdfImagePlanes(Buffer.from(s.data.buffer || s.data)) };
}

/**
 * PNG → the PDF's image planes: RGB (ink colour, lightly quantised so it compresses well;
 * shape and transparency untouched) and an 8-bit alpha soft mask, both deflated.
 */
export async function pdfImagePlanes(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const n = info.width * info.height;
  const rgb = Buffer.alloc(n * 3);
  const alpha = Buffer.alloc(n);
  const q = (v) => Math.min(255, Math.round(v / 24) * 24);
  for (let i = 0; i < n; i++) {
    const a = data[i * 4 + 3];
    alpha[i] = a;
    if (a === 0) continue; // colour under full transparency is never seen
    rgb[i * 3] = q(data[i * 4]);
    rgb[i * 3 + 1] = q(data[i * 4 + 1]);
    rgb[i * 3 + 2] = q(data[i * 4 + 2]);
  }
  return { width: info.width, height: info.height, rgb: zlib.deflateSync(rgb, { level: 9 }), alpha: zlib.deflateSync(alpha, { level: 9 }) };
}
