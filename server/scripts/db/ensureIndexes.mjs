// Compares the indexes declared in the Mongoose schemas with the database.
//
//   npm run db:indexes               → READ-ONLY report (default; writes nothing)
//   npm run db:indexes -- --apply    → creates MISSING indexes only (never drops one)
//
// Why: on Vercel, function instances start often, so automatic index builds at
// connect time are switched off there (MONGO_AUTO_INDEX, src/config/db.js). Run
// the report after a deploy that adds or changes an index; --apply builds it.
// Connects with autoIndex AND autoCreate off, so the report itself cannot create
// an index or a collection. Prints collection/index names only — no data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { env } from '../../src/config/env.js';

const APPLY = process.argv.includes('--apply');
const modelsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'models');

for (const file of fs.readdirSync(modelsDir).filter((f) => f.endsWith('.js') && f !== 'index.js').sort()) {
  await import(pathToFileURL(path.join(modelsDir, file)).href);
}

await mongoose.connect(env.mongoUri, { dbName: env.mongoDb, autoIndex: false, autoCreate: false });
console.log(`[indexes] database "${env.mongoDb}" — ${APPLY ? 'APPLY (create missing only)' : 'read-only check'}`);

let missing = 0;
let failures = 0;
for (const name of mongoose.modelNames().sort()) {
  const model = mongoose.model(name);
  try {
    const { toCreate, toDrop } = await model.diffIndexes();
    const label = `${name} (${model.collection.collectionName})`;
    if (toCreate.length) {
      missing += toCreate.length;
      console.log(`  MISSING ${label}: ${toCreate.map((spec) => JSON.stringify(spec)).join(', ')}`);
      if (APPLY) {
        await model.createIndexes();
        console.log(`  created ${label}`);
      }
    } else {
      console.log(`  ok      ${label}`);
    }
    // Reported only — dropping an index is a manual decision, never automatic.
    if (toDrop.length) console.log(`  note    ${label}: in the database but not in the schema: ${toDrop.join(', ')}`);
  } catch (err) {
    failures += 1;
    console.error(`  ERROR   ${name}: ${err.message}`);
  }
}

// GridFS bucket "documents" (employee documents and payslips). The driver also
// creates these on the first upload into an empty bucket; checked here so staging
// and production can be verified before relying on it.
const GRIDFS = [
  { collection: 'documents.files', key: { filename: 1, uploadDate: 1 }, options: {} },
  { collection: 'documents.chunks', key: { files_id: 1, n: 1 }, options: { unique: true } },
];
for (const { collection, key, options } of GRIDFS) {
  try {
    const existing = await mongoose.connection.db.collection(collection).indexes().catch((err) => (err.codeName === 'NamespaceNotFound' ? [] : Promise.reject(err)));
    const found = existing.some((i) => JSON.stringify(i.key) === JSON.stringify(key) && Boolean(i.unique) === Boolean(options.unique));
    if (found) {
      console.log(`  ok      GridFS (${collection})`);
      continue;
    }
    missing += 1;
    console.log(`  MISSING GridFS (${collection}): ${JSON.stringify(key)}${options.unique ? ' unique' : ''}`);
    if (APPLY) {
      await mongoose.connection.db.collection(collection).createIndex(key, options);
      console.log(`  created GridFS (${collection})`);
    }
  } catch (err) {
    failures += 1;
    console.error(`  ERROR   GridFS (${collection}): ${err.message}`);
  }
}

await mongoose.disconnect();
console.log(`[indexes] ${missing} missing index(es)${APPLY && missing ? ' created' : ''}; ${failures} error(s).`);
process.exitCode = failures || (missing && !APPLY) ? 1 : 0;
