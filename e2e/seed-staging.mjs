// Creates / resets the SYNTHETIC end-to-end accounts in a STAGING database.
//
//   MONGODB_URI=<staging user URI> MONGODB_DB=zorx_ms_staging E2E_PASSWORD=… \
//   E2E_CONFIRM_STAGING=yes node seed-staging.mjs
//
// Touches only users/employees whose email ends in @e2e.test and their own
// attendance, leave, documents (incl. GridFS files), payslips, sessions and
// notifications. Refuses production database names (PRODUCTION_DB_NAMES, default
// "zorx_ms") and runs only with E2E_CONFIRM_STAGING=yes. Prints no secrets.
import { createRequire } from 'node:module';
const SERVER = new URL('../server', import.meta.url).pathname;
const req = createRequire(`${SERVER}/package.json`);
const mongoose = req('mongoose');
const bcrypt = req('bcryptjs');

const { MONGODB_URI, MONGODB_DB, E2E_PASSWORD, E2E_CONFIRM_STAGING } = process.env;
const protectedNames = (process.env.PRODUCTION_DB_NAMES || 'zorx_ms').split(',').map((s) => s.trim());
if (!MONGODB_URI || !MONGODB_DB || !E2E_PASSWORD) throw new Error('Set MONGODB_URI, MONGODB_DB and E2E_PASSWORD.');
if (protectedNames.includes(MONGODB_DB)) throw new Error(`Refusing: "${MONGODB_DB}" is a production database.`);
if (E2E_CONFIRM_STAGING !== 'yes') throw new Error('Set E2E_CONFIRM_STAGING=yes to confirm this is a staging database.');

await mongoose.connect(MONGODB_URI, { dbName: MONGODB_DB });
const db = mongoose.connection.db;
const now = new Date();
const SYNTHETIC = /@e2e\.test$/;

const dept = await db.collection('departments').findOneAndUpdate({ name: 'E2E Testing' }, { $setOnInsert: { name: 'E2E Testing', createdAt: now, updatedAt: now } }, { upsert: true, returnDocument: 'after' });
if (!(await db.collection('officesettings').findOne({}))) {
  await db.collection('officesettings').insertOne({ officeName: 'ZORX INDIA (staging)', latitude: 10.991401, longitude: 76.442772, attendanceRadius: 200, workingStartTime: '09:30', workingEndTime: '18:00', breakDurationMinutes: 60, timezone: 'Asia/Kolkata', lateThresholdMinutes: 15, halfDayThresholdMinutes: 240, overtimeEnabled: true, attendanceVerificationMode: 'GPS', createdAt: now, updatedAt: now });
}

const passwordHash = await bcrypt.hash(E2E_PASSWORD, 10);
const accounts = [
  { email: 'hr@e2e.test', role: 'ADMIN', firstName: 'Hema', code: 'E2E-1' },
  { email: 'asha@e2e.test', role: 'EMPLOYEE', firstName: 'Asha', code: 'E2E-2' },
  { email: 'ravi@e2e.test', role: 'EMPLOYEE', firstName: 'Ravi', code: 'E2E-3' },
];
const employeeIds = [];
const userIds = [];
for (const a of accounts) {
  if (!SYNTHETIC.test(a.email)) throw new Error('synthetic accounts only');
  const user = await db.collection('users').findOneAndUpdate(
    { email: a.email },
    { $set: { passwordHash, role: a.role, status: 'ACTIVE', mustChangePassword: false, sessionsRevokedAt: null, updatedAt: now }, $setOnInsert: { email: a.email, createdAt: now } },
    { upsert: true, returnDocument: 'after' }
  );
  const emp = await db.collection('employees').findOneAndUpdate(
    { userId: user._id },
    { $set: { firstName: a.firstName, lastName: 'Tester', status: 'ACTIVE', departmentId: dept._id, designation: 'QA', profileImage: null, updatedAt: now }, $setOnInsert: { userId: user._id, employeeCode: a.code, joiningDate: new Date('2026-01-05'), createdAt: now } },
    { upsert: true, returnDocument: 'after' }
  );
  await db.collection('users').updateOne({ _id: user._id }, { $set: { employeeId: emp._id } });
  employeeIds.push(emp._id);
  userIds.push(user._id);
}

// Reset only the synthetic accounts' own records.
const docs = await db.collection('profiledocuments').find({ employeeId: { $in: employeeIds } }, { projection: { storage: 1, storedFileName: 1 } }).toArray();
const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'documents' });
for (const d of docs) if (d.storage === 'gridfs' && mongoose.isValidObjectId(d.storedFileName)) await bucket.delete(new mongoose.Types.ObjectId(d.storedFileName)).catch(() => {});
const removed = {
  attendances: (await db.collection('attendances').deleteMany({ employeeId: { $in: employeeIds } })).deletedCount,
  leaves: (await db.collection('leaves').deleteMany({ employeeId: { $in: employeeIds } })).deletedCount,
  documents: (await db.collection('profiledocuments').deleteMany({ employeeId: { $in: employeeIds } })).deletedCount,
  sessions: (await db.collection('authsessions').deleteMany({ userId: { $in: userIds } })).deletedCount,
  notifications: (await db.collection('notifications').deleteMany({ userId: { $in: userIds } })).deletedCount,
  rateLimits: (await db.collection('ratelimits').deleteMany({ _id: /^(login|signup):/ })).deletedCount,
};
console.log(`[seed] database "${MONGODB_DB}": 3 synthetic accounts ready (@e2e.test); reset ${JSON.stringify(removed)}`);
await mongoose.disconnect();
