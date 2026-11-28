import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { fileURLToPath } from 'url';
import multer from 'multer';
import { ApiError } from '../utils/ApiError.js';
import { DOCUMENT_TYPE } from '../utils/constants.js';
import { isVercel } from '../config/runtime.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Render / local: server/uploads (as before). Vercel: the deployment filesystem is
// read-only and only /tmp is writable — and /tmp belongs to one instance and is
// gone when it stops — so it is used only for files that leave at once (profile
// pictures on their way to Cloudinary), never as permanent storage.
export const UPLOADS_ROOT = isVercel() ? path.join(os.tmpdir(), 'zorx-uploads') : path.join(__dirname, '..', '..', 'uploads');

// Private, non-public directory — files are only ever served through the
// authenticated download route, never via express.static or a public URL.
export const UPLOADS_DIR = path.join(UPLOADS_ROOT, 'documents');

// Profile pictures are the one upload type meant to be publicly viewable (they're
// rendered as plain <img> tags across the app), so — unlike UPLOADS_DIR above —
// this directory is served directly via express.static in app.js.
export const PROFILE_PICTURES_DIR = path.join(UPLOADS_ROOT, 'profile-pictures');

/** Creates `dir` if needed. Called when a file is about to be written, so a read-only disk can never stop the API from starting. */
function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

if (!isVercel()) {
  // Same start-up behaviour as before on Render / local; a failure here is logged, not fatal.
  for (const dir of [UPLOADS_DIR, PROFILE_PICTURES_DIR]) {
    try {
      ensureDir(dir);
    } catch (err) {
      console.error(`[uploads] could not create ${dir}: ${err.message}`);
    }
  }
}

const destinationIn = (dir) => (req, file, cb) => {
  try {
    cb(null, ensureDir(dir));
  } catch (err) {
    cb(err);
  }
};

// ---------------------------------------------------------------------------
// Employee documents and payslips: where the file itself is kept.
//
//  'blob' — Vercel Blob, PRIVATE store (every read and write needs the store's
//           credentials; there is no public URL). Used whenever a store is
//           configured: BLOB_READ_WRITE_TOKEN (works on Render and Vercel), or
//           BLOB_STORE_ID with Vercel's OIDC token (Vercel only).
//  'disk' — server/uploads/documents, as before. Render / local only, when no
//           Blob store is configured.
// Each ProfileDocument records its `storage` (missing = 'disk', i.e. every
// record created before this change), so a file is always read back from where
// it was written — on either platform, including after a rollback to Render.
// Files are only ever served through the authenticated download route.
// ---------------------------------------------------------------------------
export const DOCUMENT_STORAGE = Object.freeze({ DISK: 'disk', BLOB: 'blob' });
const BLOB_FOLDER = 'hrms/documents';

export const isBlobConfigured = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

/** Where a new upload goes: 'blob', 'disk', or null (Vercel without a Blob store: uploads refused). */
export function documentUploadTarget() {
  if (isBlobConfigured()) return DOCUMENT_STORAGE.BLOB;
  return isVercel() ? null : DOCUMENT_STORAGE.DISK;
}

export const isDocumentStorageAvailable = () => documentUploadTarget() !== null;

function storageUnavailable() {
  const err = new ApiError(503, 'Document uploads are not available on this server yet. Please contact HR/Admin.');
  err.code = 'DOCUMENT_STORAGE_UNAVAILABLE';
  return err;
}

/** Route guard: refuses an upload before its body is read when there is nowhere lasting to keep it. */
export function requireDocumentStorage(req, res, next) {
  return isDocumentStorageAvailable() ? next() : next(storageUnavailable());
}

// The Blob SDK is loaded on first use; tests replace it with an in-memory fake.
let blobApi = null;
async function blobClient() {
  if (!blobApi) blobApi = await import('@vercel/blob');
  return blobApi;
}
export function setBlobApiForTests(api) {
  blobApi = api;
}

const ALLOWED_MIME_TYPES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

// 4 MB everywhere: an upload passes through a Vercel Function, whose request body
// limit is 4.5 MB including the multipart framing — and Render keeps the same
// rule so the app behaves identically on both (and after a rollback).
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

const MAX_SIZE_BYTES = {
  [DOCUMENT_TYPE.PROFILE_PHOTO]: 2 * 1024 * 1024, // 2MB, image only
  DEFAULT: MAX_DOCUMENT_BYTES,
};

const PROFILE_PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/png']);

function extensionFor(mimeType) {
  return ALLOWED_MIME_TYPES[mimeType] || '';
}

// Held in memory (at most 4 MB) and written only once the request is valid —
// a rejected upload never touches the disk or the Blob store.
const memory = multer.memoryStorage();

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

