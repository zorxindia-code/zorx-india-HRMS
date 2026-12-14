// Monthly payroll from HR's existing Excel sheet (columns: SL NO., NAME, BASIC SALARY,
// W.D, LEAVE, NP, GROSS SALARY, OT(hour), OT ALLOWANCE, PUNCHING FINE, OTHER FINE,
// TOTAL DEDUCTION, NET SALARY, BANK NAME, BANK ACC, IFSC CODE, BRANCH; optional
// EMPLOYEE CODE). The sheet's values are the approved ones: they are validated and any
// inconsistency is FLAGGED for HR — never silently corrected or recalculated.
import { readXlsx, writeXlsx, XlsxError } from '../utils/xlsx.js';

/** Normalised header → field. Matching ignores case, spaces and punctuation. */
const COLUMN_ALIASES = {
  slNo: ['SLNO', 'SNO', 'SERIALNO'],
  name: ['NAME', 'EMPLOYEENAME'],
  employeeCode: ['EMPLOYEECODE', 'EMPCODE', 'EMPLOYEEID', 'EMPID'],
  basic: ['BASICSALARY', 'BASIC'],
  workingDays: ['WD', 'WORKINGDAYS'],
  leave: ['LEAVE', 'LEAVES'],
  np: ['NP', 'NETPRESENT', 'NETPRESENTNP'],
  gross: ['GROSSSALARY', 'GROSS'],
  otHours: ['OTHOUR', 'OTHOURS', 'OTHRS'],
  otAllowance: ['OTALLOWANCE'],
  punchingFine: ['PUNCHINGFINE'],
  otherFine: ['OTHERFINE'],
  totalDeduction: ['TOTALDEDUCTION', 'TOTALDEDUCTIONS'],
  net: ['NETSALARY', 'NET'],
  bankName: ['BANKNAME', 'BANK'],
  bankAccount: ['BANKACC', 'BANKACCOUNT', 'BANKACCNO', 'ACCOUNTNO', 'ACCNO'],
  ifsc: ['IFSCCODE', 'IFSC'],
  branch: ['BRANCH'],
};
export const TEMPLATE_HEADERS = ['SL NO.', 'NAME', 'EMPLOYEE CODE', 'BASIC SALARY', 'W.D', 'LEAVE', 'NP', 'GROSS SALARY', 'OT(hour)', 'OT ALLOWANCE', 'PUNCHING FINE', 'OTHER FINE', 'TOTAL DEDUCTION', 'NET SALARY', 'BANK NAME', 'BANK ACC', 'IFSC CODE', 'BRANCH'];
const REQUIRED = ['name', 'basic', 'gross', 'totalDeduction', 'net'];
const EXPECTED = ['basic', 'workingDays', 'leave', 'np', 'gross', 'otHours', 'otAllowance', 'punchingFine', 'otherFine', 'totalDeduction', 'net', 'bankName', 'bankAccount', 'ifsc', 'branch'];
export const NP_LABEL = 'Net Present (NP)';
const LABEL = { basic: 'BASIC SALARY', workingDays: 'W.D', leave: 'LEAVE', np: NP_LABEL, gross: 'GROSS SALARY', otHours: 'OT(hour)', otAllowance: 'OT ALLOWANCE', punchingFine: 'PUNCHING FINE', otherFine: 'OTHER FINE', totalDeduction: 'TOTAL DEDUCTION', net: 'NET SALARY', bankName: 'BANK NAME', bankAccount: 'BANK ACC', ifsc: 'IFSC CODE', branch: 'BRANCH', name: 'NAME', employeeCode: 'EMPLOYEE CODE' };
const MONEY = ['basic', 'gross', 'otAllowance', 'punchingFine', 'otherFine', 'totalDeduction', 'net'];
const OPTIONAL_ZERO = ['otAllowance', 'punchingFine', 'otherFine']; // blank = 0 in this format
const MAX_ROWS = 500;

const norm = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const fieldFor = (header) => Object.keys(COLUMN_ALIASES).find((f) => COLUMN_ALIASES[f].includes(norm(header))) || null;
export const normalizeName = (s) => String(s ?? '').toUpperCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

