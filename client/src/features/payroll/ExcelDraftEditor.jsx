import { useMemo, useState } from 'react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Input } from '../../components/Input.jsx';
import * as payrollService from '../../services/payrollService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { payslipPeriodLabel } from '../payslips/payslipFormat.js';
import { formatPaise } from './payrollFormat.js';
import { IssueList } from './IssueList.jsx';

const MONEY = [
  ['basic', 'BASIC SALARY (reference)'],
  ['gross', 'GROSS SALARY'],
  ['otAllowance', 'OT ALLOWANCE'],
  ['punchingFine', 'PUNCHING FINE'],
  ['otherFine', 'OTHER FINE'],
  ['totalDeduction', 'TOTAL DEDUCTION'],
  ['net', 'NET SALARY'],
];
const QTY = [
  ['workingDays', 'W.D'],
  ['leave', 'LEAVE'],
  ['otHours', 'OT (hour)'],
];
const rupees = (p) => (p === null || p === undefined ? '' : String(p / 100));
const paise = (s) => (s === '' ? null : Math.round(Number(s) * 100));

/** Review / correct one imported row. Values are saved as entered and revalidated on the server — never auto-corrected. */
export function ExcelDraftEditor({ row, onClose, onSaved }) {
  const toast = useToast();
  const e = row.entry;
  const x = e.excel || {};
  const [vals, setVals] = useState(() => ({
    ...Object.fromEntries(MONEY.map(([k]) => [k, rupees(x[`${k}Paise`])])),
    ...Object.fromEntries(QTY.map(([k]) => [k, x[k] ?? ''])),
    np: x.np ?? '',
  }));
  const [bank, setBank] = useState({ name: e.bank?.name || '', ifsc: e.bank?.ifsc || '', branch: e.bank?.branch || '', account: '' });
  const [issues, setIssues] = useState(e.issues || []);
  const [saving, setSaving] = useState(false);
  const set = (k) => (ev) => /^\d*(\.\d{0,2})?$/.test(ev.target.value) && setVals((v) => ({ ...v, [k]: ev.target.value }));

  // Shown for HR's information only; the saved values are exactly what HR enters.
  const check = useMemo(() => {
    const p = (k) => paise(vals[k]) ?? 0;
    return { fines: p('punchingFine') + p('otherFine'), net: p('gross') + p('otAllowance') - p('totalDeduction') };
  }, [vals]);

  const save = async () => {
    setSaving(true);
    try {
      const excel = { np: String(vals.np) };
      for (const [k] of MONEY) excel[k] = vals[k] === '' ? null : Number(vals[k]);
      for (const [k] of QTY) excel[k] = vals[k] === '' ? null : Number(vals[k]);
      const b = { name: bank.name, ifsc: bank.ifsc, branch: bank.branch, ...(bank.account ? { account: bank.account } : {}) };
      const saved = await payrollService.saveDraft(e._id, { excel, bank: b, notes: e.notes || '' });
      setIssues(saved.issues || []);
      const errors = (saved.issues || []).filter((i) => i.level === 'error').length;
      if (errors) toast.error(`Saved, but ${errors} error(s) still block publishing.`);
      else {
        toast.success('Draft saved.');
        onSaved();
      }
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`${row.employee.firstName} ${row.employee.lastName || ''} — ${payslipPeriodLabel(e.period)} (from Excel row ${x.rowNumber ?? '—'})`}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Close</Button>
          <Button loading={saving} onClick={save}>Save</Button>
        </>
      }
    >
      <IssueList issues={issues} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
        {MONEY.map(([k, l]) => (
          <Input key={k} label={l} inputMode="decimal" value={vals[k]} onChange={set(k)} />
        ))}
        {QTY.map(([k, l]) => (
          <Input key={k} label={l} inputMode="decimal" value={vals[k]} onChange={set(k)} />
        ))}
        <Input label="NP" value={vals.np} maxLength={20} onChange={(ev) => setVals((v) => ({ ...v, np: ev.target.value }))} />
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Check: PUNCHING + OTHER FINE = <b>{formatPaise(check.fines)}</b> · GROSS + OT ALLOWANCE − TOTAL DEDUCTION = <b>{formatPaise(check.net)}</b>
      </p>
      <h4 className="text-sm font-bold text-slate-800 mt-4 mb-2">Bank</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input label="BANK NAME" value={bank.name} maxLength={100} onChange={(ev) => setBank((b) => ({ ...b, name: ev.target.value }))} />
        <Input label="BANK ACC (enter to replace)" placeholder={e.bank?.accountMasked || 'Not provided'} value={bank.account} maxLength={24} hint="Only the masked number is stored" onChange={(ev) => /^[0-9A-Za-z ]*$/.test(ev.target.value) && setBank((b) => ({ ...b, account: ev.target.value }))} />
        <Input label="IFSC CODE" value={bank.ifsc} maxLength={20} onChange={(ev) => setBank((b) => ({ ...b, ifsc: ev.target.value.toUpperCase() }))} />
        <Input label="BRANCH" value={bank.branch} maxLength={100} onChange={(ev) => setBank((b) => ({ ...b, branch: ev.target.value }))} />
      </div>
    </Modal>
  );
}
