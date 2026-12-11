// E2E backend: the REAL Vercel entry (server/src/serverless.js, VERCEL=1) on
// http://localhost:5055 against a throwaway in-memory MongoDB with test accounts.
// Run from e2e/ (no .env here, so no production value is ever loaded):  E2E_PASSWORD=… npm run backend:local
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const SERVER = new URL('../server', import.meta.url).pathname;
const req = createRequire(`${SERVER}/package.json`);
const { MongoMemoryServer } = req('mongodb-memory-server');

const mongo = await MongoMemoryServer.create();
Object.assign(process.env, {
  NODE_ENV: 'development', // http://localhost cookies (no Secure flag); app logic otherwise identical
  SESSION_COOKIE_SECURE: 'false',
  VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_REGION: 'local-e2e',
  MONGODB_URI: mongo.getUri(), MONGODB_DB: 'zorx_e2e',
  JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  CLIENT_ORIGIN: 'http://localhost:5173',
  CLOUDINARY_URL: '', CLOUDINARY_CLOUD_NAME: '', CLOUDINARY_API_KEY: '', CLOUDINARY_API_SECRET: '',
  RESEND_API_KEY: '', SMTP_HOST: '', TEST_USER_ENABLED: 'false',
});

const mongoose = (await import(`${SERVER}/node_modules/mongoose/index.js`)).default;
const { default: app } = await import(`${SERVER}/src/serverless.js`);
const { User } = await import(`${SERVER}/src/models/User.js`);
const { Employee } = await import(`${SERVER}/src/models/Employee.js`);
const { Department } = await import(`${SERVER}/src/models/Department.js`);
const { OfficeSettings } = await import(`${SERVER}/src/models/OfficeSettings.js`);

// Seed through a separate short connection, so the app's own first request still does the serverless connect.
const seedConn = await mongoose.createConnection(mongo.getUri(), { dbName: 'zorx_e2e' }).asPromise();
const M = (model) => seedConn.model(model.modelName, model.schema);
const dept = await M(Department).create({ name: 'Development' });
await M(OfficeSettings).create({ officeName: 'ZORX INDIA', latitude: 10.991401, longitude: 76.442772, attendanceRadius: 200, workingStartTime: '09:30', workingEndTime: '18:00', breakDurationMinutes: 60, timezone: 'Asia/Kolkata' });
const PASSWORD = process.env.E2E_PASSWORD;
if (!PASSWORD) throw new Error('Set E2E_PASSWORD');
const hash = await User.hashPassword(PASSWORD);
let n = 0;
async function account(email, role, firstName) {
  const user = await M(User).create({ email, passwordHash: hash, role });
  const emp = await M(Employee).create({ userId: user._id, employeeCode: `E2E-${++n}`, firstName, lastName: 'Tester', joiningDate: new Date('2026-01-05'), departmentId: dept._id, designation: 'QA' });
  await M(User).updateOne({ _id: user._id }, { $set: { employeeId: emp._id } });
}
await account('hr@e2e.test', 'ADMIN', 'Hema');
await account('asha@e2e.test', 'EMPLOYEE', 'Asha');
await account('ravi@e2e.test', 'EMPLOYEE', 'Ravi');
await seedConn.close();

http.createServer(app).listen(5055, () => console.log('E2E backend ready on http://localhost:5055 (serverless entry, VERCEL=1)'));
process.on('SIGTERM', async () => { await mongo.stop(); process.exit(0); });
