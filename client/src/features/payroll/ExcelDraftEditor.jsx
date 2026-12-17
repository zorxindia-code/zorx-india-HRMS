import { useMemo, useState } from 'react';
import { Eye, Save, CheckCircle2 } from 'lucide-react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Input } from '../../components/Input.jsx';
import * as payrollService from '../../services/payrollService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { payslipPeriodLabel } from '../payslips/payslipFormat.js';
import { useEmployeeOptions } from '../reports/useEmployeeOptions.js';
import { formatPaise, NP_LABEL, REVIEW } from './payrollFormat.js';
import { IssueList } from './IssueList.jsx';
import { SignatureConsent, useMySignature } from './MySignature.jsx';

const MONEY = [
  ['basic', 'Basic salary (reference)'],
  ['gross', 'Gross salary'],
  ['otAllowance', 'Overtime allowance'],
  ['punchingFine', 'Punching fine'],
  ['otherFine', 'Other fine'],
  ['totalDeduction', 'Total deductions'],
  ['net', 'Net salary'],
];
const QTY = [
  ['workingDays', 'Working days'],
  ['leave', 'Leave'],
  ['otHours', 'Overtime hours'],
];
const rupees = (p) => (p === null || p === undefined ? '' : String(p / 100));
const paise = (s) => (s === '' || s === null || s === undefined ? null : Math.round(Number(s) * 100));
const fromEntry = (x = {}) => ({
  ...Object.fromEntries(MONEY.map(([k]) => [k, rupees(x[`${k}Paise`])])),
  ...Object.fromEntries(QTY.map(([k]) => [k, x[k] ?? ''])),
  np: x.np ?? '',
});

/**
 * Review / correct one payroll record imported from Excel. The server revalidates every
 * save (never auto-corrects), keeps the imported values separately, and only the exact
 * version marked as reviewed can be published.
 */
