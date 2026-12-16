import sharp from 'sharp';
import { ProfilePhoto, PROFILE_PHOTO_MAX_BYTES } from '../models/ProfilePhoto.js';
import { ApiError } from '../utils/ApiError.js';

// Small, predictable memory use on Render's free instance: one image at a time, no cache.
sharp.concurrency(1);
sharp.cache(false);

export const PROFILE_PHOTO_EDGE = 512;
export const PROFILE_PHOTO_TARGET_BYTES = 45_000; // aim for 30–45 KB; never above PROFILE_PHOTO_MAX_BYTES
const EDGES = [512, 448, 384, 320]; // reduce resolution only if quality alone is not enough
const QUALITIES = [90, 86, 82, 76, 70, 64, 58, 52, 46]; // below 46 faces look smeared: refuse instead
const MAX_INPUT_PIXELS = 40_000_000; // refuses decompression bombs (a 40 MP phone photo is fine)
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp']);

/** The path the app uses for an employee's stored photo; `v` changes with every new photo. */
export const profilePhotoPath = (employeeId, version) => `/api/employees/${employeeId}/photo?v=${version}`;
export const isStoredPhotoPath = (value) => typeof value === 'string' && /^\/api\/employees\/[a-f0-9]{24}\/photo(\?|$)/.test(value);

/**
 * Validates and optimises an uploaded image: real JPG/PNG/WEBP content, orientation from
 * EXIF applied, fitted within 512 × 512 (aspect ratio kept, never enlarged), WebP, and the
 * smallest quality / size step that is ≤ 45 KB (or, failing that, ≤ 50 KB). All metadata
 * (EXIF, GPS, ICC) is dropped. Throws a 4xx ApiError if the image is not usable.
 */
export async function optimizeProfilePhoto(input) {
  let meta;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();
  } catch {
    throw ApiError.badRequest('This file is not a readable image. Please choose a JPG, PNG, or WEBP photo.');
  }
  if (!ACCEPTED_FORMATS.has(meta.format)) throw ApiError.badRequest('Profile picture must be a JPG, PNG, or WEBP image.');
  if ((meta.pages || 1) > 1) throw ApiError.badRequest('Animated images cannot be used as a profile picture.');

  let best = null;
  for (const edge of EDGES) {
    for (const quality of QUALITIES) {
      // eslint-disable-next-line no-await-in-loop
      const { data, info } = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
        .rotate() // EXIF orientation, then the tag is dropped with all other metadata
        .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality, effort: 4, smartSubsample: true })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= PROFILE_PHOTO_TARGET_BYTES) return { data, width: info.width, height: info.height, quality };
      if (data.length <= PROFILE_PHOTO_MAX_BYTES && !best) best = { data, width: info.width, height: info.height, quality };
    }
    if (best) return best;
  }
  throw new ApiError(422, 'This photo has too much fine detail to store at a good quality. Please choose a simpler photo (for example a plain background).');
}

/**
 * Stores the optimised photo as the employee's one current photo (replaced in place, in one
 * atomic write: the previous photo stays until this succeeds). Returns the new version.
 */
export async function saveProfilePhoto(employeeId, optimized) {
  if (!Buffer.isBuffer(optimized.data) || optimized.data.length === 0 || optimized.data.length > PROFILE_PHOTO_MAX_BYTES) {
    throw new ApiError(422, 'The optimised photo is larger than the 50 KB limit and was not stored.');
  }
  if (optimized.width > PROFILE_PHOTO_EDGE || optimized.height > PROFILE_PHOTO_EDGE) {
    throw new ApiError(422, 'The optimised photo is larger than 512 × 512 pixels and was not stored.');
  }
  const doc = await ProfilePhoto.findOneAndUpdate(
    { employeeId },
    {
      $set: { data: optimized.data, mimeType: 'image/webp', sizeBytes: optimized.data.length, width: optimized.width, height: optimized.height },
      $inc: { version: 1 },
    },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true, projection: { data: 0 } }
  );
  return doc.version;
}

/** The stored photo (binary included) or null. */
export function findProfilePhoto(employeeId) {
  return ProfilePhoto.findOne({ employeeId }).lean();
}
