import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import multer from 'multer';
import { ApiError } from '../utils/ApiError.js';
import { DOCUMENT_TYPE } from '../utils/constants.js';
import { assertStorageAvailable, recordStoredBytes } from './storageGuard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Private, non-public directory — files are only ever served through the
// authenticated download route, never via express.static or a public URL.
export const UPLOADS_DIR = path.join(__dirname, '..', '..', 'uploads', 'documents');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Profile pictures are the one upload type meant to be publicly viewable (they're
// rendered as plain <img> tags across the app), so — unlike UPLOADS_DIR above —
// this directory is served directly via express.static in app.js.
export const PROFILE_PICTURES_DIR = path.join(__dirname, '..', '..', 'uploads', 'profile-pictures');

fs.mkdirSync(PROFILE_PICTURES_DIR, { recursive: true });

const ALLOWED_MIME_TYPES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

// Render has no request-size limit of its own: the existing 5 MB document limit stays.
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;

const MAX_SIZE_BYTES = {
  [DOCUMENT_TYPE.PROFILE_PHOTO]: 2 * 1024 * 1024, // 2MB, image only
  DEFAULT: MAX_DOCUMENT_BYTES,
};

const PROFILE_PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/png']);

function extensionFor(mimeType) {
  return ALLOWED_MIME_TYPES[mimeType] || '';
}

// Uploads are held in memory (at most 5 MB) and stored only once the request is valid —
// a rejected upload is never written anywhere.
const memory = multer.memoryStorage();

// ---------------------------------------------------------------------------
// Content validation (documents, payslips, profile pictures)
// ---------------------------------------------------------------------------
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CONTENT_SIGNATURES = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (b) => b.subarray(0, 8).equals(PNG_SIGNATURE),
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};

/**
 * The declared type comes from the browser and can be anything; the first bytes cannot
 * lie the same way. A file whose content is not the type it claims (an .exe renamed to
 * .pdf, an HTML page posing as a PNG) is refused.
 */
export function assertContentMatchesType(file) {
  const check = CONTENT_SIGNATURES[file?.mimetype];
  if (!check || !file.buffer || !check(file.buffer)) {
    throw ApiError.badRequest('The file content does not match its type. Please upload a genuine PDF, JPG or PNG file.');
  }
}