export function ExcelDraftEditor({ row, onClose, onSaved }) {
  const toast = useToast();
  const [entry, setEntry] = useState(row.entry);
  const orig = entry.excelOriginal || {};
  const [vals, setVals] = useState(() => fromEntry(row.entry.excel));
  const [saved, setSaved] = useState(() => fromEntry(row.entry.excel));
  const [bank, setBank] = useState({ name: row.entry.bank?.name || '', ifsc: row.entry.bank?.ifsc || '', branch: row.entry.bank?.branch || '', account: '' });
  const [savedBank, setSavedBank] = useState(bank);
  const consistent = (v) => paise(v.punchingFine) + paise(v.otherFine) === paise(v.totalDeduction) && paise(v.gross) + paise(v.otAllowance) - paise(v.totalDeduction) === paise(v.net);
  const [auto, setAuto] = useState(() => consistent(fromEntry(row.entry.excel)));
  const [confirmed, setConfirmed] = useState(false);
  const [sign, setSign] = useState(false);
  const { signature } = useMySignature();
  const [adjustment, setAdjustment] = useState('');
  const [busy, setBusy] = useState('');
  const [employeeId, setEmployeeId] = useState(String(row.entry.employeeId));
  const { options } = useEmployeeOptions({ search: '', selectedId: employeeId, toast });

  const dirty = JSON.stringify(vals) !== JSON.stringify(saved) || JSON.stringify(bank) !== JSON.stringify(savedBank);
  const p = (k) => paise(vals[k]) ?? 0;
  const expected = { totalDeduction: p('punchingFine') + p('otherFine'), net: p('gross') + p('otAllowance') - p('totalDeduction') };
  const mismatch = paise(vals.totalDeduction) !== expected.totalDeduction || paise(vals.net) !== expected.net;
  const fieldIssue = (k) => (entry.issues || []).find((i) => i.level === 'error' && i.field === k)?.message;

  // Typing a value; with automatic totals on, the totals follow the amounts.
  const set = (k) => (ev) => {
    if (!/^\d*(\.\d{0,2})?$/.test(ev.target.value)) return;
    setVals((v) => {
      const n = { ...v, [k]: ev.target.value };
      if (auto) {
        const q = (f) => paise(n[f]) ?? 0;
        n.totalDeduction = rupees(q('punchingFine') + q('otherFine'));
        n.net = rupees(q('gross') + q('otAllowance') - (paise(n.totalDeduction) ?? 0));
      }
      return n;
    });
  };

  const persist = async () => {
    if (!dirty) return entry;
    const excel = { np: String(vals.np) };
    for (const [k] of MONEY) excel[k] = vals[k] === '' ? null : Number(vals[k]);
    for (const [k] of QTY) excel[k] = vals[k] === '' ? null : Number(vals[k]);
    const b = { name: bank.name, ifsc: bank.ifsc, branch: bank.branch, ...(bank.account ? { account: bank.account } : {}) };
    const s = await payrollService.saveDraft(entry._id, { version: entry.version, excel, bank: b });
    setEntry(s);
    setSaved(vals);
    setSavedBank(bank);
    return s;
  };
  const run = async (key, fn) => {
    setBusy(key);
    try {
      return await fn();
    } catch (err) {
      toast.error(getErrorMessage(err));
      return null;
    } finally {
      setBusy('');
    }
  };

  const saveDraft = () => run('save', async () => {
    await persist();
    toast.success('Draft saved. It needs review before publishing.');
  });
  const saveAndReview = () => run('review', async () => {
    const s = await persist();
    await payrollService.reviewEntry(s._id, { version: s.version, adjustmentReason: mismatch ? adjustment.trim() : undefined, applySignature: Boolean(signature) && confirmed && sign });
    toast.success('Saved and marked as reviewed.');
    onSaved();
  });
  const preview = () => run('preview', async () => {
    await persist();
    await payrollService.previewDraft(entry._id);
  });
  const remap = (id) => run('remap', async () => {
    const s = await payrollService.remapEntry(entry._id, id);
    setEntry(s);
    setEmployeeId(id);
    toast.success('Employee mapping changed. Review the record again.');
  });

  const [stateLabel, stateCls] = REVIEW[entry.reviewState] || REVIEW.PENDING_REVIEW;
  const canReview = confirmed && (!mismatch || adjustment.trim().length >= 10);

  return (
    <Modal
      open
      onClose={onClose}
      title={`Review payroll — ${payslipPeriodLabel(entry.period)}`}
      size="lg"
      footer={
        <div className="flex flex-wrap gap-2 justify-end w-full">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="outline" icon={Eye} loading={busy === 'preview'} onClick={preview}>Preview Payslip</Button>
          <Button variant="outline" icon={Save} loading={busy === 'save'} disabled={!dirty} onClick={saveDraft}>Save Draft</Button>
          <Button icon={CheckCircle2} loading={busy === 'review'} disabled={!canReview} onClick={saveAndReview}>Save &amp; Mark as Reviewed</Button>
        </div>
      }
    >
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div className="text-sm">
          <p className="text-slate-500">Name in Excel (row {orig.rowNumber ?? entry.excel?.rowNumber ?? '—'})</p>
          <p className="font-bold text-slate-900">{orig.sheetName || entry.excel?.sheetName || '—'}</p>
        </div>
        <span className={`rounded border px-2 py-1 text-xs font-bold ${stateCls}`}>{dirty ? 'Unsaved changes' : stateLabel}</span>
      </div>
      <label className="block text-sm font-semibold text-slate-800 mb-1" htmlFor="payroll-mapping">Employee mapping</label>
      <select id="payroll-mapping" className="w-full border border-slate-200 rounded-lg px-2.5 py-2 text-sm mb-1" value={employeeId} disabled={busy === 'remap' || entry.revision > 1} onChange={(e) => remap(e.target.value)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>{o.label}</option>
        ))}
      </select>
      <p className="text-xs text-slate-500 mb-3">Code: {row.employee.employeeCode || '—'} · Salary month: {payslipPeriodLabel(entry.period)}</p>

      <IssueList issues={entry.issues} />

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
        {QTY.map(([k, l]) => (
          <Field key={k} label={l} value={vals[k]} onChange={set(k)} original={orig[k] ?? ''} error={fieldIssue(k)} />
        ))}
        <Field label={NP_LABEL} value={vals.np} onChange={(ev) => setVals((v) => ({ ...v, np: ev.target.value.slice(0, 20) }))} original={orig.np ?? ''} />
      </div>
      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 mt-4">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Calculate total deductions and net salary automatically
      </label>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-2">
        {MONEY.map(([k, l]) => (
          <Field key={k} label={l} value={vals[k]} onChange={set(k)} original={rupees(orig[`${k}Paise`])} error={fieldIssue(k) || (['totalDeduction', 'net'].includes(k) && paise(vals[k]) !== expected[k] ? `Expected ${formatPaise(expected[k])}` : '')} readOnly={auto && ['totalDeduction', 'net'].includes(k)} money />
        ))}
      </div>
      {mismatch && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
          <p className="text-xs font-semibold text-red-800">The totals do not add up. Correct the amounts, or approve this as an adjustment (recorded in the audit log).</p>
          <Input className="mt-2" label="Reason for the approved adjustment" value={adjustment} maxLength={300} onChange={(e) => setAdjustment(e.target.value)} hint="At least 10 characters" />
        </div>
      )}

      <h4 className="text-sm font-bold text-slate-800 mt-5 mb-2">Bank</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input label="Bank name" value={bank.name} maxLength={100} onChange={(ev) => setBank((b) => ({ ...b, name: ev.target.value }))} />
        <Input label="Bank account number (enter to replace)" placeholder={entry.bank?.accountMasked || 'Not provided'} value={bank.account} maxLength={24} hint={`Stored masked only${entry.bankOriginal?.accountMasked && entry.bankOriginal.accountMasked !== entry.bank?.accountMasked ? ` · imported ${entry.bankOriginal.accountMasked}` : ''}`} error={fieldIssue('bankAccount')} onChange={(ev) => /^[0-9A-Za-z ]*$/.test(ev.target.value) && setBank((b) => ({ ...b, account: ev.target.value }))} />
        <Input label="IFSC code" value={bank.ifsc} maxLength={20} onChange={(ev) => setBank((b) => ({ ...b, ifsc: ev.target.value.toUpperCase() }))} />
        <Input label="Branch" value={bank.branch} maxLength={100} onChange={(ev) => setBank((b) => ({ ...b, branch: ev.target.value }))} />
      </div>

      <label className="mt-5 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
        <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        <span>I have verified the employee mapping, attendance details and salary information.</span>
      </label>
      <SignatureConsent signature={signature} verified={confirmed} checked={sign} onChange={setSign} />
    </Modal>
  );
}

/** One value, with the imported value shown when it has been corrected. */
function Field({ label, value, onChange, original, error, readOnly, money }) {
  const changed = String(original ?? '') !== String(value ?? '');
  return (
    <div>
      <Input label={label} inputMode="decimal" value={value} onChange={onChange} readOnly={readOnly} error={error || undefined} className={readOnly ? 'bg-slate-50' : ''} />
      {changed && <p className="text-[11px] text-amber-800 mt-0.5">Imported: {original === '' ? 'blank' : money ? formatPaise(paise(original)) : original}</p>}
    </div>
  );
}
