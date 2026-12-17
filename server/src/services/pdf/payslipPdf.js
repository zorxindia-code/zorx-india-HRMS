// Professional single-page A4 salary payslip, digitally generated: selectable text,
// ZORX logo (~10 KB JPEG), brand colours, deflated content (~15 KB). Drawn from a
// "view" built from the APPROVED payroll entry only (payslipView) — never recalculated.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PdfPage, textWidth } from './simplePdf.js';
import { NP_LABEL } from '../payrollImportService.js';

const LOGO = fs.readFileSync(fileURLToPath(new URL('../../../assets/zorx-logo-payslip.jpg', import.meta.url)));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// ZORX brand (client/tailwind.config.js): black, sea white, blueberry and its dark shades.
const INK = '#0b0f19';
const MUTED = '#5b6475';
const RULE = '#d5dde8';
const SEA = '#e9eef4';
const BLUEBERRY = '#4881ff';
const DEEP = '#1b3b8a';
const LIGHT_ON_DEEP = '#c3d5ff';

/** 2500000 paise → "Rs. 25,000.00" (Indian digit grouping). */
export function rupees(paise) {
  const neg = paise < 0;
  const p = Math.abs(Math.round(paise || 0));
  const whole = String(Math.floor(p / 100));
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}Rs. ${rest ? `${rest},` : ''}${last3}.${String(p % 100).padStart(2, '0')}`;
}

export const periodLabel = (period) => {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};
const dateTimeIST = (d) =>
  d ? `${new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}, ${new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' })} IST` : '-';
const dateIST = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '-');
const num = (n) => (n === null || n === undefined || n === '' ? '-' : Number.isInteger(Number(n)) ? String(Number(n)) : String(Math.round(Number(n) * 100) / 100));
const hours = (min) => {
  const m = Math.max(0, Math.round(min || 0));
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

/** Draws `text` at `size`, shrinking it (down to 7 pt) before trimming with "..." — never overflows. */
function fitted(pg, text, x, y, maxWidth, size, opts) {
  let s = size;
  while (s > 7 && textWidth(String(text ?? ''), s, opts.bold) > maxWidth) s -= 0.25;
  pg.text(fit(text, maxWidth, s, opts.bold), x, y + (size - s) * 0.6, { ...opts, size: s });
}

/** Trims `text` with "..." to fit `maxWidth` (never overflows a box). */
function fit(text, maxWidth, size, bold) {
  let t = String(text ?? '');
  if (textWidth(t, size, bold) <= maxWidth) return t;
  while (t.length > 1 && textWidth(`${t}...`, size, bold) > maxWidth) t = t.slice(0, -1);
  return `${t}...`;
}

/**
 * The payslip content from an approved entry (plain object with employeeSnapshot,
 * reference, publishedAt, publishedByName, preparedByName). EXCEL entries print the
 * sheet's own figures; MANUAL entries print their earnings/deduction lines.
 */
export function payslipView(entry, { companyName = 'ZORX INDIA', npLabel = NP_LABEL, draft = false } = {}) {
  const e = entry.employeeSnapshot || {};
  const base = {
    companyName,
    reference: entry.reference,
    period: periodLabel(entry.period),
    revisionNote: entry.revision > 1 ? `Revision ${entry.revision}: replaces the payslip issued earlier for ${periodLabel(entry.period)}.` : '',
    employee: [
      ['Employee name', e.name || '-'],
      ['Employee code', e.code || '-'],
      ['Department', e.department || '-'],
      ['Designation', e.designation || '-'],
    ],
    draft,
    approval: {
      preparedBy: entry.preparedByName || entry.publishedByName || '-',
      reviewedBy: entry.reviewedByName || entry.review?.reviewedByName || '-',
      publishedBy: entry.publishedByName || '-',
      approvedAt: entry.publishedAt,
    },
    // Only when the reviewer signed this exact version (see signatureService.signatureForPdf).
    signature: entry.signature?.image
      ? { image: entry.signature.image, name: entry.signature.name, title: entry.signature.title, approvedAt: entry.signature.approvedAt }
      : null,
    notes: entry.notes || '',
  };
  if (entry.source === 'EXCEL' && entry.excel) {
    const x = entry.excel;
    const b = entry.bank || {};
    return {
      ...base,
      attendance: [
        ['Working days', num(x.workingDays)],
        ['Leave', num(x.leave)],
        [npLabel, x.np === '' || x.np === undefined || x.np === null ? '-' : String(x.np)],
        ['Overtime hours', num(x.otHours)],
      ],
      reference_rows: [['Basic salary (reference)', x.basicPaise]],
      earnings: [
        ['Gross salary', x.grossPaise],
        ['Overtime allowance', x.otAllowancePaise || 0],
      ],
      earningsTotal: ['Total earnings', (x.grossPaise || 0) + (x.otAllowancePaise || 0)],
      deductions: [
        ['Punching fine', x.punchingFinePaise || 0],
        ['Other fine', x.otherFinePaise || 0],
      ],
      deductionsTotal: ['Total deductions', x.totalDeductionPaise],
      net: x.netPaise,
      netCaption: 'Total earnings - Total deductions',
      bank: [
        ['Bank name', b.name || '-'],
        ['Account no.', b.accountMasked || '-'],
        ['IFSC', b.ifsc || '-'],
        ['Branch', b.branch || '-'],
      ],
    };
  }
  const a = entry.attendance || {};
  return {
    ...base,
    attendance: [
      ['Working days', num(a.workingDays)],
      ['Payable days', num(entry.payableDays)],
      ['Leave', num(a.leaveDays)],
      ['Overtime', hours(a.overtimeMinutes)],
    ],
    reference_rows: [],
    earnings: (entry.earnings || []).map((l) => [l.label, l.amountPaise]),
    earningsTotal: ['Total earnings', entry.grossPaise],
    deductions: (entry.deductions || []).map((l) => [l.label, l.amountPaise]),
    deductionsTotal: ['Total deductions', entry.deductionsPaise],
    net: entry.netPaise,
    netCaption: 'Total earnings - Total deductions',
    bank: null,
    paymentLine: entry.paymentStatus === 'PAID' ? `Paid${entry.paymentDate ? ` on ${dateIST(entry.paymentDate)}` : ''}` : '',
  };
}

/** Renders a view to a PDF Buffer. Throws if anything would not fit on one A4 page. */
export function renderPayslipView(v) {
  const pg = new PdfPage();
  const L = 40;
  const R = pg.width - 40;
  const W = R - L;
  let top = 34;

  // DRAFT watermark first, so all content sits on top of it.
  if (v.draft) pg.rotatedText('DRAFT', 120, 600, 35, { size: 150, bold: true, color: '#eef1f6' });

  // HEADER
  const logoH = pg.jpeg(LOGO, L, top, 112);
  if (v.draft) pg.text('DRAFT - NOT ISSUED', R, top + 54, { size: 8.5, bold: true, color: '#c62828', align: 'right' });
  pg.text('SALARY PAYSLIP', R, top + 1, { size: 18, bold: true, color: INK, align: 'right' });
  pg.text(v.period, R, top + 24, { size: 11.5, bold: true, color: BLUEBERRY, align: 'right' });
  pg.text(`Ref. ${v.reference}`, R, top + 41, { size: 8.5, color: MUTED, align: 'right' });
  top += Math.max(logoH, 52) + 4;
  pg.text(v.companyName, L, top, { size: 10, bold: true, color: INK });
  top += 16;
  pg.rect(L, top, W, 2.4, { fill: BLUEBERRY });
  top += 12;

  // EMPLOYEE INFORMATION
  const section = (title) => {
    pg.text(title, L, top, { size: 7.6, bold: true, color: DEEP });
    top += 12;
  };
  section('EMPLOYEE INFORMATION');
  const colW = W / 2;
  // Name on its own full-width line; then code | department; designation full width.
  const [name, code, dept, desig] = v.employee;
  const cells = [
    [name, L + 10, top + 7, W - 112],
    [code, L + 10, top + 23, colW - 112],
    [dept, L + 10 + colW, top + 23, colW - 112],
    [desig, L + 10, top + 39, W - 112],
  ];
  pg.rect(L, top, W, 56, { stroke: RULE });
  for (const [[k, val], x, y, w] of cells) {
    pg.text(k, x, y, { size: 8.3, color: MUTED });
    fitted(pg, val, x + 92, y, w, 9.5, { bold: true, color: INK });
  }
  top += 56 + 12;

  // ATTENDANCE SUMMARY
  section('ATTENDANCE SUMMARY');
  const cellW = W / v.attendance.length;
  pg.rect(L, top, W, 36, { fill: SEA });
  v.attendance.forEach(([k, val], i) => {
    const x = L + i * cellW + 10;
    pg.text(fit(k.toUpperCase(), cellW - 14, 6.9, true), x, top + 7, { size: 6.9, bold: true, color: MUTED });
    pg.text(fit(val, cellW - 14, 11, true), x, top + 18, { size: 11, bold: true, color: INK });
    if (i) pg.line(L + i * cellW, top + 6, L + i * cellW, top + 30, { color: '#cfd8e6', width: 0.6 });
  });
  top += 36 + 14;

  // SALARY BREAKDOWN
  section('SALARY BREAKDOWN');
  const gap = 14;
  const tableW = (W - gap) / 2;
  const rowH = 17;
  const earnRows = [...v.earnings];
  const rows = Math.max(earnRows.length + v.reference_rows.length, v.deductions.length, 1);
  const table = (x, title, lines, refs, total) => {
    pg.rect(x, top, tableW, 19, { fill: DEEP });
    pg.text(title, x + 9, top + 5.5, { size: 8.6, bold: true, color: '#ffffff' });
    pg.text('AMOUNT', x + tableW - 9, top + 6, { size: 7.2, bold: true, color: LIGHT_ON_DEEP, align: 'right' });
    let y = top + 19;
    const all = [...refs.map((r) => ({ r, ref: true })), ...lines.map((r) => ({ r, ref: false }))];
    for (let i = 0; i < rows; i += 1) {
      const item = all[i];
      if (item) {
        const [label, paise] = item.r;
        pg.text(fit(label, tableW - 118, 9, false), x + 9, y + 4.5, { size: 9, color: item.ref ? MUTED : INK });
        pg.text(rupees(paise), x + tableW - 9, y + 4.5, { size: 9, color: item.ref ? MUTED : INK, align: 'right' });
      } else if (i === 0) {
        pg.text('None', x + 9, y + 4.5, { size: 9, color: MUTED });
      }
      y += rowH;
      pg.line(x, y, x + tableW, y, { color: RULE, width: 0.5 });
    }
    pg.rect(x, y, tableW, 20, { fill: SEA });
    pg.text(total[0], x + 9, y + 6, { size: 9, bold: true, color: INK });
    pg.text(rupees(total[1]), x + tableW - 9, y + 6, { size: 9, bold: true, color: INK, align: 'right' });
    pg.rect(x, top, tableW, 19 + rows * rowH + 20, { stroke: RULE });
  };
  table(L, 'EARNINGS', earnRows, v.reference_rows, v.earningsTotal);
  table(L + tableW + gap, 'DEDUCTIONS', v.deductions, [], v.deductionsTotal);
  top += 19 + rows * rowH + 20 + 12;
  if (v.reference_rows.length) {
    pg.text('Basic salary is a reference figure and is not added to the totals.', L, top, { size: 7.6, color: MUTED });
    top += 12;
  }

  // NET SALARY
  pg.rect(L, top, W, 46, { fill: DEEP });
  pg.rect(L, top, 5, 46, { fill: BLUEBERRY });
  pg.text('NET SALARY', L + 16, top + 10, { size: 9.5, bold: true, color: LIGHT_ON_DEEP });
  pg.text(v.netCaption, L + 16, top + 26, { size: 8, color: LIGHT_ON_DEEP });
  pg.text(rupees(v.net), R - 14, top + 13, { size: 19, bold: true, color: '#ffffff', align: 'right' });
  top += 46 + 14;

  // BANK INFORMATION + APPROVAL (side by side)
  const boxH = 92;
  const leftW = v.bank ? tableW : 0;
  if (v.bank) {
    pg.text('BANK INFORMATION', L, top, { size: 7.6, bold: true, color: DEEP });
    pg.rect(L, top + 12, leftW, boxH - 12, { stroke: RULE });
    v.bank.forEach(([k, val], i) => {
      const y = top + 19 + i * 14;
      pg.text(k, L + 9, y, { size: 8.2, color: MUTED });
      fitted(pg, val, L + 80, y, leftW - 88, 8.8, { bold: true, color: INK });
    });
  }
  const ax = v.bank ? L + tableW + gap : L;
  const aw = v.bank ? tableW : W;
  pg.text('APPROVAL', ax, top, { size: 7.6, bold: true, color: DEEP });
  pg.rect(ax, top + 12, aw, boxH - 12, { fill: '#f6f9ff', stroke: RULE });
  const ap = [
    ['Prepared by (HR)', v.approval.preparedBy],
    ['Reviewed by', v.approval.reviewedBy],
    ['Published by', v.approval.publishedBy],
    ['Approved on', v.draft ? 'Not approved (draft)' : dateTimeIST(v.approval.approvedAt)],
  ];
  ap.forEach(([k, val], i) => {
    const y = top + 19 + i * 14;
    pg.text(k, ax + 9, y, { size: 8.2, color: MUTED });
    fitted(pg, val, ax + 96, y, aw - 104, 8.8, { bold: true, color: INK });
  });
  pg.text(fit(v.draft ? 'Draft for review only - not a payslip.' : 'Approved electronically in ZORX HRMS (not a digital signature).', aw - 18, 6.8, false), ax + 9, top + 19 + 4 * 14, { size: 6.8, color: MUTED });
  top += boxH + 10;

  // Notes on the left; the reviewer's signature (if they signed) bottom-right.
  const sig = v.signature;
  const sigW = 200;
  const lineW = sig ? W - sigW - 14 : W;
  let notesTop = top;
  for (const line of [v.paymentLine, v.revisionNote, v.notes && `Note: ${v.notes}`].filter(Boolean)) {
    pg.text(fit(line, lineW, 8.2, false), L, notesTop, { size: 8.2, color: MUTED });
    notesTop += 12;
  }
  if (sig) {
    const sx = R - sigW;
    const maxH = 62;
    const imgW = Math.min(140, (maxH * sig.image.width) / sig.image.height);
    const imgH = pg.rgbaImage(sig.image, R - 20 - imgW, top, imgW);
    let y = top + imgH + 2;
    pg.line(sx + 30, y, R, y, { color: '#94a3b8', width: 0.6 });
    y += 5;
    pg.text(fit(sig.name, sigW - 30, 9.5, true), R, y, { size: 9.5, bold: true, color: INK, align: 'right' });
    y += 12;
    pg.text(fit(`${sig.title}  |  Authorized Signatory`, sigW, 7.8, false), R, y, { size: 7.8, color: MUTED, align: 'right' });
    y += 11;
    pg.text(fit(`Verified & Approved  ${dateTimeIST(sig.approvedAt)}`, sigW, 7.6, true), R, y, { size: 7.6, bold: true, color: '#1b7f3b', align: 'right' });
    top = Math.max(notesTop, y + 12);
  } else {
    top = notesTop;
  }

  // FOOTER (pinned)
  const footTop = pg.height - 54;
  if (top > footTop - 4) throw new Error('Payslip content does not fit on one page');
  pg.line(L, footTop, R, footTop, { color: RULE });
  pg.text('PRIVATE & CONFIDENTIAL', L, footTop + 9, { size: 8, bold: true, color: INK });
  pg.text('This is a computer-generated payslip.', L, footTop + 21, { size: 7.5, color: MUTED });
  pg.text(`${v.companyName}  |  ${v.reference}`, R, footTop + 9, { size: 7.5, color: MUTED, align: 'right' });
  pg.text(v.draft ? 'DRAFT - not issued' : `Issued ${dateTimeIST(v.approval.approvedAt)}`, R, footTop + 21, { size: 7.5, color: v.draft ? '#c62828' : MUTED, align: 'right' });

  return pg.toBuffer({ title: `Payslip ${v.period} - ${v.employee[0][1]}`, author: v.companyName });
}

/** Backwards-compatible entry point: entry → PDF. */
export function renderPayslipPdf(entry, { companyName = 'ZORX INDIA', publisherName = '', npLabel = NP_LABEL, draft = false } = {}) {
  const view = payslipView({ ...entry, publishedByName: entry.publishedByName || publisherName }, { companyName, npLabel, draft });
  return renderPayslipView(view);
}

export const MAX_PAYSLIP_LINES = 10;