const issue = (level, field, message) => ({ level, field, message });
const consistency = (field, message) => ({ level: 'error', field, message, code: 'CONSISTENCY' });

/** A money cell → { paise | null, issues }. Values with more than 2 decimals are flagged, not hidden. */
function money(cell, field) {
  const out = { paise: null, issues: [] };
  if (!cell || cell.value === null || cell.value === '') {
    if (cell?.missingResult) out.issues.push(issue('error', field, `${LABEL[field]} is a formula without a saved result. Open the file in Excel, let it calculate, save, and upload again.`));
    return out;
  }
  if (cell.type === 'e') {
    out.issues.push(issue('error', field, `${LABEL[field]} shows an Excel error (${cell.value}).`));
    return out;
  }
  const n = Number(String(cell.value).replace(/[₹,\s]|Rs\.?|INR/gi, ''));
  if (!Number.isFinite(n)) {
    out.issues.push(issue('error', field, `${LABEL[field]} is not a number ("${String(cell.value).slice(0, 30)}").`));
    return out;
  }
  if (n < 0) out.issues.push(issue('error', field, `${LABEL[field]} is negative.`));
  const paise = Math.round(n * 100);
  if (Math.abs(n * 100 - paise) > 1e-6) out.issues.push(issue('warning', field, `${LABEL[field]} has more than 2 decimals (${n}); shown as ${(paise / 100).toFixed(2)}.`));
  out.paise = paise;
  return out;
}

function quantity(cell, field) {
  const out = { value: null, issues: [] };
  if (!cell || cell.value === null || cell.value === '') {
    if (cell?.missingResult) out.issues.push(issue('error', field, `${LABEL[field]} is a formula without a saved result.`));
    return out;
  }
  const n = Number(String(cell.value).trim());
  if (!Number.isFinite(n) || n < 0) {
    out.issues.push(issue('error', field, `${LABEL[field]} must be a number of 0 or more.`));
    return out;
  }
  out.value = Math.round(n * 100) / 100;
  return out;
}

const text = (cell) => (cell?.value === null || cell?.value === undefined ? '' : String(cell.value).trim());

/** "00123456789" → { masked: "XXXXXXX6789", last4: "6789", digits: 11 }. The full number is never kept. */
export function maskAccount(account) {
  const a = String(account || '').replace(/\s+/g, '');
  if (!a) return { masked: '', last4: '', digits: 0 };
  const last4 = a.slice(-4);
  return { masked: `${'X'.repeat(Math.max(0, Math.min(a.length - 4, 12)))}${last4}`, last4, digits: a.length };
}

function bankAccount(cell) {
  const issues = [];
  const raw = text(cell);
  if (!raw) return { bank: maskAccount(''), issues };
  if (cell.type === 'n' && /e/i.test(raw)) {
    issues.push(issue('error', 'bankAccount', 'BANK ACC was saved as a number and lost digits (scientific notation). Format the column as Text, re-enter it and upload again.'));
  } else if (cell.type === 'n') {
    issues.push(issue('warning', 'bankAccount', 'BANK ACC is stored as a number: leading zeros (if any) were lost in Excel. Format the column as Text.'));
  }
  if (!/^[0-9A-Za-z]{6,20}$/.test(raw.replace(/\s+/g, ''))) issues.push(issue('warning', 'bankAccount', 'BANK ACC looks unusual; please check it.'));
  return { bank: maskAccount(raw), issues };
}

/**
 * Validation of one row's values (also used after HR edits a draft). Consistency rules of
 * this format: TOTAL DEDUCTION = PUNCHING FINE + OTHER FINE; NET SALARY = GROSS SALARY +
 * OT ALLOWANCE − TOTAL DEDUCTION. BASIC SALARY is a reference value, never added.
 */
