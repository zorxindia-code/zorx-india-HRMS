// E2E backend: the REAL Render entry (server/src/app.js + config/db.js + the account-cache
// change stream, exactly as server/src/server.js starts them) as TWO separate processes —
// instance A on :5055 and instance B on :5056 — sharing one throwaway in-memory MongoDB
// replica set (like Atlas), seeded with synthetic accounts only. Two processes, so a change
// made through one instance must reach the other's account cache (cross-instance check).
// Run from e2e/ (no .env here, so no production value is ever loaded):  E2E_PASSWORD=… npm run backend:local
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SERVER = new URL('../server', import.meta.url).pathname;
const req = createRequire(`${SERVER}/package.json`);
const instance = process.env.E2E_INSTANCE || 'A';
const port = instance === 'A' ? 5055 : 5056;

let replSet = null;
if (instance === 'A') {
  const { MongoMemoryReplSet } = req('mongodb-memory-server');
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await replSet.waitUntilRunning();
  process.env.E2E_MONGODB_URI = replSet.getUri();
  process.env.E2E_JWT_SECRET = crypto.randomBytes(32).toString('hex'); // shared by both instances
}

Object.assign(process.env, {
  NODE_ENV: 'development', // http://localhost cookies (no Secure flag); app logic otherwise identical
  SESSION_COOKIE_SECURE: 'false',
  MONGODB_URI: process.env.E2E_MONGODB_URI,
  MONGODB_DB: 'zorx_e2e',
  JWT_SECRET: process.env.E2E_JWT_SECRET,
  CLIENT_ORIGIN: 'http://localhost:5173',
  CLOUDINARY_URL: '', CLOUDINARY_CLOUD_NAME: '', CLOUDINARY_API_KEY: '', CLOUDINARY_API_SECRET: '',
  RESEND_API_KEY: '', SMTP_HOST: '', TEST_USER_ENABLED: 'false',
  // Rate limits: development mode skips the login limiter; both limiters have their own server tests.
});

const { createApp } = await import(`${SERVER}/src/app.js`);
const { connectDB } = await import(`${SERVER}/src/config/db.js`);
const { watchPrincipalChanges } = await import(`${SERVER}/src/services/principalWatch.js`);
const { principalCacheTtlMs } = await import(`${SERVER}/src/services/principalCache.js`);

if (instance === 'A') {
  const mongoose = (await import(`${SERVER}/node_modules/mongoose/index.js`)).default;
  const { User } = await import(`${SERVER}/src/models/User.js`);
  const { Employee } = await import(`${SERVER}/src/models/Employee.js`);
  const { Department } = await import(`${SERVER}/src/models/Department.js`);
  const { OfficeSettings } = await import(`${SERVER}/src/models/OfficeSettings.js`);
  const seedConn = await mongoose.createConnection(process.env.MONGODB_URI, { dbName: 'zorx_e2e' }).asPromise();
  const M = (model) => seedConn.model(model.modelName, model.schema);
  const dept = await M(Department).create({ name: 'Development' });
  await M(OfficeSettings).create({ officeName: 'ZORX INDIA', latitude: 10.991401, longitude: 76.442772, attendanceRadius: 200, workingStartTime: '09:30', workingEndTime: '18:00', breakDurationMinutes: 60, timezone: 'Asia/Kolkata' });
  const PASSWORD = process.env.E2E_PASSWORD;
  if (!PASSWORD) throw new Error('Set E2E_PASSWORD');
  const hash = await User.hashPassword(PASSWORD);
  let n = 0;
  const account = async (email, role, firstName) => {
    const user = await M(User).create({ email, passwordHash: hash, role });
    const emp = await M(Employee).create({ userId: user._id, employeeCode: `E2E-${++n}`, firstName, lastName: 'Tester', joiningDate: new Date('2026-01-05'), departmentId: dept._id, designation: 'QA' });
    await M(User).updateOne({ _id: user._id }, { $set: { employeeId: emp._id } });
  };
  await account('hr@e2e.test', 'ADMIN', 'Hema');
  await account('asha@e2e.test', 'EMPLOYEE', 'Asha');
  await account('ravi@e2e.test', 'EMPLOYEE', 'Ravi');
  await account('meera@e2e.test', 'EMPLOYEE', 'Meera');
  await seedConn.close();
}

// As server.js: open the port at once, connect, then start the change stream.
const dbReady = connectDB();
await dbReady;
watchPrincipalChanges();
createApp({ dbReady }).listen(port, () => console.log(`E2E backend ${instance} ready on http://localhost:${port} (Render entry)`));
setTimeout(() => console.log(`[${instance}] account cache TTL now ${principalCacheTtlMs()} ms (90000 = change stream live)`), 3000).unref();

if (instance === 'A') {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, E2E_INSTANCE: 'B' }, stdio: 'inherit' });
  const stop = async () => {
    child.kill('SIGTERM');
    await replSet.stop();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
