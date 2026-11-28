import fs from 'node:fs';
import request from 'supertest';
import { jest } from '@jest/globals';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { ROLES } from '../src/utils/constants.js';
import { UPLOADS_DIR, MAX_DOCUMENT_BYTES, setBlobApiForTests } from '../src/services/fileStorageService.js';
import { invalidatePrincipalCache } from '../src/services/principalCache.js';

// Employee documents and payslips in a PRIVATE Vercel Blob store (an in-memory
// fake of @vercel/blob that refuses anything but private access), plus the disk
// store Render keeps using, and the authorization in front of both.

const app = createApp();
const PASSWORD = 'Test@12345';
const CLIENT = { 'X-ZORX-Client': 'session', 'X-ZORX-CSRF': '1' };
const PDF = Buffer.from('%PDF-1.4\n% employee document\n');
const PDF_B = Buffer.from('%PDF-1.4\n% replacement payslip\n');
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

function fakeBlob() {
  const files = new Map();
  const calls = { put: [], get: [], del: [] };
  const mustBePrivate = (opts) => {
    if (opts?.access !== 'private') throw new Error(`blob access must be private, got ${opts?.access}`);
  };
  return {
    files,
    calls,
    async put(pathname, body, opts) {
      mustBePrivate(opts);
      if (files.has(pathname) && !opts.allowOverwrite) throw new Error('blob already exists');
      calls.put.push({ pathname, opts });
      files.set(pathname, { bytes: Buffer.from(body), contentType: opts.contentType });
      return { pathname, url: `https://store.private.blob.vercel-storage.com/${pathname}` };
    },
    async get(pathname, opts) {
      mustBePrivate(opts);
      calls.get.push(pathname);
      const f = files.get(pathname);
      if (!f) return null;
      return { statusCode: 200, stream: new Blob([f.bytes]).stream(), headers: new Headers({ 'content-type': f.contentType }), blob: { pathname } };
    },
    async del(pathname) {
      calls.del.push(pathname);
      files.delete(pathname);
    },
  };
}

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

/** Downloads as raw bytes. */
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

let blob;
let diskBefore;
const newDiskFiles = () => fs.readdirSync(UPLOADS_DIR).filter((f) => !diskBefore.has(f));

beforeAll(startTestDb);
afterAll(async () => {
  setBlobApiForTests(null);
  await stopTestDb();
});
beforeEach(async () => {
  await clearTestDb();
  invalidatePrincipalCache();
  blob = fakeBlob();
  setBlobApiForTests(blob);
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_fake_for_tests';
  diskBefore = new Set(fs.existsSync(UPLOADS_DIR) ? fs.readdirSync(UPLOADS_DIR) : []);
});
afterEach(() => {
  process.env.BLOB_READ_WRITE_TOKEN = '';
  delete process.env.VERCEL;
  for (const f of fs.existsSync(UPLOADS_DIR) ? newDiskFiles() : []) fs.unlinkSync(`${UPLOADS_DIR}/${f}`);
});

describe('private Blob storage', () => {
  test('an upload is written to the PRIVATE store under a random name, never to disk', async () => {
    const staff = await account('staff@zorx.test');
    const res = await uploadDoc(staff.token, PDF, '../../etc/passwd.pdf');
    expect(res.status).toBe(201);
    expect(blob.calls.put).toHaveLength(1);
    const { pathname, opts } = blob.calls.put[0];
    expect(opts).toMatchObject({ access: 'private', contentType: 'application/pdf', addRandomSuffix: false, allowOverwrite: false });
    expect(pathname).toMatch(/^hrms\/documents\/[0-9a-f-]{36}\.pdf$/); // not derived from the client's file name
    const doc = await ProfileDocument.findById(res.body.data._id).lean();
    expect(doc).toMatchObject({ storage: 'blob', storedFileName: pathname, originalFileName: 'passwd.pdf' });
    expect(newDiskFiles()).toEqual([]);
  });

  test('the owner and back office can download the exact bytes; others cannot, and the store is not even read for them', async () => {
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

    const reads = blob.calls.get.length;
    expect((await download(other.token, id)).status).toBe(403);
    expect((await download(null, id)).status).toBe(401);
    expect((await download('forged.token.x', id)).status).toBe(401);
    expect(blob.calls.get.length).toBe(reads); // authorization happens before the file is opened
  });

  test('a file missing from the store gives 404, not a broken response', async () => {
    const owner = await account('owner@zorx.test');
    const { body } = await uploadDoc(owner.token);
    blob.files.clear();
    const res = await download(owner.token, body.data._id);
    expect(res.status).toBe(404);
  });

  test('payslip replacement deletes the old file; a refused duplicate leaves no orphan; storage details never reach clients', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('emp@zorx.test');
    const first = await uploadPayslip(hr.token, emp.employee._id);
    expect(first.status).toBe(201);
    expect(first.body.data.storedFileName).toBeUndefined();
    expect(first.body.data.storage).toBeUndefined();
    const oldPath = blob.calls.put[0].pathname;

    const dup = await uploadPayslip(hr.token, emp.employee._id, PDF_B);
    expect(dup.status).toBe(409);
    expect(blob.files.size).toBe(1); // the refused upload's file was removed again
    expect(blob.files.has(oldPath)).toBe(true);

    const replaced = await uploadPayslip(hr.token, emp.employee._id, PDF_B, { replace: true });
    expect(replaced.status).toBe(200);
    expect(blob.calls.del).toContain(oldPath);
    expect(blob.files.size).toBe(1);
    expect(Buffer.compare((await download(emp.token, first.body.data._id)).body, PDF_B)).toBe(0);

    const list = await request(app).get('/api/documents/payslips/me').set(bearer(emp.token));
    expect(list.body.data.every((p) => p.storedFileName === undefined && p.storage === undefined)).toBe(true);
    // Another employee can never read it.
    const stranger = await account('stranger@zorx.test');
    expect((await download(stranger.token, first.body.data._id)).status).toBe(403);
  });

  test('invalid uploads never reach the store', async () => {
    const staff = await account('staff@zorx.test');
    const bad = await request(app).post('/api/documents').set(bearer(staff.token)).field('documentType', 'NOT_A_TYPE').attach('file', PDF, { filename: 'x.pdf', contentType: 'application/pdf' });
    expect(bad.status).toBe(400);
    const exe = await uploadDoc(staff.token, Buffer.from('MZ'), 'x.exe', 'application/x-msdownload');
    expect(exe.status).toBe(400);
    expect(blob.calls.put).toHaveLength(0);
  });

  test('on Vercel with a Blob store configured, uploads are accepted (no longer refused)', async () => {
    process.env.VERCEL = '1';
    const staff = await account('staff@zorx.test');
    expect((await uploadDoc(staff.token)).status).toBe(201);
  });
});