export function validateValues(v) {
  const issues = [];
  for (const f of REQUIRED.filter((f) => f !== 'name')) if (v[`${f}Paise`] === null || v[`${f}Paise`] === undefined) issues.push(issue('error', f, `${LABEL[f]} is required.`));
  const has = (f) => Number.isInteger(v[`${f}Paise`]);
  if (has('totalDeduction')) {
    const fines = (v.punchingFinePaise || 0) + (v.otherFinePaise || 0);
    if (fines !== v.totalDeductionPaise) issues.push(consistency('totalDeduction', `TOTAL DEDUCTION (${(v.totalDeductionPaise / 100).toFixed(2)}) ≠ PUNCHING FINE + OTHER FINE (${(fines / 100).toFixed(2)}).`));
  }
  if (has('gross') && has('net') && has('totalDeduction')) {
    const expected = v.grossPaise + (v.otAllowancePaise || 0) - v.totalDeductionPaise;
    if (expected !== v.netPaise) issues.push(consistency('net', `NET SALARY (${(v.netPaise / 100).toFixed(2)}) ≠ GROSS + OT ALLOWANCE − TOTAL DEDUCTION (${(expected / 100).toFixed(2)}).`));
  }
  if (v.workingDays !== null && v.workingDays !== undefined && v.workingDays > 31) issues.push(issue('error', 'workingDays', 'W.D cannot exceed 31.'));
  if (v.bank?.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.bank.ifsc)) issues.push(issue('warning', 'ifsc', `IFSC CODE "${v.bank.ifsc}" does not look like an Indian IFSC (e.g. SBIN0001234).`));
  return issues;
}

/**
 * Parses the workbook: finds the header row (any sheet, first 20 rows), maps columns,
 * reads every data row. Totals and blank rows are skipped.
 * Returns { sheet, headerRow, mapped: {field: header}, fileIssues, rows: [{ rowNumber, name, employeeCode, values, issues }] }.
 */
export function parsePayrollWorkbook(buffer) {
  let sheets;
  try {
    sheets = readXlsx(buffer, { maxBytes: 20 * 1024 * 1024 });
  } catch (err) {
    throw err instanceof XlsxError ? err : new XlsxError('This file could not be read as an Excel (.xlsx) workbook.');
  }
  for (const sheet of sheets) {
    for (let r = 0; r < Math.min(20, sheet.rows.length); r += 1) {
      const row = sheet.rows[r] || [];
      const cols = {};
      row.forEach((cell, c) => {
        const f = fieldFor(cell?.value);
        if (f && cols[f] === undefined) cols[f] = c;
      });
      if (cols.name === undefined || cols.net === undefined) continue;
      const fileIssues = [];
      const missingRequired = REQUIRED.filter((f) => cols[f] === undefined);
      if (missingRequired.length) throw new XlsxError(`Missing required column(s): ${missingRequired.map((f) => LABEL[f]).join(', ')}.`);
      const missing = EXPECTED.filter((f) => cols[f] === undefined);
      if (missing.length) fileIssues.push(issue('warning', null, `Column(s) not found: ${missing.map((f) => LABEL[f]).join(', ')}.`));
      const rows = [];
      for (let i = r + 1; i < sheet.rows.length; i += 1) {
        const cells = sheet.rows[i] || [];
        const at = (f) => (cols[f] === undefined ? null : cells[cols[f]] || null);
        const name = text(at('name'));
        const anyAmount = MONEY.some((f) => text(at(f)) !== '' || at(f)?.missingResult);
        if (!name && !anyAmount) continue; // blank row
        if (/^(GRAND )?TOTALS?$/.test(normalizeName(name || text(at('slNo')))) || (!name && !text(at('slNo')))) continue; // totals row
        if (rows.length >= MAX_ROWS) throw new XlsxError(`More than ${MAX_ROWS} rows: please split the file.`);
        const issues = [];
        const values = {};
        for (const f of MONEY) {
          const m = money(at(f), f);
          values[`${f}Paise`] = m.paise === null && OPTIONAL_ZERO.includes(f) && !at(f)?.missingResult ? 0 : m.paise;
          issues.push(...m.issues);
        }
        for (const f of ['workingDays', 'leave', 'otHours']) {
          const q = quantity(at(f), f);
          values[f] = q.value;
          issues.push(...q.issues);
        }
        values.np = text(at('np')); // kept exactly as written until HR confirms what NP means
        const acc = bankAccount(at('bankAccount'));
        issues.push(...acc.issues);
        values.bank = { name: text(at('bankName')), accountMasked: acc.bank.masked, accountLast4: acc.bank.last4, ifsc: text(at('ifsc')).toUpperCase(), branch: text(at('branch')) };
        if (!name) issues.push(issue('error', 'name', 'NAME is empty.'));
        const failed = new Set(issues.filter((x) => x.level === 'error').map((x) => x.field));
        issues.push(...validateValues(values).filter((x) => !(failed.has(x.field) && x.message.endsWith('is required.'))));
        rows.push({ rowNumber: i + 1, slNo: text(at('slNo')), name, employeeCode: text(at('employeeCode')), values, issues });
      }
      if (!rows.length) throw new XlsxError('No payroll rows were found under the header row.');
      return { sheet: sheet.name, headerRow: r + 1, mapped: Object.fromEntries(Object.entries(cols).map(([f, c]) => [f, text(row[c])])), fileIssues, rows };
    }
  }
  throw new XlsxError('No header row with NAME and NET SALARY was found. Use the payroll template.');
}

