// Professional single-page A4 salary payslip, digitally generated (selectable text,
// ~10 KB logo, deflated content). Values come only from the published payroll entry.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PdfPage, textWidth } from './simplePdf.js';

const LOGO = fs.readFileSync(fileURLToPath(new URL('../../../assets/zorx-logo-payslip.jpg', import.meta.url)));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BRAND = '#0f172a';
const MUTED = '#64748b';
const RULE = '#e2e8f0';
const ACCENT = '#1e3a8a';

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
const date = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '-');
const days = (n) => (n === null || n === undefined ? '-' : Number.isInteger(n) ? String(n) : n.toFixed(1));
const hours = (min) => {
  const m = Math.max(0, Math.round(min || 0));
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

/** Fits `text` into `maxWidth` by trimming with "..." (never overflows the page). */
function fit(text, maxWidth, size, bold) {
  let t = String(text ?? '');
  if (textWidth(t, size, bold) <= maxWidth) return t;
  while (t.length > 1 && textWidth(`${t}...`, size, bold) > maxWidth) t = t.slice(0, -1);
  return `${t}...`;
}

/**
 * @param entry   published payroll entry (plain object)
 * @param opts    { companyName, companyAddress, publisherName }
 * @returns Buffer (application/pdf)
 */
export function renderPayslipPdf(entry, { companyName = 'ZORX INDIA', companyAddress = '', publisherName = '' } = {}) {
  const pg = new PdfPage();
  const L = 42;
  const R = pg.width - 42;
  const W = R - L;
  let top = 36;

  // Header: logo, company, title, month and reference.
  const logoH = pg.jpeg(LOGO, L, top, 118);
  pg.text('SALARY PAYSLIP', R, top + 2, { size: 17, bold: true, color: BRAND, align: 'right' });
  pg.text(periodLabel(entry.period), R, top + 24, { size: 11, bold: true, color: ACCENT, align: 'right' });
  pg.text(`Ref: ${entry.reference}`, R, top + 40, { size: 8.5, color: MUTED, align: 'right' });
  top += Math.max(logoH, 52) + 6;
  pg.text(companyName, L, top, { size: 10, bold: true, color: BRAND });
  if (companyAddress) pg.text(fit(companyAddress, W, 8.5, false), L, top + 13, { size: 8.5, color: MUTED });
  top += companyAddress ? 30 : 18;
  pg.rect(L, top, W, 2.2, { fill: ACCENT });
  top += 14;

  // Employee details (two columns).
  const e = entry.employeeSnapshot || {};
  const pairs = [
    ['Employee name', e.name || '-'],
    ['Employee code', e.code || '-'],
    ['Department', e.department || '-'],
    ['Designation', e.designation || '-'],
    ['Date of joining', date(e.joiningDate)],
    ['Pay period', periodLabel(entry.period)],
  ];
  const colW = W / 2;
  pairs.forEach(([k, v], i) => {
    const x = L + (i % 2) * colW;
    const y = top + Math.floor(i / 2) * 17;
    pg.text(k, x, y, { size: 8.5, color: MUTED });
    pg.text(fit(v, colW - 110, 9.5, true), x + 100, y, { size: 9.5, bold: true, color: BRAND });
  });
  top += Math.ceil(pairs.length / 2) * 17 + 8;

  // Attendance summary strip.
  const a = entry.attendance || {};
  const stats = [
    ['Working days', days(a.workingDays)],
    ['Payable days', days(entry.payableDays)],
    ['Present', days(a.presentDays)],
    ['Approved leave', days(a.leaveDays)],
    ['Absent', days(a.absentDays)],
    ['Half days', days(a.halfDays)],
    ['LOP days', days(a.lopDays)],
    ['Overtime', hours(a.overtimeMinutes)],
  ];
  const cellW = W / 4;
  const stripH = 2 * 30 + 6;
  pg.rect(L, top, W, stripH, { fill: '#f8fafc', stroke: RULE });
  stats.forEach(([k, v], i) => {
    const x = L + (i % 4) * cellW + 10;
    const y = top + 7 + Math.floor(i / 4) * 30;
    pg.text(k.toUpperCase(), x, y, { size: 6.8, bold: true, color: MUTED });
    pg.text(v, x, y + 11, { size: 10.5, bold: true, color: BRAND });
  });
  top += stripH + 16;

  // Earnings | Deductions tables side by side.
  const tableW = (W - 16) / 2;
  const rowH = 17;
  const earnings = entry.earnings || [];
  const deductions = entry.deductions || [];
  const rows = Math.max(earnings.length, deductions.length, 1);
  const drawTable = (x, title, lines, totalLabel, totalPaise) => {
    pg.rect(x, top, tableW, 20, { fill: '#eef2ff' });
    pg.text(title, x + 8, top + 6, { size: 9, bold: true, color: ACCENT });
    pg.text('AMOUNT', x + tableW - 8, top + 6.5, { size: 7.5, bold: true, color: ACCENT, align: 'right' });
    let y = top + 20;
    for (let i = 0; i < rows; i += 1) {
      const l = lines[i];
      if (l) {
        pg.text(fit(l.label, tableW - 110, 9, false), x + 8, y + 5, { size: 9, color: BRAND });
        pg.text(rupees(l.amountPaise), x + tableW - 8, y + 5, { size: 9, color: BRAND, align: 'right' });
      } else if (i === 0) {
        pg.text('None', x + 8, y + 5, { size: 9, color: MUTED });
      }
      y += rowH;
      pg.line(x, y, x + tableW, y, { color: RULE, width: 0.5 });
    }
    pg.rect(x, y, tableW, 20, { fill: '#f1f5f9' });
    pg.text(totalLabel, x + 8, y + 6, { size: 9, bold: true, color: BRAND });
    pg.text(rupees(totalPaise), x + tableW - 8, y + 6, { size: 9, bold: true, color: BRAND, align: 'right' });
    pg.rect(x, top, tableW, 20 + rows * rowH + 20, { stroke: RULE });
  };
  drawTable(L, 'EARNINGS', earnings, 'Gross earnings', entry.grossPaise);
  drawTable(L + tableW + 16, 'DEDUCTIONS', deductions, 'Total deductions', entry.deductionsPaise);
  top += 20 + rows * rowH + 20 + 18;

  // Net salary, prominent.
  pg.rect(L, top, W, 44, { fill: ACCENT });
  pg.text('NET SALARY', L + 14, top + 10, { size: 9, bold: true, color: '#c7d2fe' });
  pg.text('Gross earnings - Total deductions', L + 14, top + 25, { size: 8, color: '#c7d2fe' });
  pg.text(rupees(entry.netPaise), R - 14, top + 13, { size: 18, bold: true, color: '#ffffff', align: 'right' });
  top += 44 + 16;

  // Payment and publication.
  const info = [
    ['Payment status', entry.paymentStatus === 'PAID' ? 'Paid' : 'Pending'],
    ['Payment date', date(entry.paymentDate)],
    ['Issued on', date(entry.publishedAt)],
    ['Authorized by', publisherName || '-'],
  ];
  info.forEach(([k, v], i) => {
    const x = L + (i % 2) * colW;
    const y = top + Math.floor(i / 2) * 16;
    pg.text(k, x, y, { size: 8.5, color: MUTED });
    pg.text(fit(v, colW - 110, 9, true), x + 100, y, { size: 9, bold: true, color: BRAND });
  });
  top += 2 * 16 + 4;
  if (entry.revision > 1) {
    pg.text(`Revision ${entry.revision}: this payslip replaces the one issued earlier for ${periodLabel(entry.period)}.`, L, top, { size: 8, color: MUTED });
    top += 14;
  }
  if (entry.notes) {
    pg.text(fit(`Note: ${entry.notes}`, W, 8.5, false), L, top, { size: 8.5, color: MUTED });
    top += 14;
  }

  // Footer pinned to the bottom of the page.
  const footTop = pg.height - 58;
  if (top > footTop - 6) throw new Error('Payslip content does not fit on one page');
  pg.line(L, footTop, R, footTop, { color: RULE });
  pg.text('PRIVATE AND CONFIDENTIAL', L, footTop + 9, { size: 8, bold: true, color: BRAND });
  pg.text('This is a system-generated payslip and does not require a signature.', L, footTop + 21, { size: 7.5, color: MUTED });
  pg.text(`${companyName} | ${entry.reference}`, R, footTop + 9, { size: 7.5, color: MUTED, align: 'right' });

  return pg.toBuffer({ title: `Payslip ${periodLabel(entry.period)} - ${e.name || ''}`, author: companyName });
}

/** Largest row count that still fits (used to cap earnings/deductions lines). */
export const MAX_PAYSLIP_LINES = 12;
