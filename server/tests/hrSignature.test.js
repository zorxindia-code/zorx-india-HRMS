import request from 'supertest';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { PayrollEntry } from '../src/models/PayrollEntry.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { StaffSignature } from '../src/models/StaffSignature.js';
import { AuditLog } from '../src/models/AuditLog.js';
import { ROLES } from '../src/utils/constants.js';
import { resetStorageUsage } from '../src/services/storageGuard.js';

// Synthetic signatures only (generated strokes), never a real person's.
const app = createApp();
const PASSWORD = 'Test@12345';
const PERIOD = '2026-11';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const binary = (r) => r.buffer(true).parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

async function person(email, role, first) {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: `E-${first}`, firstName: first, lastName: '.', designation: role === ROLES.ADMIN ? 'HR Manager' : 'Engineer', joiningDate: new Date('2025-01-06') });
  user.employeeId = employee._id;
  await user.save();
  const token = (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { user, employee, token };
}
const strokes = (color = '#1d2a8a') =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><path d="M10 90 C 60 10, 90 10, 120 70 S 200 110, 230 30" stroke="${color}" stroke-width="5" fill="none"/></svg>`);
const transparentPng = (color) => sharp(strokes(color)).png().toBuffer();
const flatJpeg = () => sharp(strokes()).flatten({ background: '#ffffff' }).jpeg().toBuffer();
const flatPng = () => sharp(strokes()).flatten({ background: '#ffffff' }).png().toBuffer();

let owner;
let hr;
let asha;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([PayrollEntry.init(), ProfileDocument.init(), StaffSignature.init()]);
});
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  await mongoose.connection.db.collection('documents.chunks').deleteMany({});
  resetStorageUsage();
  owner = await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Owner');
  hr = await person('hr@zorx.test', ROLES.ADMIN, 'Hema');
  asha = await person('asha@zorx.test', ROLES.EMPLOYEE, 'Asha');
});

const uploadSig = (t, buf, name = 'sig.png') => request(app).put('/api/payroll/signature/me').set(bearer(t)).attach('file', buf, name);
async function draft() {
  await request(app).post('/api/payroll/prepare').set(bearer(hr.token)).send({ period: PERIOD, employeeIds: [String(asha.employee._id)] }).expect(200);
  const e = await PayrollEntry.findOne({ employeeId: asha.employee._id, period: PERIOD });
  await request(app).patch(`/api/payroll/${e._id}`).set(bearer(hr.token)).send({ earnings: [{ label: 'Basic salary', amount: 25000 }], deductions: [], payableDays: 26 }).expect(200);
  return PayrollEntry.findById(e._id).lean();
}
const review = (t, e, extra = {}) => request(app).post(`/api/payroll/${e._id}/review`).set(bearer(t)).send({ version: e.version, confirm: true, ...extra });
const publish = (t, e) => request(app).post('/api/payroll/publish').set(bearer(t)).send({ ids: [String(e._id)], confirm: true });
const preview = (t, e) => binary(request(app).get(`/api/payroll/${e._id}/preview`).set(bearer(t)));
const hasSignatureImage = (pdf) => pdf.toString('latin1').includes('/SMask');
async function publishedPdf() {
  const doc = await ProfileDocument.findOne({ employeeId: asha.employee._id, payslipPeriod: PERIOD }).lean();
  return (await binary(request(app).get(`/api/documents/${doc._id}/download`).set(bearer(asha.token))).expect(200)).body;
}

describe('own signature: upload, privacy, validation', () => {
  test('HR saves their own signature; name/title default from their profile ("Hema ." → "Hema")', async () => {
    const res = await uploadSig(hr.token, await transparentPng()).expect(200);
    expect(res.body.data).toMatchObject({ signatoryName: 'Hema', signatoryTitle: 'HR Manager', version: 1 });
    expect(res.body.data.data).toBeUndefined();
    const img = await binary(request(app).get('/api/payroll/signature/me/image').set(bearer(hr.token))).expect(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['cache-control']).toMatch(/no-store/);
    expect((await sharp(img.body).metadata()).hasAlpha).toBe(true);
    expect(await AuditLog.countDocuments({ action: 'SIGNATURE_UPLOADED' })).toBe(1);
  });

  test('nobody else can see or use it: Super Admin sees only their own (none); employees and anonymous are refused', async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    expect((await request(app).get('/api/payroll/signature/me').set(bearer(owner.token)).expect(200)).body.data).toBeNull();
    await request(app).get('/api/payroll/signature/me/image').set(bearer(owner.token)).expect(404);
    await request(app).get('/api/payroll/signature/me').set(bearer(asha.token)).expect(403);
    await request(app).put('/api/payroll/signature/me').set(bearer(asha.token)).attach('file', await transparentPng(), 'x.png').expect(403);
    await request(app).get('/api/payroll/signature/me/image').expect(401);
  });

  test('a photo of paper is refused: JPEG, or PNG without transparency, or not an image', async () => {
    expect((await uploadSig(hr.token, await flatJpeg(), 'sig.jpg').expect(400)).body.message).toMatch(/PNG/);
    expect((await uploadSig(hr.token, await flatPng()).expect(400)).body.message).toMatch(/transparent/);
    await uploadSig(hr.token, Buffer.from('not an image'), 'sig.png').expect(400);
    expect(await StaffSignature.countDocuments()).toBe(0);
  });
});

describe('signing a payslip', () => {
  test('HR reviews with "add my signature": preview and published PDF carry it; one page; revision records it', async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    const e = await draft();
    await review(hr.token, e, { applySignature: true }).expect(200);
    const after = await PayrollEntry.findById(e._id).lean();
    expect(after.review.signature).toMatchObject({ applied: true, name: 'Hema', title: 'HR Manager', signatureVersion: 1 });
    expect(String(after.review.reviewedBy)).toBe(String(hr.user._id));

    expect(hasSignatureImage((await preview(hr.token, e).expect(200)).body)).toBe(true);
    // Another admin publishes: the signature is still the reviewer's (HR), as reviewed.
    expect((await publish(owner.token, e).expect(200)).body.data[0].ok).toBe(true);
    const pdf = await publishedPdf();
    expect(hasSignatureImage(pdf)).toBe(true);
    expect(pdf.toString('latin1')).toMatch(/\/Count 1\b/);
    expect(pdf.length).toBeLessThan(100 * 1024);
    const pub = await PayrollEntry.findById(e._id).lean();
    expect(pub.revisions[0]).toMatchObject({ signedByName: 'Hema', signedByTitle: 'HR Manager' });
  });

  test('without the explicit choice there is no signature, even though HR has one on file', async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    const e = await draft();
    await review(hr.token, e).expect(200);
    await publish(hr.token, e).expect(200);
    expect(hasSignatureImage(await publishedPdf())).toBe(false);
  });

  test("another admin reviewing can never apply HR's signature", async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    const e = await draft();
    expect((await review(owner.token, e, { applySignature: true }).expect(400)).body.message).toMatch(/no signature on file/);
    await review(owner.token, e).expect(200);
    await publish(owner.token, e).expect(200);
    expect(hasSignatureImage(await publishedPdf())).toBe(false);
  });

  test('editing after a signed review removes the signature and blocks publishing until reviewed again', async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    const e = await draft();
    await review(hr.token, e, { applySignature: true }).expect(200);
    await request(app).patch(`/api/payroll/${e._id}`).set(bearer(hr.token)).send({ earnings: [{ label: 'Basic salary', amount: 26000 }], deductions: [], payableDays: 26 }).expect(200);
    const edited = await PayrollEntry.findById(e._id).lean();
    expect(edited.review.status).toBe('PENDING');
    expect(edited.review.signature.applied).toBe(false);
    expect((await publish(hr.token, e).expect(200)).body.data[0].ok).toBe(false);
  });

  test('replacing the signature after review blocks publishing (the reviewed signature must match)', async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    const e = await draft();
    await review(hr.token, e, { applySignature: true }).expect(200);
    await uploadSig(hr.token, await transparentPng('#000000')).expect(200);
    const res = await publish(hr.token, e).expect(200);
    expect(res.body.data[0]).toMatchObject({ ok: false });
    expect(res.body.data[0].message).toMatch(/replaced their signature/);
    expect((await PayrollEntry.findById(e._id).lean()).status).toBe('DRAFT');
    // Reviewing again with the new signature publishes.
    const again = await PayrollEntry.findById(e._id).lean();
    await review(hr.token, again, { applySignature: true }).expect(200);
    expect((await publish(hr.token, again).expect(200)).body.data[0].ok).toBe(true);
  });

  test('removing the signature later leaves already published payslips unchanged', async () => {
    await uploadSig(hr.token, await transparentPng()).expect(200);
    const e = await draft();
    await review(hr.token, e, { applySignature: true }).expect(200);
    await publish(hr.token, e).expect(200);
    await request(app).delete('/api/payroll/signature/me').set(bearer(hr.token)).expect(200);
    expect(await StaffSignature.countDocuments()).toBe(0);
    expect(hasSignatureImage(await publishedPdf())).toBe(true);
  });
});