/**
 * Resolves each row to ONE employee: by EMPLOYEE CODE when given, else by the full name
 * (case, spaces and dots ignored). Several matches = AMBIGUOUS, none = UNMATCHED: never a
 * guess. Rows that resolve to the same employee are all marked DUPLICATE.
 */
export function matchEmployees(rows, employees) {
  const byCode = new Map();
  const byName = new Map();
  for (const e of employees) {
    if (e.employeeCode) byCode.set(norm(e.employeeCode), e);
    const key = normalizeName(`${e.firstName || ''} ${e.lastName || ''}`);
    byName.set(key, [...(byName.get(key) || []), e]);
  }
  for (const row of rows) {
    row.candidates = [];
    if (row.employeeCode) {
      const e = byCode.get(norm(row.employeeCode));
      if (!e) {
        row.matchStatus = 'UNMATCHED';
        row.issues.push(issue('error', 'employeeCode', `No employee has the code "${row.employeeCode}".`));
        continue;
      }
      row.employeeId = String(e._id);
      row.matchStatus = 'MATCHED';
      if (row.name && normalizeName(row.name) !== normalizeName(`${e.firstName} ${e.lastName || ''}`)) row.issues.push(issue('warning', 'name', `Code ${row.employeeCode} belongs to ${e.firstName} ${e.lastName || ''}, not "${row.name}".`));
      continue;
    }
    const found = byName.get(normalizeName(row.name)) || [];
    const active = found.filter((e) => e.status !== 'INACTIVE');
    const pool = active.length ? active : found;
    if (pool.length === 1) {
      row.employeeId = String(pool[0]._id);
      row.matchStatus = 'MATCHED';
      if (pool[0].status === 'INACTIVE') row.issues.push(issue('warning', 'name', 'Matched an inactive employee.'));
    } else if (pool.length > 1) {
      row.matchStatus = 'AMBIGUOUS';
      row.candidates = pool.map((e) => String(e._id));
      row.issues.push(issue('error', 'name', `${pool.length} employees are named "${row.name}". Choose the right one.`));
    } else {
      row.matchStatus = 'UNMATCHED';
      row.issues.push(issue('error', 'name', `No employee named "${row.name}". Choose the employee or fix the name.`));
    }
  }
  markDuplicates(rows);
  return rows;
}

export function markDuplicates(rows) {
  const count = new Map();
  for (const r of rows) if (r.employeeId) count.set(r.employeeId, (count.get(r.employeeId) || 0) + 1);
  for (const r of rows) {
    r.issues = r.issues.filter((i) => i.field !== 'duplicate');
    if (r.employeeId && count.get(r.employeeId) > 1) {
      r.matchStatus = 'DUPLICATE';
      r.issues.push(issue('error', 'duplicate', 'This employee appears in more than one row of the file.'));
    } else if (r.matchStatus === 'DUPLICATE') r.matchStatus = 'MATCHED';
  }
}

/** The downloadable template (exact column order HR already uses, plus the optional EMPLOYEE CODE). */
export function payrollTemplate() {
  return writeXlsx({
    sheetName: 'Payroll',
    rows: [TEMPLATE_HEADERS.map((h) => ({ text: h, bold: true }))],
    widths: [8, 26, 15, 14, 7, 8, 8, 14, 10, 14, 14, 12, 16, 14, 20, 20, 13, 18],
    textColumns: [2, 15],
  });
}
