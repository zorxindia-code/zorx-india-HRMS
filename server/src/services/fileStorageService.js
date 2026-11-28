import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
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

/**
 * Employee documents and payslips are kept on the server's disk. On Vercel there is
 * no lasting disk (see UPLOADS_ROOT), so a stored file would vanish within minutes
 * and its download would fail. Uploads are refused there — clearly, before the
 * file is read — until a persistent store is chosen (see docs/vercel-backend-migration.md).
 */
export const isDocumentStorageAvailable = () => !isVercel();

export function requireDocumentStorage(req, res, next) {
  if (isDocumentStorageAvailable()) return next();
  const err = new ApiError(503, 'Document uploads are not available on this server yet. Please contact HR/Admin.');
  err.code = 'DOCUMENT_STORAGE_UNAVAILABLE';
  return next(err);
}

const ALLOWED_MIME_TYPES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

const MAX_SIZE_BYTES = {
  [DOCUMENT_TYPE.PROFILE_PHOTO]: 2 * 1024 * 1024, // 2MB, image only
  DEFAULT: 5 * 1024 * 1024, // 5MB
};

const PROFILE_PHOTO_MIME_TYPES = new Set(['image/jpeg', 'image/png']);

function extensionFor(mimeType) {
  return ALLOWED_MIME_TYPES[mimeType] || '';
}

const storage = multer.diskStorage({
  destination: destinationIn(UPLOADS_DIR),
  filename: (req, file, cb) => {
    const uniqueName = `${crypto.randomUUID()}${extensionFor(file.mimetype)}`;
    cb(null, uniqueName);
  },
});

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
  storage,
  fileFilter,
  limits: { fileSize: MAX_SIZE_BYTES.DEFAULT },
}).single('file');

// Payslips: PDF only, same private directory, random names and 5MB limit as other documents.
export const payslipUpload = multer({
  storage,
  fileFilter: (req, file, cb) =>
    file.mimetype === 'application/pdf' ? cb(null, true) : cb(ApiError.badRequest('Payslips must be PDF files.')),
  limits: { fileSize: MAX_SIZE_BYTES.DEFAULT },
}).single('file');

/** Enforces the per-document-type size limit after multer's generic limit has already passed. */
export function assertWithinSizeLimit(documentType, sizeBytes) {
  const limit = MAX_SIZE_BYTES[documentType] || MAX_SIZE_BYTES.DEFAULT;
  if (sizeBytes > limit) {
    throw ApiError.badRequest(`File size exceeds the allowed limit of ${Math.round(limit / (1024 * 1024))}MB.`);
  }
}

export function absolutePathFor(storedFileName) {
  return path.join(UPLOADS_DIR, storedFileName);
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
