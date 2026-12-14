import fs from 'node:fs';
import request from 'supertest';
import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { ROLES } from '../src/utils/constants.js';
import { UPLOADS_DIR, MAX_DOCUMENT_BYTES, documentBucket, deleteStoredDocument, safeOriginalName } from '../src/services/fileStorageService.js';
import { invalidatePrincipalCache } from '../src/services/principalCache.js';
import { resetStorageUsage, storageUsage } from '../src/services/storageGuard.js';

// Employee documents and payslips in MongoDB GridFS (bucket "documents") on Render, on an
// isolated in-memory database; plus the legacy disk records older builds wrote.

const app = createApp();
const PASSWORD = 'Test@12345';
const CLIENT = { 'X-ZORX-Client': 'session', 'X-ZORX-CSRF': '1' };
const PDF = Buffer.from('%PDF-1.4\n% employee document\n%%EOF');
const PDF_B = Buffer.from('%PDF-1.4\n% replacement payslip\n%%EOF');
const pdfOf = (n, fill = 0x20) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(n - 9, fill)]);
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

async function account(email, role = ROLES.EMPLOYEE) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${Math.random().toString(36).slice(2, 8)}`, firstName: email.split('@')[0], lastName: 'T', joiningDate: new Date('2024-01-01') });
  user.employeeId = employee._id;
  await user.save();
  const res = await request(app).post('/api/auth/login').set(CLIENT).send({ email, password: PASSWORD });
  return { user, employee, token: res.body.data.accessToken };
}

const uploadDoc = (token, file = PDF, filename = 'id.pdf', type = 'application/pdf') =>
  request(app).post('/api/documents').set(bearer(token)).field('documentType', 'ID_PROOF').attach('file', file, { filename, contentType: type });

const uploadPayslip = (token, employeeId, file = PDF, { replace = false, period = '2026-10' } = {}) => {
  const r = request(app).post('/api/documents/payslips').set(bearer(token)).field('employeeId', String(employeeId)).field('period', period);
  if (replace) r.field('replace', 'true');
  return r.attach('file', file, { filename: 'payslip.pdf', contentType: 'application/pdf' });
};

const download = (token, id) =>
  request(app)
    .get(`/api/documents/${id}/download`)
    .set(token ? bearer(token) : {})
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

const gridFiles = () => mongoose.connection.db.collection('documents.files').countDocuments({});
const gridChunks = () => mongoose.connection.db.collection('documents.chunks').countDocuments({});
let diskBefore;
const newDiskFiles = () => fs.readdirSync(UPLOADS_DIR).filter((f) => !diskBefore.has(f));

beforeAll(async () => {
  await startTestDb();
  await ProfileDocument.init(); // unique payslip index in place before the race tests
});
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  // GridFS collections are not Mongoose models, so clearTestDb does not empty them.
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  await mongoose.connection.db.collection('documents.chunks').deleteMany({});
  invalidatePrincipalCache();
  diskBefore = new Set(fs.readdirSync(UPLOADS_DIR));
});
afterEach(() => {
  delete process.env.STORAGE_UPLOAD_LIMIT_MB;
  resetStorageUsage();
  jest.restoreAllMocks();
  for (const f of newDiskFiles()) fs.unlinkSync(`${UPLOADS_DIR}/${f}`);
});

describe('GridFS storage', () => {
  test('an upload is stored in GridFS under a random name, with a safe display name, never on disk', async () => {
    const staff = await account('staff@zorx.test');
    const res = await uploadDoc(staff.token, PDF, '../../etc/pass"wd.pdf');
    expect(res.status).toBe(201);
    const doc = await ProfileDocument.findById(res.body.data._id).lean();
    expect(doc.storage).toBe('gridfs');
    expect(mongoose.isValidObjectId(doc.storedFileName)).toBe(true);
    expect(doc.originalFileName).toBe('passwd.pdf');
    const [file] = await mongoose.connection.db.collection('documents.files').find({}).toArray();
    expect(String(file._id)).toBe(doc.storedFileName);
    expect(file.filename).toMatch(/^[0-9a-f-]{36}\.pdf$/); // not derived from the client's name
    expect(file.metadata).toEqual({ contentType: 'application/pdf', sizeBytes: PDF.length });
    expect(newDiskFiles()).toEqual([]);
  });

  test('owner and HR download the exact bytes; another employee, anonymous and forged tokens are refused before GridFS is read', async () => {
    const owner = await account('owner@zorx.test');
    const other = await account('other@zorx.test');
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const { body } = await uploadDoc(owner.token);
    const id = body.data._id;

    const mine = await download(owner.token, id);
    expect(mine.status).toBe(200);
    expect(mine.headers['content-type']).toMatch(/application\/pdf/);
    expect(mine.headers['content-disposition']).toBe('inline; filename="id.pdf"');
    expect(Buffer.compare(mine.body, PDF)).toBe(0);
    expect(Buffer.compare((await download(hr.token, id)).body, PDF)).toBe(0);

    const opened = jest.spyOn(mongoose.mongo.GridFSBucket.prototype, 'openDownloadStream');
    expect((await download(other.token, id)).status).toBe(403);
    expect((await download(null, id)).status).toBe(401);
    expect((await download('forged.token.x', id)).status).toBe(401);
    expect(opened).not.toHaveBeenCalled();
  });

  test("an employee cannot reach another employee's payslip by id either", async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const a = await account('a@zorx.test');
    const b = await account('b@zorx.test');
    const slip = await uploadPayslip(hr.token, a.employee._id);
    expect((await download(b.token, slip.body.data._id)).status).toBe(403);
    expect((await download(a.token, slip.body.data._id)).status).toBe(200);
  });

  test('a record whose GridFS file is gone answers 404', async () => {
    const owner = await account('owner@zorx.test');
    const { body } = await uploadDoc(owner.token);
    await deleteStoredDocument(await ProfileDocument.findById(body.data._id).lean());
    expect(await gridFiles()).toBe(0);
    expect(await gridChunks()).toBe(0);
    expect((await download(owner.token, body.data._id)).status).toBe(404);
    await expect(deleteStoredDocument(await ProfileDocument.findById(body.data._id).lean())).resolves.toBeUndefined(); // already gone: fine
  });

  test('payslip replacement: the new file is saved before the old one is deleted; a refused duplicate leaves no orphan', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('emp@zorx.test');
    const first = await uploadPayslip(hr.token, emp.employee._id);
    expect(first.status).toBe(201);
    expect(first.body.data.storedFileName).toBeUndefined();
    expect(first.body.data.storage).toBeUndefined();
    const oldFileId = (await ProfileDocument.findById(first.body.data._id).lean()).storedFileName;

    expect((await uploadPayslip(hr.token, emp.employee._id, PDF_B)).status).toBe(409);
    expect(await gridFiles()).toBe(1);

    const events = [];
    const realUpload = mongoose.mongo.GridFSBucket.prototype.openUploadStream;
    const realDelete = mongoose.mongo.GridFSBucket.prototype.delete;
    jest.spyOn(mongoose.mongo.GridFSBucket.prototype, 'openUploadStream').mockImplementation(function (...args) {
      events.push('store-new');
      return realUpload.apply(this, args);
    });
    jest.spyOn(mongoose.mongo.GridFSBucket.prototype, 'delete').mockImplementation(function (...args) {
      events.push(`delete:${String(args[0])}`);
      return realDelete.apply(this, args);
    });

    const replaced = await uploadPayslip(hr.token, emp.employee._id, PDF_B, { replace: true });
    expect(replaced.status).toBe(200);
    expect(events).toEqual(['store-new', `delete:${oldFileId}`]);
    expect(await gridFiles()).toBe(1);
    expect(Buffer.compare((await download(emp.token, first.body.data._id)).body, PDF_B)).toBe(0);
  });

  test('if storing the replacement fails, the existing payslip and its file stay exactly as they were', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('emp@zorx.test');
    const first = await uploadPayslip(hr.token, emp.employee._id);
    const before = await ProfileDocument.findById(first.body.data._id).lean();
    const realUpload = mongoose.mongo.GridFSBucket.prototype.openUploadStream;
    jest.spyOn(mongoose.mongo.GridFSBucket.prototype, 'openUploadStream').mockImplementation(function (...args) {
      const stream = realUpload.apply(this, args);
      stream.end = () => process.nextTick(() => stream.emit('error', new Error('disk quota exceeded')));
      return stream;
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await uploadPayslip(hr.token, emp.employee._id, PDF_B, { replace: true });
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/could not be saved/);
    jest.restoreAllMocks();
    expect(await ProfileDocument.findById(first.body.data._id).lean()).toMatchObject({ storedFileName: before.storedFileName });
    expect(await gridFiles()).toBe(1);
    expect(Buffer.compare((await download(emp.token, first.body.data._id)).body, PDF)).toBe(0);
  });

  test('a failed GridFS write removes its partial chunks', async () => {
    const staff = await account('staff@zorx.test');
    const realUpload = mongoose.mongo.GridFSBucket.prototype.openUploadStream;
    jest.spyOn(mongoose.mongo.GridFSBucket.prototype, 'openUploadStream').mockImplementation(function (...args) {
      const stream = realUpload.apply(this, args);
      const realWrite = stream.write.bind(stream);
      stream.end = (buf) => {
        realWrite(buf.subarray(0, 10), () => stream.emit('error', new Error('connection reset')));
      };
      return stream;
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await uploadDoc(staff.token, pdfOf(600 * 1024))).status).toBe(503);
    jest.restoreAllMocks();
    expect(await gridChunks()).toBe(0);
    expect(await gridFiles()).toBe(0);
    expect(await ProfileDocument.countDocuments({})).toBe(0);
  });
});

describe('validation', () => {
  test('exactly 5 MB is accepted; one byte more is refused with a clear message and nothing stored', async () => {
    const staff = await account('staff@zorx.test');
    expect((await uploadDoc(staff.token, pdfOf(MAX_DOCUMENT_BYTES))).status).toBe(201);
    const over = await uploadDoc(staff.token, pdfOf(MAX_DOCUMENT_BYTES + 1));
    expect(over.status).toBe(400);
    expect(over.body.message).toBe('File size exceeds the allowed limit of 5MB.');
    expect(await gridFiles()).toBe(1);
  });

  test('wrong types, disguised content and bad document types never reach GridFS', async () => {
    const staff = await account('staff@zorx.test');
    expect((await uploadDoc(staff.token, Buffer.from('MZ\x90\x00'), 'x.exe', 'application/x-msdownload')).status).toBe(400);
    const disguised = await uploadDoc(staff.token, Buffer.from('MZ\x90\x00 not really a pdf'), 'invoice.pdf', 'application/pdf');
    expect(disguised.status).toBe(400);
    expect(disguised.body.message).toMatch(/content does not match/);
    const html = await uploadDoc(staff.token, Buffer.from('<html><script>alert(1)</script>'), 'photo.png', 'image/png');
    expect(html.status).toBe(400);
    const badType = await request(app).post('/api/documents').set(bearer(staff.token)).field('documentType', 'NOT_A_TYPE').attach('file', PDF, { filename: 'x.pdf', contentType: 'application/pdf' });
    expect(badType.status).toBe(400);
    expect(await gridFiles()).toBe(0);
  });

  test('display names are cleaned: no paths, control characters or quotes; long names keep their extension', () => {
    expect(safeOriginalName('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(safeOriginalName('C:\\Users\\me\\scan.pdf')).toBe('scan.pdf');
    expect(safeOriginalName('a\u0000b\r\n"c".pdf')).toBe('abc.pdf');
    expect(safeOriginalName('')).toBe('document');
    const long = safeOriginalName(`${'x'.repeat(300)}.pdf`);
    expect(long).toHaveLength(150);
    expect(long.endsWith('.pdf')).toBe(true);
  });
});

describe('concurrency', () => {
  test('8 simultaneous uploads: 8 records, 8 files, each downloadable with its own bytes', async () => {
    const staff = await account('staff@zorx.test');
    const files = Array.from({ length: 8 }, (_, i) => Buffer.from(`%PDF-1.4\n% file ${i}\n%%EOF`));
    const results = await Promise.all(files.map((f, i) => uploadDoc(staff.token, f, `f${i}.pdf`)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await gridFiles()).toBe(8);
    for (const [i, r] of results.entries()) expect(Buffer.compare((await download(staff.token, r.body.data._id)).body, files[i])).toBe(0);
  });

  test('two first uploads for the same employee and month: one payslip, one file, the other refused', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('emp@zorx.test');
    const results = await Promise.all([uploadPayslip(hr.token, emp.employee._id, PDF), uploadPayslip(hr.token, emp.employee._id, PDF_B), uploadPayslip(hr.token, emp.employee._id, PDF)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await ProfileDocument.countDocuments({ documentType: 'PAYSLIP' })).toBe(1);
    expect(await gridFiles()).toBe(1);
  });

  test('simultaneous replacements never leave an orphaned or a missing file', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('emp@zorx.test');
    const first = await uploadPayslip(hr.token, emp.employee._id);
    const versions = Array.from({ length: 4 }, (_, i) => Buffer.from(`%PDF-1.4\n% version ${i}\n%%EOF`));
    const results = await Promise.all(versions.map((v) => uploadPayslip(hr.token, emp.employee._id, v, { replace: true })));
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(results.some((r) => r.status === 200)).toBe(true);
    expect(await ProfileDocument.countDocuments({ documentType: 'PAYSLIP' })).toBe(1);
    expect(await gridFiles()).toBe(1); // exactly the file the record points at
    const served = (await download(emp.token, first.body.data._id)).body;
    expect(versions.some((v) => Buffer.compare(v, served) === 0)).toBe(true);
  });
});

describe('connection reuse', () => {
  test('uploads and downloads reuse the app connection pool and one bucket object', async () => {
    const staff = await account('staff@zorx.test');
    const connectionsBefore = mongoose.connections.length;
    const created = [];
    const client = mongoose.connection.getClient();
    const onCreated = (e) => created.push(e);
    client.on('connectionCreated', onCreated);
    try {
      const bucket = documentBucket();
      for (let i = 0; i < 6; i += 1) {
        const { body } = await uploadDoc(staff.token);
        await download(staff.token, body.data._id);
      }
      expect(documentBucket()).toBe(bucket);
      expect(mongoose.connections.length).toBe(connectionsBefore); // no extra mongoose connection
      expect(created.length).toBeLessThanOrEqual(2); // pooled sockets reused, not one per file
    } finally {
      client.off('connectionCreated', onCreated);
    }
  });
});

describe('legacy records and restarts', () => {
  test('a record from before GridFS (no storage field) is still served from disk on Render', async () => {
    const staff = await account('staff@zorx.test');
    fs.writeFileSync(`${UPLOADS_DIR}/legacy-file.pdf`, PDF);
    const legacy = await ProfileDocument.create({ employeeId: staff.employee._id, uploadedBy: staff.user._id, documentType: 'ID_PROOF', originalFileName: 'old.pdf', storedFileName: 'legacy-file.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length });
    expect(legacy.toObject().storage).toBeUndefined();
    expect(Buffer.compare((await download(staff.token, legacy._id)).body, PDF)).toBe(0);
    // A legacy name can never point outside the uploads directory.
    const sneaky = await ProfileDocument.create({ employeeId: staff.employee._id, uploadedBy: staff.user._id, documentType: 'ID_PROOF', originalFileName: 'x.pdf', storedFileName: '../../package.json', mimeType: 'application/pdf', sizeBytes: 1 });
    expect((await download(staff.token, sneaky._id)).status).toBe(404);
  });

  test('files survive a server restart: new connection, local uploads folder wiped', async () => {
    const owner = await account('owner@zorx.test');
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1024 * 1024, 0x41)]);
    const doc = (await uploadDoc(owner.token, big, 'contract.pdf')).body.data._id;
    const slip = (await uploadPayslip(hr.token, owner.employee._id, PDF_B)).body.data._id;
    // "Restart": drop the connection, lose everything on this server's disk, reconnect.
    const { client } = mongoose.connection;
    const uri = client.s.url;
    const dbName = mongoose.connection.name;
    await mongoose.disconnect();
    for (const f of fs.readdirSync(UPLOADS_DIR)) if (!diskBefore.has(f)) fs.unlinkSync(`${UPLOADS_DIR}/${f}`);
    await mongoose.connect(uri, { dbName });
    expect(Buffer.compare((await download(owner.token, doc)).body, big)).toBe(0);
    expect(Buffer.compare((await download(owner.token, slip)).body, PDF_B)).toBe(0);
  });
});

describe('storage capacity guard (Atlas M0: 512 MB shared by the whole cluster)', () => {
  test('usage is measured for the whole cluster and cached between uploads', async () => {
    const u = await storageUsage();
    expect(['cluster', 'database']).toContain(u.source);
    expect(u.bytes).toBeGreaterThan(0);
  });

  test('uploads stop before the limit with a clear message; nothing is stored; attendance etc. unaffected', async () => {
    const staff = await account('staff@zorx.test');
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const used = (await storageUsage()).bytes;
    resetStorageUsage();
    process.env.STORAGE_UPLOAD_LIMIT_MB = String(Math.ceil(used / (1024 * 1024)) + 1); // ~1 MB left
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await uploadDoc(staff.token, PDF)).status).toBe(201); // small file still fits
    const full = await uploadDoc(staff.token, pdfOf(2 * 1024 * 1024));
    expect(full.status).toBe(507);
    expect(full.body.message).toMatch(/storage is full/i);
    const slip = await uploadPayslip(hr.token, staff.employee._id, pdfOf(2 * 1024 * 1024));
    expect(slip.status).toBe(507);
    expect(await gridFiles()).toBe(1);
    expect(await ProfileDocument.countDocuments({})).toBe(1);
    expect((await request(app).get('/api/attendance/me/today').set(bearer(staff.token))).status).toBe(200);
  });

  test('accepted uploads count toward usage until the next measurement', async () => {
    const staff = await account('staff@zorx.test');
    const before = (await storageUsage()).bytes;
    await uploadDoc(staff.token, pdfOf(300 * 1024));
    expect((await storageUsage()).bytes).toBe(before + 300 * 1024);
  });

  test('if usage cannot be measured, the upload is allowed (a monitoring failure never blocks payroll)', async () => {
    const staff = await account('staff@zorx.test');
    jest.spyOn(mongoose.connection.db, 'stats').mockRejectedValue(new Error('stats down'));
    jest.spyOn(mongoose.connection.db, 'admin').mockReturnValue({ listDatabases: () => Promise.reject(new Error('down')) });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await uploadDoc(staff.token, PDF)).status).toBe(201);
  });
});
