import mongoose from 'mongoose';
import { ApiError } from '../utils/ApiError.js';

/**
 * Keeps document/payslip uploads (GridFS) from filling the free Atlas M0 cluster, whose
 * 512 MB storage limit is shared by EVERY database on it (on 14 Dec 2026: 162 MB used, of
 * which zorx_ms 2.8 MB and the Atlas sample dataset 154 MB). When the limit is reached Atlas
 * stops accepting writes for the whole app — attendance included — so uploads are refused
 * well before that.
 *
 *  - Usage = the cluster's total size on disk (listDatabases), falling back to this
 *    database's own data + index size if listing is not permitted.
 *  - Measured at most every 5 minutes (one extra round trip per upload otherwise); uploads
 *    accepted since the last measurement are added to it.
 *  - STORAGE_UPLOAD_LIMIT_MB (default 400) is where uploads stop; a warning is logged from
 *    80 % of it. Reads, attendance and every other write are never affected.
 *  - If usage cannot be measured at all, the upload is allowed and the error logged:
 *    a monitoring failure must not block payroll.
 */
const MB = 1024 * 1024;
const MEASURE_EVERY_MS = 5 * 60 * 1000;

let measured = null; // { at, bytes, source }

export const uploadLimitBytes = () => Math.max(1, Number(process.env.STORAGE_UPLOAD_LIMIT_MB) || 400) * MB;

async function measure(db) {
  try {
    const { totalSize } = await db.admin().listDatabases();
    if (Number.isFinite(totalSize)) return { bytes: totalSize, source: 'cluster' };
  } catch {
    // not permitted for this user: fall back to this database
  }
  const s = await db.stats();
  return { bytes: (s.storageSize || s.dataSize || 0) + (s.indexSize || 0), source: 'database' };
}

/** Current usage in bytes ({ bytes, source }), measured at most every 5 minutes. */
export async function storageUsage({ now = Date.now(), db = mongoose.connection.db } = {}) {
  if (!measured || now - measured.at > MEASURE_EVERY_MS) {
    const m = await measure(db);
    measured = { at: now, ...m };
  }
  return measured;
}

/** Throws 507 when storing `sizeBytes` more would pass the upload limit. */
export async function assertStorageAvailable(sizeBytes, opts = {}) {
  let usage;
  try {
    usage = await storageUsage(opts);
  } catch (err) {
    console.error(`[storage] could not measure database usage (${err.message}); upload allowed`);
    return;
  }
  const limit = uploadLimitBytes();
  const after = usage.bytes + sizeBytes;
  if (after > limit) {
    console.error(`[storage] upload refused: ${(after / MB).toFixed(1)} MB would pass the ${(limit / MB).toFixed(0)} MB upload limit (${usage.source})`);
    throw new ApiError(507, 'Document storage is full. Please contact HR/Admin — nothing was uploaded.');
  }
  if (after > 0.8 * limit) {
    console.warn(`[storage] ${(after / MB).toFixed(1)} MB of the ${(limit / MB).toFixed(0)} MB upload limit used (${usage.source})`);
  }
}

/** Counts an accepted upload until the next measurement. */
export function recordStoredBytes(sizeBytes) {
  if (measured) measured.bytes += sizeBytes;
}

/** Tests only. */
export function resetStorageUsage() {
  measured = null;
}
