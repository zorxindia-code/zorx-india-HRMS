// GridFS files (bucket "documents") that no ProfileDocument points at.
//
//   npm run db:document-orphans               → READ-ONLY report (default; writes nothing)
//   npm run db:document-orphans -- --apply    → deletes orphans older than 1 hour
//
// The app already removes the file of any upload that fails or is refused; an
// orphan can only be left if the process stops between storing a file and saving
// its record. Files younger than an hour are never touched (an upload may be in
// flight). Prints ids, sizes and dates only — never names or contents.
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';
import { ProfileDocument } from '../../src/models/ProfileDocument.js';
import { GRIDFS_BUCKET } from '../../src/services/fileStorageService.js';

const APPLY = process.argv.includes('--apply');
const MIN_AGE_MS = 60 * 60 * 1000;

await mongoose.connect(env.mongoUri, { dbName: env.mongoDb, autoIndex: false, autoCreate: false });
const db = mongoose.connection.db;
const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: GRIDFS_BUCKET });

const referenced = new Set((await ProfileDocument.find({ storage: 'gridfs' }).select('storedFileName').lean()).map((d) => String(d.storedFileName)));
const files = await db.collection(`${GRIDFS_BUCKET}.files`).find({}, { projection: { length: 1, uploadDate: 1 } }).toArray();
const orphans = files.filter((f) => !referenced.has(String(f._id)));
const cutoff = Date.now() - MIN_AGE_MS;

console.log(`[orphans] database "${env.mongoDb}" — ${files.length} stored file(s), ${referenced.size} referenced, ${orphans.length} orphan(s) — ${APPLY ? 'APPLY' : 'read-only'}`);
let removed = 0;
for (const f of orphans) {
  const old = f.uploadDate.getTime() < cutoff;
  console.log(`  ${String(f._id)}  ${f.length} bytes  ${f.uploadDate.toISOString()}${old ? '' : '  (younger than 1 h — kept)'}`);
  if (APPLY && old) {
    await bucket.delete(f._id);
    removed += 1;
  }
}
const missing = (await ProfileDocument.find({ storage: 'gridfs' }).select('storedFileName').lean()).filter((d) => !files.some((f) => String(f._id) === String(d.storedFileName)));
if (missing.length) console.log(`  note: ${missing.length} record(s) point at a missing file (their download answers 404)`);
console.log(`[orphans] ${APPLY ? `${removed} deleted` : 'nothing changed'}.`);
await mongoose.disconnect();