// Payslips: PDF only, same private storage, random names and 4MB limit as other documents.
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

/**
 * Keeps an uploaded file (multer memory file) permanently under a random name —
 * never derived from the client's file name. Returns the fields to store on the
 * ProfileDocument: { storage, storedFileName }.
 */
export async function storeDocumentFile(file) {
  const target = documentUploadTarget();
  if (!target) throw storageUnavailable();
  const name = `${crypto.randomUUID()}${extensionFor(file.mimetype)}`;
  if (target === DOCUMENT_STORAGE.BLOB) {
    const pathname = `${BLOB_FOLDER}/${name}`;
    const { put } = await blobClient();
    await put(pathname, file.buffer, { access: 'private', contentType: file.mimetype, addRandomSuffix: false, allowOverwrite: false });
    return { storage: DOCUMENT_STORAGE.BLOB, storedFileName: pathname };
  }
  await fs.promises.writeFile(path.join(ensureDir(UPLOADS_DIR), name), file.buffer, { flag: 'wx' });
  return { storage: DOCUMENT_STORAGE.DISK, storedFileName: name };
}

const storageOf = (doc) => (doc?.storage === DOCUMENT_STORAGE.BLOB ? DOCUMENT_STORAGE.BLOB : DOCUMENT_STORAGE.DISK);

/**
 * A readable stream of a stored document's bytes, or null when the file no
 * longer exists. Callers must authorize the request BEFORE calling this.
 */
export async function openStoredDocument(doc) {
  if (storageOf(doc) === DOCUMENT_STORAGE.BLOB) {
    // A Blob-stored file read on a server without the store's credentials (e.g.
    // Render before BLOB_READ_WRITE_TOKEN is set there): a clear 503, not a 404.
    if (!isBlobConfigured()) throw storageUnavailable();
    const { get } = await blobClient();
    const result = await get(doc.storedFileName, { access: 'private' });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return Readable.fromWeb(result.stream);
  }
  const filePath = absolutePathFor(doc.storedFileName);
  if (!fs.existsSync(filePath)) return null;
  return fs.createReadStream(filePath);
}

/** Best-effort removal of a stored document's file (never throws, never blocks the response). */
export async function deleteStoredDocument(doc) {
  if (!doc?.storedFileName) return;
  if (storageOf(doc) === DOCUMENT_STORAGE.BLOB) {
    try {
      if (!isBlobConfigured()) throw new Error('Blob store not configured');
      const { del } = await blobClient();
      await del(doc.storedFileName);
    } catch (err) {
      console.error(`[documents] could not delete a stored file: ${err.message}`);
    }
    return;
  }
  deleteStoredFile(doc.storedFileName);
}

export function absolutePathFor(storedFileName) {
  // basename: a stored name is always a plain file name; never resolve outside UPLOADS_DIR.
  return path.join(UPLOADS_DIR, path.basename(storedFileName));
}

export function deleteStoredFile(storedFileName) {
  const target = absolutePathFor(storedFileName);
  fs.unlink(target, () => {}); // best-effort cleanup, never blocks the response
}

// ---------------------------------------------------------------------------
// Profile pictures (Cloudinary is the permanent store; the disk file is a
// temporary hop — or, on Render/local without Cloudinary, the store itself).
// ---------------------------------------------------------------------------
const PROFILE_PICTURE_MIME_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const MAX_PROFILE_PICTURE_BYTES = 2 * 1024 * 1024; // 2MB, matches the existing PROFILE_PHOTO document-type limit

const profilePictureStorage = multer.diskStorage({
  destination: destinationIn(PROFILE_PICTURES_DIR),
  // Random UUID filename — never derived from the client-supplied name — rules
  // out path traversal and filename collisions/overwrites entirely.
  filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${PROFILE_PICTURE_MIME_TYPES[file.mimetype] || ''}`),
});

function profilePictureFileFilter(req, file, cb) {
  if (!Object.prototype.hasOwnProperty.call(PROFILE_PICTURE_MIME_TYPES, file.mimetype)) {
    cb(ApiError.badRequest('Profile picture must be a JPG, PNG, or WEBP image.'));
    return;
  }
  cb(null, true);
}

export const profilePictureUpload = multer({
  storage: profilePictureStorage,
  fileFilter: profilePictureFileFilter,
  limits: { fileSize: MAX_PROFILE_PICTURE_BYTES },
}).single('file');

export function profilePicturePublicPath(storedFileName) {
  return `/uploads/profile-pictures/${storedFileName}`;
}

export function deleteProfilePicture(storedFileName) {
  fs.unlink(path.join(PROFILE_PICTURES_DIR, storedFileName), () => {});
}
