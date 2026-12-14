import fs from 'node:fs';
import request from 'supertest';
import mongoose from 'mongoose';
import { jest } from '@jest/globals';
import { startTestDb, stopTestDb, clearTestDb } from './testDb.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models/User.js';
import { Employee } from '../src/models/Employee.js';
import { PayrollEntry } from '../src/models/PayrollEntry.js';
import { PayrollImport } from '../src/models/PayrollImport.js';
import { ProfileDocument } from '../src/models/ProfileDocument.js';
import { Notification } from '../src/models/Notification.js';
import { ROLES } from '../src/utils/constants.js';
import { zip, readXlsx } from '../src/utils/xlsx.js';
import { TEMPLATE_HEADERS } from '../src/services/payrollImportService.js';
import { resetStorageUsage } from '../src/services/storageGuard.js';

// Synthetic data only. Workbooks are built the way Excel saves them: shared strings,
// compressed parts, formulas WITH saved results, a title row above the header, a totals row.
const app = createApp();
const PASSWORD = 'Test@12345';
const PERIOD = '2026-11';
const HEADER = ['SL NO.', 'NAME', 'BASIC SALARY', 'W.D', 'LEAVE', 'NP', 'GROSS SALARY', 'OT(hour)', 'OT ALLOWANCE', 'PUNCHING FINE', 'OTHER FINE', 'TOTAL DEDUCTION', 'NET SALARY', 'BANK NAME', 'BANK ACC', 'IFSC CODE', 'BRANCH'];
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const col = (i) => String.fromCharCode(65 + i);