/** A display name that is safe to store and to send back in Content-Disposition. */
export function safeOriginalName(name, fallback = 'document') {
  let clean = path.basename(String(name || '').replace(/\\/g, '/'));
  clean = clean.replace(/[\u0000-\u001f\u007f"<>:|?*]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean || clean === '.' || clean === '..') clean = fallback;
  if (clean.length > 150) {
    const ext = path.extname(clean).slice(0, 10);
    clean = `${clean.slice(0, 150 - ext.length)}${ext}`;
  }
  return clean;
}

function fileFilter(req, file, cb) {
  const documentType = req.body?.documentType;

  if (!Object.prototype.hasOwnProperty.call(ALLOWED_MIME_TYPES, file.mimetype)) {
    cb(ApiError.badRequest('Document type is not supported. Allowed formats: PDF, JPG, PNG.'));
    return;
  }

  if (documentType === DOCUMENT_TYPE.PROFILE_PHOTO && !PROFILE_PHOTO_MIME_TYPES.has(file.mimetype)) {
    cb(ApiError.badRequest('Profile photo must be a JPG or PNG image.'));
    return;
  }

  cb(null, true);
}

export const documentUpload = multer({
  storage: memory,
  fileFilter,
  limits: { fileSize: MAX_SIZE_BYTES.DEFAULT, files: 1 },
}).single('file');

// Payslips: PDF only, same private storage, random names and 5MB limit as other documents.
export const payslipUpload = multer({
  storage: memory,
  fileFilter: (req, file, cb) =>
    file.mimetype === 'application/pdf' ? cb(null, true) : cb(ApiError.badRequest('Payslips must be PDF files.')),
  limits: { fileSize: MAX_SIZE_BYTES.DEFAULT, files: 1 },
}).single('file');

/** Enforces the per-document-type size limit after multer's generic limit has already passed. */
export function assertWithinSizeLimit(documentType, sizeBytes) {
  const limit = MAX_SIZE_BYTES[documentType] || MAX_SIZE_BYTES.DEFAULT;
  if (sizeBytes > limit) {
    throw ApiError.badRequest(`File size exceeds the allowed limit of ${Math.round(limit / (1024 * 1024))}MB.`);
  }
}

export function absolutePathFor(storedFileName) {
  // basename: a stored name is always a plain file name; never resolve outside UPLOADS_DIR.
  return path.join(UPLOADS_DIR, path.basename(String(storedFileName)));
}

// ---------------------------------------------------------------------------
// Employee documents and payslips in MongoDB GridFS — bucket "documents"
// (collections documents.files / documents.chunks) in the app's own database.
//  - Uses the app's existing connection; files survive restarts, sleep and deploys.
//  - Private: GridFS has no URL; the bytes are only reachable through the
//    authenticated download route, after its ownership / role check.
//  - A ProfileDocument records `storage`: 'gridfs', or missing = a file on this
//    server's disk from before GridFS (still served while it exists).
// ---------------------------------------------------------------------------
export const DOCUMENT_STORAGE = Object.freeze({ DISK: 'disk', GRIDFS: 'gridfs' });
export const GRIDFS_BUCKET = 'documents';

let bucketCache = null; // { db, bucket } — one bucket object per connection
export function documentBucket() {
  const { db } = mongoose.connection;
  if (!db) throw new ApiError(503, 'The server is starting up. Please try again in a moment.');
  if (!bucketCache || bucketCache.db !== db) bucketCache = { db, bucket: new mongoose.mongo.GridFSBucket(db, { bucketName: GRIDFS_BUCKET }) };
  return bucketCache.bucket;
}

const isGridFs = (doc) => doc?.storage === DOCUMENT_STORAGE.GRIDFS;
const gridFsId = (doc) => (mongoose.isValidObjectId(doc?.storedFileName) ? new mongoose.Types.ObjectId(String(doc.storedFileName)) : null);

/**
 * A readable stream of a stored document's bytes, or null when the file no longer
 * exists. Callers must authorize the request BEFORE calling this.
 */
export async function openStoredDocument(doc) {
  if (isGridFs(doc)) {
    const id = gridFsId(doc);
    if (!id) return null;
    const bucket = documentBucket();
    const [found] = await bucket.find({ _id: id }, { limit: 1 }).toArray();
    return found ? bucket.openDownloadStream(id) : null;
  }
  const filePath = absolutePathFor(doc.storedFileName);
  if (!fs.existsSync(filePath)) return null;
  return fs.createReadStream(filePath);
}

/**
 * Stores a validated upload (multer memory file) in GridFS under a random name — never
 * derived from the client's file name — after checking its content and the database's
 * free space. Returns the ProfileDocument fields { storage, storedFileName } (the GridFS
 * file id). A write that fails part-way removes its partial chunks.
 */
export async function storeDocumentFile(file) {
  assertContentMatchesType(file);
  await assertStorageAvailable(file.size);
  const bucket = documentBucket();
  const name = `${crypto.randomUUID()}${extensionFor(file.mimetype)}`;
  const upload = bucket.openUploadStream(name, { metadata: { contentType: file.mimetype, sizeBytes: file.size } });
  try {
    await new Promise((resolve, reject) => {
      upload.once('finish', resolve);
      upload.once('error', reject);
      upload.end(file.buffer);
    });
  } catch (err) {
    await bucket.delete(upload.id).catch(() => {});
    console.error(`[documents] could not store a file: ${err.message}`);
    throw new ApiError(503, 'The file could not be saved right now. Please try again.');
  }
  recordStoredBytes(file.size);
  return { storage: DOCUMENT_STORAGE.GRIDFS, storedFileName: String(upload.id) };
}

/** Removes a stored document's file (GridFS or disk). Never throws; a file already gone is fine. */
export async function deleteStoredDocument(doc) {
  if (!doc?.storedFileName) return;
  if (isGridFs(doc)) {
    const id = gridFsId(doc);
    if (!id) return;
    try {
      await documentBucket().delete(id);
    } catch (err) {
      if (!/FileNotFound|not found/i.test(`${err?.code} ${err?.message}`)) console.error(`[documents] could not delete a stored file: ${err.message}`);
    }
    return;
  }
  deleteStoredFile(doc.storedFileName);
}

export function deleteStoredFile(storedFileName) {
  const target = absolutePathFor(storedFileName);
  fs.unlink(target, () => {}); // best-effort cleanup, never blocks the response
}

const PROFILE_PICTURE_MIME_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

// Upload limit for the original photo; the server stores only a ≤ 50 KB WebP made from it.
const MAX_PROFILE_PICTURE_BYTES = 10 * 1024 * 1024;

function profilePictureFileFilter(req, file, cb) {
  if (!Object.prototype.hasOwnProperty.call(PROFILE_PICTURE_MIME_TYPES, file.mimetype)) {
    cb(ApiError.badRequest('Profile picture must be a JPG, PNG, or WEBP image.'));
    return;
  }
  cb(null, true);
}

// Held in memory: in production it goes straight to Cloudinary and never touches a disk.
export const profilePictureUpload = multer({
  storage: memory,
  fileFilter: profilePictureFileFilter,
  limits: { fileSize: MAX_PROFILE_PICTURE_BYTES, files: 1 },
}).single('file');

/** Local development without Cloudinary only: writes the picture under a random name; returns it. */
export async function saveProfilePictureLocally(file) {
  const name = `${crypto.randomUUID()}${PROFILE_PICTURE_MIME_TYPES[file.mimetype] || ''}`;
  await fs.promises.writeFile(path.join(PROFILE_PICTURES_DIR, name), file.buffer, { flag: 'wx' });
  return name;
}

export function profilePicturePublicPath(storedFileName) {
  return `/uploads/profile-pictures/${storedFileName}`;
}

export function deleteProfilePicture(storedFileName) {
  if (!storedFileName) return;
  fs.unlink(path.join(PROFILE_PICTURES_DIR, path.basename(String(storedFileName))), () => {});
}