describe('file size limits (4 MB through a Vercel Function)', () => {
  test('exactly 4 MB is accepted; one byte more is refused with a clear message and nothing stored', async () => {
    const staff = await account('staff@zorx.test');
    const exact = Buffer.alloc(MAX_DOCUMENT_BYTES, 0x20);
    expect((await uploadDoc(staff.token, exact)).status).toBe(201);
    const over = await uploadDoc(staff.token, Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 0x20));
    expect(over.status).toBe(400);
    expect(over.body.message).toBe('File size exceeds the allowed limit of 4MB.');
    expect(blob.calls.put).toHaveLength(1);
  });

  test('a maximum-size upload, multipart framing included, stays under the 4.5 MB request limit', async () => {
    const form = new FormData();
    form.append('employeeId', '6aabbaa30b288c0fd12d653e');
    form.append('period', '2026-10');
    form.append('replace', 'true');
    form.append('file', new Blob([Buffer.alloc(MAX_DOCUMENT_BYTES)], { type: 'application/pdf' }), 'a-long-payslip-file-name-for-october-2026.pdf');
    const body = await new Response(form).arrayBuffer();
    expect(body.byteLength).toBeLessThan(4_500_000);
    expect(body.byteLength - MAX_DOCUMENT_BYTES).toBeLessThan(2_000); // framing overhead
  });

  test('downloads stay below the 4.5 MB response limit (largest file is 4 MB, and it is streamed)', () => {
    expect(MAX_DOCUMENT_BYTES).toBeLessThan(4_500_000);
  });
});

describe('Render compatibility (rollback)', () => {
  test('without a Blob store, Render stores and serves files on disk exactly as before', async () => {
    process.env.BLOB_READ_WRITE_TOKEN = '';
    const staff = await account('staff@zorx.test');
    const res = await uploadDoc(staff.token);
    expect(res.status).toBe(201);
    expect(blob.calls.put).toHaveLength(0);
    expect(newDiskFiles()).toHaveLength(1);
    const doc = await ProfileDocument.findById(res.body.data._id).lean();
    expect(doc.storage).toBe('disk');
    expect(Buffer.compare((await download(staff.token, doc._id)).body, PDF)).toBe(0);
  });

  test('a record from before this change (no storage field) is read from disk', async () => {
    process.env.BLOB_READ_WRITE_TOKEN = '';
    const staff = await account('staff@zorx.test');
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.writeFileSync(`${UPLOADS_DIR}/legacy-file.pdf`, PDF);
    const legacy = await ProfileDocument.create({ employeeId: staff.employee._id, uploadedBy: staff.user._id, documentType: 'ID_PROOF', originalFileName: 'old.pdf', storedFileName: 'legacy-file.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length });
    expect(legacy.toObject().storage).toBeUndefined();
    expect(Buffer.compare((await download(staff.token, legacy._id)).body, PDF)).toBe(0);
  });

  test('Render with the Blob token reads files uploaded on Vercel; without it, a clear 503 (not a misleading 404)', async () => {
    const staff = await account('staff@zorx.test');
    process.env.VERCEL = '1';
    const { body } = await uploadDoc(staff.token);
    delete process.env.VERCEL; // now "Render"
    expect(Buffer.compare((await download(staff.token, body.data._id)).body, PDF)).toBe(0);
    process.env.BLOB_READ_WRITE_TOKEN = '';
    const res = await download(staff.token, body.data._id);
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body.toString()).code).toBe('DOCUMENT_STORAGE_UNAVAILABLE');
  });

  test('a store failure while deleting a replaced file never fails the request', async () => {
    const hr = await account('hr@zorx.test', ROLES.ADMIN);
    const emp = await account('emp@zorx.test');
    await uploadPayslip(hr.token, emp.employee._id);
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    blob.del = async () => {
      throw new Error('store temporarily unavailable');
    };
    try {
      expect((await uploadPayslip(hr.token, emp.employee._id, PDF_B, { replace: true })).status).toBe(200);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('could not delete a stored file'));
    } finally {
      error.mockRestore();
    }
  });
});