/** rows: arrays of string | number | { f, v } (formula with saved result) | { f } (no result) | { num: '1.23E+15' } */
function excelLike(rows, { title = 'ZORX INDIA SALARY NOVEMBER 2026' } = {}) {
  const shared = [];
  const sid = (s) => {
    let i = shared.indexOf(s);
    if (i < 0) i = shared.push(s) - 1;
    return i;
  };
  const all = [[title], [], HEADER, ...rows];
  const xmlRows = all
    .map((r, ri) =>
      `<row r="${ri + 1}">${r
        .map((v, ci) => {
          const ref = `${col(ci)}${ri + 1}`;
          if (v === null || v === undefined || v === '') return '';
          if (typeof v === 'number') return `<c r="${ref}" s="1"><v>${v}</v></c>`;
          if (typeof v === 'string') return `<c r="${ref}" t="s"><v>${sid(v)}</v></c>`;
          if (v.num) return `<c r="${ref}"><v>${v.num}</v></c>`;
          return `<c r="${ref}"><f>${v.f}</f>${v.v !== undefined ? `<v>${v.v}</v>` : ''}</c>`;
        })
        .join('')}</row>`
    )
    .join('');
  const sst = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared.map((s) => `<si><t>${s.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`;
  return zip([
    { name: '[Content_Types].xml', data: '<Types/>' },
    { name: 'xl/workbook.xml', data: '<workbook xmlns:r="r"><sheets><sheet name="NOV 2026" sheetId="1" r:id="rId1"/></sheets></workbook>', deflate: true },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
    { name: 'xl/sharedStrings.xml', data: sst, deflate: true },
    { name: 'xl/worksheets/sheet1.xml', data: `<worksheet><sheetData>${xmlRows}</sheetData></worksheet>`, deflate: true },
  ]);
}
/** One consistent row: net = gross + OT − (punching + other). */
function row(sl, name, { basic = 25000, gross = 25000, ot = 1125.5, pf = 100, of = 0, acct = '00123456789', ifsc = 'SBIN0001234' } = {}) {
  const r = sl + 3;
  return [sl, name, basic, 26, 1, '0', gross, 4.5, ot, pf, of, { f: `J${r}+K${r}`, v: pf + of }, { f: `G${r}+I${r}-L${r}`, v: Math.round((gross + ot - pf - of) * 100) / 100 }, 'State Bank of India', acct, ifsc, 'Palakkad'];
}

async function person(email, role, first, last, code = '') {
  const user = await User.create({ email, passwordHash: await User.hashPassword(PASSWORD), role });
  const employee = await Employee.create({ userId: user._id, employeeCode: code, firstName: first, lastName: last, designation: 'Engineer', joiningDate: new Date('2025-01-06') });
  user.employeeId = employee._id;
  await user.save();
  const token = (await request(app).post('/api/auth/login').send({ email, password: PASSWORD })).body.data.token;
  return { user, employee, token };
}
const upload = (token, buf, period = PERIOD) => request(app).post('/api/payroll/imports').set(bearer(token)).field('period', period).attach('file', buf, { filename: 'Salary Nov 2026.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
// Review is mandatory: each record is reviewed (current version) before publishing.
const publish = async (token, ids) => {
  for (const id of ids) {
    const e = await PayrollEntry.findById(id).lean();
    if (e?.status === 'DRAFT' && !(e.review?.status === 'REVIEWED' && e.review.reviewedVersion === e.version)) await request(app).post(`/api/payroll/${id}/review`).set(bearer(token)).send({ version: e.version, confirm: true });
  }
  return request(app).post('/api/payroll/publish').set(bearer(token)).send({ ids: ids.map(String), confirm: true });
};
const entryOf = (emp) => PayrollEntry.findOne({ employeeId: emp.employee._id, period: PERIOD });
const gridFiles = () => mongoose.connection.db.collection('documents.files').countDocuments({});

let owner;
let hr;
let asha;
let shijin;
let arun1;
let arun2;
let meera;
beforeAll(async () => {
  await startTestDb();
  await Promise.all([PayrollEntry.init(), ProfileDocument.init()]);
});
afterAll(stopTestDb);
beforeEach(async () => {
  await clearTestDb();
  await mongoose.connection.db.collection('documents.files').deleteMany({});
  await mongoose.connection.db.collection('documents.chunks').deleteMany({});
  resetStorageUsage();
  owner = await person('owner@zorx.test', ROLES.SUPER_ADMIN, 'Owner', 'Test');
  hr = await person('hr@zorx.test', ROLES.ADMIN, 'Hema', 'Test');
  asha = await person('asha@zorx.test', ROLES.EMPLOYEE, 'Asha', 'Tester', 'E-ASHA');
  shijin = await person('shijin@zorx.test', ROLES.EMPLOYEE, 'Shijin', 'P');
  arun1 = await person('arun1@zorx.test', ROLES.EMPLOYEE, 'Arun', 'K', 'E-ARUN1');
  arun2 = await person('arun2@zorx.test', ROLES.EMPLOYEE, 'Arun', 'K', 'E-ARUN2');
  meera = await person('meera@zorx.test', ROLES.EMPLOYEE, 'Meera', 'Nair', 'ZX-77');
});
afterEach(() => jest.restoreAllMocks());

describe('Excel import: the existing format', () => {
  test('template: the exact column order (+ optional EMPLOYEE CODE), downloadable by HR only', async () => {
    const res = await request(app).get('/api/payroll/template').set(bearer(hr.token)).buffer(true).parse((r, cb) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(res.status).toBe(200);
    const headers = readXlsx(res.body)[0].rows[0].map((c) => c.value);
    expect(headers).toEqual(TEMPLATE_HEADERS);
    expect(TEMPLATE_HEADERS.filter((h) => h !== 'EMPLOYEE CODE')).toEqual(HEADER);
    expect((await request(app).get('/api/payroll/template').set(bearer(asha.token))).status).toBe(403);
  });

  test('title row, formulas with saved results, totals row: matched by name, exact paise, drafts created', async () => {
    const file = excelLike([row(1, 'Asha Tester'), row(2, 'SHIJIN  P.'), ['', 'TOTAL', 50000, '', '', '', 50000, '', 2251, 200, 0, 200, 52051]]);
    const res = await upload(hr.token, file);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ headerRow: 3, summary: { rows: 2, drafted: 2, withErrors: 0 } });
    const e = await entryOf(shijin);
    expect(e).toMatchObject({ source: 'EXCEL', status: 'DRAFT', grossPaise: 2612550, deductionsPaise: 10000, netPaise: 2602550 });
    expect(e.excel).toMatchObject({ basicPaise: 2500000, grossPaise: 2500000, otAllowancePaise: 112550, punchingFinePaise: 10000, otherFinePaise: 0, totalDeductionPaise: 10000, netPaise: 2602550, workingDays: 26, leave: 1, np: '0', otHours: 4.5, sheetName: 'SHIJIN  P.' });
    expect(e.bank).toMatchObject({ name: 'State Bank of India', accountMasked: 'XXXXXXX6789', accountLast4: '6789', ifsc: 'SBIN0001234', branch: 'Palakkad' });
    expect(e.issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  test('the full bank account number is never stored (only the masked form)', async () => {
    await upload(hr.token, excelLike([row(1, 'Asha Tester', { acct: '00987654321012' })]));
    for (const c of ['payrollentries', 'payrollimports']) {
      const dump = JSON.stringify(await mongoose.connection.db.collection(c).find({}).toArray());
      expect(dump).not.toContain('00987654321012');
      expect(dump).toContain('XXXXXXXXXX1012');
    }
  });

  test('ambiguous and unmatched names are never guessed; HR resolves them; the code column wins', async () => {
    const file = excelLike([row(1, 'Arun K'), row(2, 'Nobody Here'), row(3, 'Asha Tester')]);
    const res = await upload(hr.token, file);
    const rows = res.body.data.rows;
    expect(rows.map((r) => r.matchStatus)).toEqual(['AMBIGUOUS', 'UNMATCHED', 'MATCHED']);
    expect(rows[0].candidates.sort()).toEqual([String(arun1.employee._id), String(arun2.employee._id)].sort());
    expect(await PayrollEntry.countDocuments({ period: PERIOD })).toBe(1);
    const m = await request(app).post(`/api/payroll/imports/${res.body.data._id}/rows/4/match`).set(bearer(hr.token)).send({ employeeId: String(arun2.employee._id) });
    expect(m.status).toBe(200);
    expect(await entryOf(arun2)).not.toBeNull();
    expect(await entryOf(arun1)).toBeNull();
    // Mapping another row to an employee already drafted from this file is refused.
    expect((await request(app).post(`/api/payroll/imports/${res.body.data._id}/rows/5/match`).set(bearer(hr.token)).send({ employeeId: String(arun2.employee._id) })).status).toBe(409);
  });

  test('EMPLOYEE CODE column: matches by code; an unknown code is an error, not a name guess', async () => {
    const H = [...HEADER.slice(0, 2), 'EMPLOYEE CODE', ...HEADER.slice(2)];
    const r1 = row(1, 'Meera N');
    const r2 = row(2, 'Asha Tester');
    const body = [[...r1.slice(0, 2), 'zx-77', ...r1.slice(2)], [...r2.slice(0, 2), 'NOPE-1', ...r2.slice(2)]].map((r, i) => r.map((v) => (v && v.f ? { f: v.f, v: v.v } : v)));
    const file = excelLike(body);
    // swap in the header with the code column
    const sheets = readXlsx(file);
    expect(sheets[0].rows[2].length).toBe(17);
    const withCode = (() => {
      const all = [[ 'T' ], [], H, ...body];
      const shared = [];
      const sid = (s) => (shared.includes(s) ? shared.indexOf(s) : shared.push(s) - 1);
      const x = all.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => (v === '' || v === undefined || v === null ? '' : typeof v === 'number' ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : typeof v === 'string' ? `<c r="${col(ci)}${ri + 1}" t="s"><v>${sid(v)}</v></c>` : `<c r="${col(ci)}${ri + 1}"><f>F</f><v>${v.v}</v></c>`)).join('')}</row>`).join('');
      return zip([
        { name: 'xl/workbook.xml', data: '<workbook xmlns:r="r"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' },
        { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
        { name: 'xl/sharedStrings.xml', data: `<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>` },
        { name: 'xl/worksheets/sheet1.xml', data: `<worksheet><sheetData>${x}</sheetData></worksheet>` },
      ]);
    })();
    const res = await upload(hr.token, withCode);
    const [a, b] = res.body.data.rows;
    expect(a).toMatchObject({ matchStatus: 'MATCHED', employeeId: String(meera.employee._id) });
    expect(a.issues.some((i) => i.level === 'warning' && /belongs to Meera Nair/.test(i.message))).toBe(true);
    expect(b.matchStatus).toBe('UNMATCHED');
  });

  test('duplicate rows for one employee: both flagged, no draft', async () => {
    const res = await upload(hr.token, excelLike([row(1, 'Asha Tester'), row(2, 'asha tester')]));
    expect(res.body.data.rows.map((r) => r.matchStatus)).toEqual(['DUPLICATE', 'DUPLICATE']);
    expect(await entryOf(asha)).toBeNull();
  });
});

describe('Excel import: validation (flagged, never corrected)', () => {
  test('inconsistent totals, text amounts, negatives, rounding, bank number lost to Excel', async () => {
    const bad = row(1, 'Asha Tester');
    bad[12] = { f: 'G4+I4-L4', v: 99999 }; // wrong net
    const text = row(2, 'Shijin P');
    text[6] = 'twenty five';
    const neg = row(3, 'Meera Nair', { pf: -5, of: 5 });
    const dec = row(4, 'Owner Test', { ot: 100.555 });
    dec[11] = { f: 'J7+K7', v: 100 };
    dec[12] = { f: 'G7+I7-L7', v: 25000.56 };
    const acct = row(5, 'Hema Test');
    acct[14] = { num: '1.23456789012E+15' };
    const res = await upload(hr.token, excelLike([bad, text, neg, dec, acct]));
    const rows = res.body.data.rows;
    const msgs = (i) => rows[i].issues.map((x) => `${x.level}:${x.message}`).join(' | ');
    expect(msgs(0)).toMatch(/error:NET SALARY \(99999\.00\) ≠ GROSS \+ OT ALLOWANCE − TOTAL DEDUCTION \(26025\.50\)/);
    expect(msgs(1)).toMatch(/error:GROSS SALARY is not a number/);
    expect(msgs(2)).toMatch(/error:PUNCHING FINE is negative/);
    expect(msgs(3)).toMatch(/warning:OT ALLOWANCE has more than 2 decimals \(100\.555\)/);
    expect(msgs(4)).toMatch(/error:BANK ACC was saved as a number and lost digits/);
    // The approved values are kept as written: net stays 99,999.00, it is not "fixed".
    expect((await entryOf(asha)).excel.netPaise).toBe(9999900);
  });

  test('formula cells saved without results (file written by another tool) are refused per field', async () => {
    const res = await upload(hr.token, fs.readFileSync(new URL('./fixtures/payroll-openpyxl-formulas.xlsx', import.meta.url)));
    const issues = res.body.data.rows[0].issues.map((i) => i.message).join(' | ');
    expect(issues).toMatch(/TOTAL DEDUCTION is a formula without a saved result/);
    expect(issues).toMatch(/NET SALARY is a formula without a saved result/);
    expect(issues).not.toMatch(/is required/); // reported once per field
    expect((await entryOf(asha)).bank.accountMasked).toBe('XXXXXXX6789'); // text cell kept its leading zeros
  });

  test('a draft with errors cannot be published; HR corrects it in the draft and it publishes', async () => {
    const bad = row(1, 'Asha Tester');
    bad[12] = { f: 'x', v: 1 };
    await upload(hr.token, excelLike([bad]));
    const e = await entryOf(asha);
    const r1 = await publish(hr.token, [e._id]);
    expect(r1.body.data[0]).toMatchObject({ ok: false });
    expect(r1.body.data[0].message).toMatch(/Not reviewed/); // the mismatch blocks the review itself
    expect((await entryOf(asha)).status).toBe('DRAFT');
    const fix = await request(app).patch(`/api/payroll/${e._id}`).set(bearer(hr.token)).send({ excel: { net: 26025.5 } });
    expect(fix.status).toBe(200);
    expect(fix.body.data.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect((await publish(hr.token, [e._id])).body.data[0].ok).toBe(true);
  });

  test('wrong file types and garbage are refused clearly', async () => {
    const csv = await request(app).post('/api/payroll/imports').set(bearer(hr.token)).field('period', PERIOD).attach('file', Buffer.from('NAME,NET\nA,1'), { filename: 'x.csv' });
    expect(csv.status).toBe(400);
    const noHeader = await upload(hr.token, excelLike([['x', 'y']], { title: 'nothing here' }).subarray(0) && zip([{ name: 'xl/workbook.xml', data: '<workbook/>' }]));
    expect(noHeader.status).toBe(400);
  });
});

describe('Excel payroll: publishing, isolation and history', () => {
  test('bulk publish; each employee sees only their own payslip with net, date and publisher', async () => {
    await upload(hr.token, excelLike([row(1, 'Asha Tester'), row(2, 'Shijin P', { gross: 30000, ot: 0, pf: 0 })]));
    const ids = [(await entryOf(asha))._id, (await entryOf(shijin))._id];
    const res = await publish(owner.token, ids);
    expect(res.body.data.every((r) => r.ok)).toBe(true);
    const mine = await request(app).get('/api/documents/payslips/me').set(bearer(shijin.token));
    expect(mine.headers['cache-control']).toMatch(/no-store/);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ payslipPeriod: PERIOD, netPaise: 3000000, publishedByName: 'Owner Test' });
    const dl = await request(app).get(`/api/documents/${mine.body.data[0]._id}/download`).set(bearer(shijin.token));
    expect(dl.status).toBe(200);
    expect((await request(app).get(`/api/documents/${mine.body.data[0]._id}/download`).set(bearer(asha.token))).status).toBe(403);
    const pdf = Buffer.from(dl.body).toString('latin1');
    expect(pdf).toMatch(/\/Count 1/);
    expect(await Notification.countDocuments({ type: 'PAYSLIP_PUBLISHED' })).toBe(2);
  });

  test('partial failure: one storage failure is reported, nothing is left half-published, a retry succeeds', async () => {
    await upload(hr.token, excelLike([row(1, 'Asha Tester'), row(2, 'Shijin P')]));
    const ids = [(await entryOf(asha))._id, (await entryOf(shijin))._id];
    const real = mongoose.mongo.GridFSBucket.prototype.openUploadStream;
    let calls = 0;
    jest.spyOn(mongoose.mongo.GridFSBucket.prototype, 'openUploadStream').mockImplementation(function (...args) {
      calls += 1;
      const s = real.apply(this, args);
      if (calls === 2) s.end = () => process.nextTick(() => s.emit('error', new Error('network reset')));
      return s;
    });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await publish(hr.token, ids);
    expect(res.body.data.map((r) => r.ok)).toEqual([true, false]);
    jest.restoreAllMocks();
    const failed = await entryOf(shijin);
    expect(failed).toMatchObject({ status: 'DRAFT' });
    expect(failed.lastPublishError).toMatch(/could not be saved/);
    expect(await ProfileDocument.countDocuments({ employeeId: shijin.employee._id })).toBe(0);
    expect(await gridFiles()).toBe(1);
    const retry = await publish(hr.token, ids);
    expect(retry.body.data).toEqual([expect.objectContaining({ ok: true, alreadyPublished: true }), expect.objectContaining({ ok: true })]);
    expect(await gridFiles()).toBe(2);
  });

  test('a failure after the employee record was switched restores the previously uploaded PDF', async () => {
    const PDF = Buffer.from('%PDF-1.4\n% uploaded by HR\n%%EOF');
    const up = await request(app).post('/api/documents/payslips').set(bearer(hr.token)).field('employeeId', String(asha.employee._id)).field('period', PERIOD).attach('file', PDF, { filename: 'p.pdf', contentType: 'application/pdf' });
    expect(up.status).toBe(201);
    const before = await ProfileDocument.findOne({ employeeId: asha.employee._id }).lean();
    const imp = await upload(hr.token, excelLike([row(1, 'Asha Tester')]));
    expect(imp.body.data.rows[0].issues.some((i) => /uploaded payslip PDF exists/.test(i.message))).toBe(true);
    const e = await entryOf(asha);
    const realFind = PayrollEntry.findOneAndUpdate.bind(PayrollEntry);
    jest.spyOn(PayrollEntry, 'findOneAndUpdate').mockImplementation((filter, update, opts) => (update?.$set?.status === 'PUBLISHED' ? Promise.reject(new Error('write failed')) : realFind(filter, update, opts)));
    const res = await publish(hr.token, [e._id]);
    expect(res.body.data[0].ok).toBe(false);
    jest.restoreAllMocks();
    const after = await ProfileDocument.findOne({ employeeId: asha.employee._id }).lean();
    expect(after.storedFileName).toBe(before.storedFileName); // the employee still sees the uploaded PDF
    expect((await entryOf(asha)).status).toBe('DRAFT');
    // Then it publishes; the uploaded file is kept for audit.
    expect((await publish(hr.token, [e._id])).body.data[0].ok).toBe(true);
    const published = await entryOf(asha);
    expect(published.revisions[0].previousFileId).toBe(before.storedFileName);
    expect(await gridFiles()).toBe(2);
  });

  test('re-importing a published month is refused for that row; after "Correct" the import revises it', async () => {
    await upload(hr.token, excelLike([row(1, 'Asha Tester')]));
    const e = await entryOf(asha);
    await publish(hr.token, [e._id]);
    const again = await upload(hr.token, excelLike([row(1, 'Asha Tester', { gross: 26000 })]));
    expect(again.body.data.rows[0]).toMatchObject({ matchStatus: 'PUBLISHED' });
    expect((await entryOf(asha)).excel.grossPaise).toBe(2500000); // published values untouched
    await request(app).post(`/api/payroll/${e._id}/revise`).set(bearer(hr.token)).send({ reason: 'Revised gross salary' });
    await upload(hr.token, excelLike([row(1, 'Asha Tester', { gross: 26000 })]));
    const rev = await entryOf(asha);
    expect(rev).toMatchObject({ status: 'DRAFT', revision: 2 });
    expect(rev.excel.grossPaise).toBe(2600000);
    expect((await publish(hr.token, [e._id])).body.data[0]).toMatchObject({ ok: true, reference: expect.stringMatching(/-R2$/) });
    expect(await ProfileDocument.countDocuments({ employeeId: asha.employee._id, documentType: 'PAYSLIP' })).toBe(1);
  });

  test('HR and Super Admin only', async () => {
    const file = excelLike([row(1, 'Asha Tester')]);
    expect((await upload(asha.token, file)).status).toBe(403);
    expect((await upload(owner.token, file)).status).toBe(201);
    expect((await request(app).get('/api/payroll/imports').set(bearer(asha.token)).query({ period: PERIOD })).status).toBe(403);
    expect(await PayrollImport.countDocuments({})).toBe(1);
  });
});
