/**
 * Profile photo preparation in the browser, before upload.
 *
 * Phone photos are usually 3–6 MB, over the server's 2 MB limit, so uploads from a
 * phone used to be refused. Every photo is therefore decoded, scaled down to at most
 * PROFILE_PHOTO_MAX_EDGE pixels on its longest side and re-encoded as JPEG. That also
 * drops embedded metadata (EXIF, including GPS location). The server still checks
 * type, content and size; Cloudinary resizes again for display.
 */
export const PROFILE_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024; // the server's limit
export const PROFILE_PHOTO_MAX_EDGE = 1024;
export const PROFILE_PHOTO_MAX_INPUT_BYTES = 25 * 1024 * 1024; // refuse absurd files before decoding

/** Width and height that fit within `maxEdge`, keeping the aspect ratio (never upscales). */
export function fitWithin(width, height, maxEdge = PROFILE_PHOTO_MAX_EDGE) {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** A user-facing problem with the chosen file before any decoding, or null. */
export function photoFileProblem(file) {
  if (!file) return 'Please choose an image.';
  if (!PROFILE_PHOTO_TYPES.includes(file.type)) return 'Profile picture must be a JPG, PNG, or WEBP image.';
  if (file.size > PROFILE_PHOTO_MAX_INPUT_BYTES) return 'This image is too large. Please choose a photo under 25 MB.';
  return null;
}

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    // Applies the photo's EXIF orientation, so portraits from phones stay upright.
    return createImageBitmap(file, { imageOrientation: 'from-image' });
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Returns a JPEG File ready to upload, or throws an Error with a user-facing message.
 * A file the browser cannot decode as an image is refused here (not only on the server).
 */
export async function prepareProfilePhoto(file) {
  const problem = photoFileProblem(file);
  if (problem) throw new Error(problem);

  let image;
  try {
    image = await decode(file);
  } catch {
    throw new Error('This file could not be read as an image. Please choose a JPG, PNG, or WEBP photo.');
  }
  const size = fitWithin(image.width, image.height);
  if (!size) throw new Error('This file could not be read as an image.');

  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; // transparent PNG areas become white, not black
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(image, 0, 0, size.width, size.height);
  image.close?.();

  let blob = null;
  for (const quality of [0.86, 0.75, 0.6]) {
    blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (blob && blob.size <= PROFILE_PHOTO_MAX_BYTES) break;
  }
  if (!blob || blob.size > PROFILE_PHOTO_MAX_BYTES) throw new Error('This image could not be reduced below 2 MB. Please choose another photo.');

  const base = (file.name || 'photo').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'photo';
  return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
}

/** A photo stored by the server (`/api/employees/<id>/photo?v=<n>`): loaded with the signed-in session, never by URL. */
export function isPrivatePhotoRef(src) {
  return typeof src === 'string' && /^\/api\/employees\/[a-f0-9]{24}\/photo(\?v=\d+)?$/.test(src);
}
