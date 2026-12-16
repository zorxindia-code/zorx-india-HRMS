import sharp from 'sharp';
import { ApiError } from '../utils/ApiError.js';

// Personal documents (Aadhaar, passport, certificates…): stored at most 2 000 000 bytes,
// aiming for ≤ 500 KB. Scans and photos are re-encoded; PDFs are kept exactly as they are.
export const PERSONAL_DOCUMENT_MAX_BYTES = 2_000_000;
export const PERSONAL_DOCUMENT_TARGET_BYTES = 500_000;
export const PERSONAL_DOCUMENT_UPLOAD_MAX_BYTES = 15 * 1024 * 1024; // the original HR selects

// 2200 px on the long side ≈ A4 at 190 dpi: small print, seals, QR codes and barcodes stay
// readable. Smaller steps only when a scan will not fit otherwise.
const EDGES = [2200, 1800, 1500];
const QUALITIES = [85, 78, 72, 66, 60];
const MAX_INPUT_PIXELS = 60_000_000;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const mb = (n) => `${(n / 1_000_000).toFixed(1)} MB`;

/** What a PDF is, from its bytes (no parsing beyond simple markers). */
export function inspectPdf(buffer) {
  const head = buffer.subarray(0, 5).toString('latin1');
  const text = buffer.toString('latin1');
  return {
    valid: head === '%PDF-' && text.slice(-2048).includes('%%EOF'),
    signed: /\/ByteRange\s*\[/.test(text) && /\/Type\s*\/Sig\b|\/FT\s*\/Sig\b/.test(text),
    encrypted: /\/Encrypt\s/.test(text),
  };
}

/**
 * Returns the file to store: { buffer, mimeType, fileName, sizeBytes, originalSizeBytes, optimized }.
 * Images: orientation applied, white background, fitted within 2200 px (never enlarged),
 * JPEG with metadata (EXIF, GPS) removed, the first quality step ≤ 500 KB, else the best ≤ 2 MB.
 * PDFs: stored unchanged (text, vectors, pages and digital signatures stay exactly as issued);
 * a PDF over 2 MB is refused with a clear explanation. Throws 400 / 422 ApiErrors.
 */
export async function optimizePersonalDocument({ buffer, mimetype, originalname }) {
  const baseName = String(originalname || 'document').replace(/\.[^.]*$/, '') || 'document';

  if (mimetype === 'application/pdf') {
    const pdf = inspectPdf(buffer);
    if (!pdf.valid) throw ApiError.badRequest('This PDF is damaged or incomplete. Please upload the complete file.');
    if (buffer.length > PERSONAL_DOCUMENT_MAX_BYTES) {
      if (pdf.signed) {
        throw new ApiError(422, `This digitally signed PDF is ${mb(buffer.length)}. Signed PDFs are never changed (that would invalidate the signature), and the limit is 2 MB. Please ask the issuer for a smaller copy.`);
      }
      throw new ApiError(422, `This PDF is ${mb(buffer.length)}; the limit is 2 MB. PDFs are kept unchanged so their text stays exact. Please scan at 150–200 dpi, or upload the pages as JPG/PNG photos, which are reduced automatically.`);
    }
    return { buffer, mimeType: 'application/pdf', fileName: `${baseName}.pdf`, sizeBytes: buffer.length, originalSizeBytes: buffer.length, optimized: false, signed: pdf.signed, encrypted: pdf.encrypted };
  }

  if (!IMAGE_TYPES.has(mimetype)) throw ApiError.badRequest('Allowed formats: PDF, JPG, PNG or WEBP.');
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();
  } catch {
    throw ApiError.badRequest('This file is not a readable image. Please upload a PDF, JPG, PNG or WEBP file.');
  }
  if (!['jpeg', 'png', 'webp'].includes(meta.format) || (meta.pages || 1) > 1) {
    throw ApiError.badRequest('Allowed formats: PDF, JPG, PNG or WEBP (single image).');
  }

  let fallback = null;
  for (const edge of EDGES) {
    // Decode, orient and resize once per size step; only the JPEG encoding repeats.
    // eslint-disable-next-line no-await-in-loop
    const { data: pixels, info } = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize(edge, edge, { fit: 'inside', withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (const quality of QUALITIES) {
      // eslint-disable-next-line no-await-in-loop
      const out = await sharp(pixels, { raw: { width: info.width, height: info.height, channels: info.channels } })
        .jpeg({ quality, mozjpeg: true, chromaSubsampling: '4:4:4' })
        .toBuffer();
      if (out.length <= PERSONAL_DOCUMENT_TARGET_BYTES) {
        return { buffer: out, mimeType: 'image/jpeg', fileName: `${baseName}.jpg`, sizeBytes: out.length, originalSizeBytes: buffer.length, optimized: true };
      }
      if (!fallback && out.length <= PERSONAL_DOCUMENT_MAX_BYTES) fallback = out;
    }
  }
  if (fallback) {
    return { buffer: fallback, mimeType: 'image/jpeg', fileName: `${baseName}.jpg`, sizeBytes: fallback.length, originalSizeBytes: buffer.length, optimized: true };
  }
  throw new ApiError(422, 'This image could not be reduced below 2 MB while keeping it readable. Please upload a clearer, cropped scan.');
}
