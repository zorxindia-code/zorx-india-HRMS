import { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, FilePlus2, Pencil, RefreshCw, Send, History, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { Table } from '../../components/Table.jsx';
import { EmptyState } from '../../components/EmptyState.jsx';
import { Input, Select } from '../../components/Input.jsx';
import { Button } from '../../components/Button.jsx';
import { Modal } from '../../components/Modal.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import * as payrollService from '../../services/payrollService.js';
import * as documentService from '../../services/documentService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { currentPayslipPeriod, payslipPeriodLabel } from '../payslips/payslipFormat.js';
import { formatPaise, errorsOf } from './payrollFormat.js';
import { PayrollImportCard } from './PayrollImportCard.jsx';
import { ExcelDraftEditor } from './ExcelDraftEditor.jsx';

const name = (e) => `${e?.firstName || ''} ${e?.lastName || ''}`.trim() || '—';
const toLines = (lines = []) => lines.map((l) => ({ label: l.label, amount: String((l.amountPaise || 0) / 100) }));
const sumLines = (lines) => lines.reduce((s, l) => s + Math.round((Number(l.amount) || 0) * 100), 0);

/** Monthly payroll: prepare drafts, enter amounts, preview, publish (confirmed), revise. Super Admin / HR only. */
export function PayrollPanel() {
  const toast = useToast();
  const [period, setPeriod] = useState(currentPayslipPeriod());
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [editing, setEditing] = useState(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [revising, setRevising] = useState(null);
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    setLoading(true);
    setError('');
    payrollService
      .listPayroll(period)
      .then((r) => {
        setRows(r.map((x) => ({ ...x, _id: x.employee._id })));
        setSelected(new Set());
      })
      .catch((err) => setError(getErrorMessage(err, 'Unable to load payroll.')))
      .finally(() => setLoading(false));
  }, [period]);
  useEffect(load, [load]);

  const act = async (key, fn, success) => {
    setBusy(key);
    try {
      const res = await fn();
      if (success) toast.success(typeof success === 'function' ? success(res) : success);
      return res;
    } catch (err) {
      toast.error(getErrorMessage(err));
      return null;
    } finally {
      setBusy('');
    }
  };

  // Only drafts without validation errors can be selected (the server enforces it too).
  const drafts = rows.filter((r) => r.entry?.status === 'DRAFT' && !errorsOf(r.entry.issues).length);
  const publishable = [...selected].filter((id) => drafts.some((r) => r.entry._id === id));

  const columns = [
    {
      key: 'select',
      header: '',
      render: (r) =>
        r.entry?.status === 'DRAFT' && !errorsOf(r.entry.issues).length ? (
          <input
            type="checkbox"
            aria-label={`Select ${name(r.employee)}`}
            checked={selected.has(r.entry._id)}
            onChange={(e) => setSelected((s) => {
              const n = new Set(s);
              if (e.target.checked) n.add(r.entry._id);
              else n.delete(r.entry._id);
              return n;
            })}
          />
        ) : null,
    },
    { key: 'employee', header: 'Employee', render: (r) => <div><p className="font-medium text-slate-800">{name(r.employee)}</p><p className="text-xs text-slate-400">{r.employee.employeeCode || ''} {r.employee.designation ? `· ${r.employee.designation}` : ''}</p></div> },
    {
      key: 'status',
      header: 'Status',
      render: (r) =>
        !r.entry ? (
          <span className="text-xs font-semibold text-slate-400">Not prepared</span>
        ) : (
          <div className="text-xs">
            {r.entry.status === 'PUBLISHED' ? <span className="font-bold text-emerald-700">Published{r.entry.revision > 1 ? ` (rev. ${r.entry.revision})` : ''}</span> : <span className="font-bold text-amber-700">Draft{r.entry.revision > 1 ? ` — revision ${r.entry.revision}` : ''}</span>}
            {r.entry.source === 'EXCEL' && <span className="ml-1.5 rounded bg-slate-100 px-1 py-px text-[10px] font-bold text-slate-600">EXCEL</span>}
            {r.entry.status === 'DRAFT' && errorsOf(r.entry.issues).length > 0 && <p className="text-red-700 font-semibold">{errorsOf(r.entry.issues).length} error(s): open Edit</p>}
            {r.entry.status === 'DRAFT' && r.entry.lastPublishError && <p className="text-red-700">Last publish failed: {r.entry.lastPublishError}</p>}
          </div>
        ),
    },
    { key: 'payable', header: 'Days', render: (r) => (r.entry?.source === 'EXCEL' ? `W.D ${r.entry.excel?.workingDays ?? '—'}` : r.entry?.payableDays ?? '—') },
    { key: 'gross', header: 'Gross', render: (r) => (r.entry ? formatPaise(r.entry.grossPaise) : '—') },
    { key: 'net', header: 'Net', render: (r) => (r.entry ? <b>{formatPaise(r.entry.netPaise)}</b> : '—') },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="flex flex-wrap gap-1.5 justify-end">
          {r.entry?.status === 'DRAFT' && (
            <>
              <Button size="sm" variant="outline" icon={Pencil} onClick={() => setEditing(r)}>Edit</Button>
              <Button size="sm" variant="outline" icon={Eye} loading={busy === `pv:${r.entry._id}`} onClick={() => act(`pv:${r.entry._id}`, () => payrollService.previewDraft(r.entry._id))}>Preview</Button>
            </>
          )}
          {r.entry?.status === 'PUBLISHED' && (
            <>
              <Button size="sm" variant="outline" icon={Eye} onClick={() => act('open', () => documentService.previewDocument(r.entry.payslipDocumentId))}>Open</Button>
              <Button size="sm" variant="outline" icon={History} onClick={() => { setReason(''); setRevising(r); }}>Correct</Button>
            </>
          )}
          {!r.entry && <Button size="sm" variant="outline" icon={FilePlus2} loading={busy === `prep:${r.employee._id}`} onClick={() => act(`prep:${r.employee._id}`, () => payrollService.preparePayroll(period, [r.employee._id]), (res) => res.message).then(load)}>Prepare</Button>}
        </div>
      ),
    },
  ];

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <Input label="Salary month" type="month" className="w-48" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
        <Button icon={FilePlus2} loading={busy === 'prepare-all'} onClick={() => act('prepare-all', () => payrollService.preparePayroll(period), (res) => res.message).then(load)}>
          Prepare drafts for all active employees
        </Button>
        <Button variant="outline" icon={Send} disabled={!publishable.length} onClick={() => setConfirmPublish(true)}>
          Publish selected ({publishable.length})
        </Button>
        {drafts.length > 0 && (
          <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setSelected(new Set(drafts.map((r) => r.entry._id)))}>
            Select all drafts without errors
          </button>
        )}
      </div>
      <PayrollImportCard period={period} onImported={load} />
      <p className="text-xs text-slate-500 mb-3">Amounts come from HR (Excel import or manual entry); the app never recalculates approved values. Everything is frozen when a payslip is published.</p>
      {error ? (
        <p role="alert" className="inline-flex items-center gap-1.5 text-sm font-semibold text-red-600"><AlertTriangle size={15} /> {error}</p>
      ) : (
        <Table columns={columns} data={rows} loading={loading} emptyState={<EmptyState title="No active employees" />} />
      )}

      {editing && editing.entry.source === 'EXCEL' && <ExcelDraftEditor row={editing} onClose={() => { setEditing(null); load(); }} onSaved={() => { setEditing(null); load(); }} />}
      {editing && editing.entry.source !== 'EXCEL' && <DraftEditor row={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}

      <ConfirmDialog
        open={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        title={`Publish ${publishable.length} payslip(s) for ${payslipPeriodLabel(period)}?`}
        description="Each employee will see their own PDF on their Payslips page and get a notification. Corrections later are made as audited revisions."
        confirmLabel="Publish"
        loading={busy === 'publish'}
        onConfirm={async () => {
          const res = await act('publish', () => payrollService.publishPayroll(publishable), (r) => r.message);
          setConfirmPublish(false);
          const failed = res?.data?.filter((x) => !x.ok) || [];
          if (failed.length) toast.error(`${failed.length} not published: ${failed[0].message}`);
          load();
        }}
      />

      <Modal
        open={Boolean(revising)}
        onClose={() => setRevising(null)}
        title="Correct a published payslip"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setRevising(null)}>Cancel</Button>
            <Button loading={busy === 'revise'} disabled={reason.trim().length < 5} onClick={async () => { const ok = await act('revise', () => payrollService.revisePayroll(revising.entry._id, reason.trim()), 'Revision started.'); if (ok) { setRevising(null); load(); } }}>
              Start revision
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600 mb-3">The employee keeps the current payslip until you publish the corrected one. The change is recorded in the audit log.</p>
        <Input label="Reason for the correction" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
      </Modal>
    </div>
  );
}

function LinesEditor({ title, lines, onChange }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-bold text-slate-800 mb-1">{title}</legend>
      {lines.map((l, i) => (
        <div key={i} className="flex gap-2 items-center">
          <input className="flex-1 min-w-0 border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm" placeholder="Label" aria-label={`${title} label ${i + 1}`} maxLength={60} value={l.label} onChange={(e) => onChange(lines.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
          <input className="w-32 border border-slate-200 rounded-lg px-2.5 py-1.5 text-sm text-right tabular-nums" inputMode="decimal" placeholder="0.00" aria-label={`${title} amount ${i + 1}`} value={l.amount} onChange={(e) => /^\d*(\.\d{0,2})?$/.test(e.target.value) && onChange(lines.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
          <button type="button" className="p-1.5 rounded hover:bg-slate-100 text-slate-500" aria-label={`Remove ${title} line ${i + 1}`} onClick={() => onChange(lines.filter((_, j) => j !== i))}>
            <Trash2 size={15} />
          </button>
        </div>
      ))}
      {lines.length < 12 && (
        <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline" onClick={() => onChange([...lines, { label: '', amount: '' }])}>
          <Plus size={13} /> Add line
        </button>
      )}
    </fieldset>
  );
}

function DraftEditor({ row, onClose, onSaved }) {
  const toast = useToast();
  const e = row.entry;
  const [entry, setEntry] = useState(e);
  const [earnings, setEarnings] = useState(toLines(e.earnings));
  const [deductions, setDeductions] = useState(toLines(e.deductions));
  const [payableDays, setPayableDays] = useState(e.payableDays ?? '');
  const [paymentStatus, setPaymentStatus] = useState(e.paymentStatus || 'PENDING');
  const [paymentDate, setPaymentDate] = useState(e.paymentDate ? new Date(e.paymentDate).toISOString().slice(0, 10) : '');
  const [notes, setNotes] = useState(e.notes || '');
  const [saving, setSaving] = useState(false);
  const gross = useMemo(() => sumLines(earnings), [earnings]);
  const ded = useMemo(() => sumLines(deductions), [deductions]);
  const a = entry.attendance || {};

  const save = async () => {
    setSaving(true);
    try {
      const clean = (ls) => ls.filter((l) => l.label.trim() || l.amount).map((l) => ({ label: l.label.trim(), amount: Number(l.amount) || 0 }));
      await payrollService.saveDraft(e._id, { earnings: clean(earnings), deductions: clean(deductions), payableDays: payableDays === '' ? null : Number(payableDays), paymentStatus, paymentDate: paymentDate || null, notes });
      toast.success('Draft saved.');
      onSaved();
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
      title={`${name(row.employee)} — ${payslipPeriodLabel(e.period)}`}
      size="lg"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={saving} disabled={ded > gross} onClick={save}>Save draft</Button>
        </>
      }
    >
      <section className="mb-4">
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-sm font-bold text-slate-800">Attendance (from the Attendance Report)</h4>
          <Button size="sm" variant="outline" icon={RefreshCw} onClick={async () => setEntry(await payrollService.refreshAttendance(e._id))}>Refresh</Button>
        </div>
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          {[['Working days', a.workingDays], ['Present', a.presentDays], ['Late', a.lateDays], ['Half days', a.halfDays], ['Absent', a.absentDays], ['Approved leave', a.leaveDays], ['LOP days', a.lopDays], ['Overtime', `${Math.floor((a.overtimeMinutes || 0) / 60)}h ${(a.overtimeMinutes || 0) % 60}m`]].map(([k, v]) => (
            <div key={k} className="rounded-lg bg-slate-50 border border-slate-200 px-2 py-1.5">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-bold text-slate-900">{v ?? '—'}</dd>
            </div>
          ))}
        </dl>
      </section>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <Input label="Payable days" type="number" step="0.5" min="0" max="31" value={payableDays} onChange={(ev) => setPayableDays(ev.target.value)} hint="Entered by HR" />
        <Select label="Payment status" value={paymentStatus} onChange={(ev) => setPaymentStatus(ev.target.value)}>
          <option value="PENDING">Pending</option>
          <option value="PAID">Paid</option>
        </Select>
        <Input label="Payment date" type="date" value={paymentDate} onChange={(ev) => setPaymentDate(ev.target.value)} />
      </div>
      <div className="grid grid-cols-1 gap-5">
        <LinesEditor title="Earnings" lines={earnings} onChange={setEarnings} />
        <LinesEditor title="Deductions" lines={deductions} onChange={setDeductions} />
      </div>
      <Input className="mt-4" label="Note on the payslip (optional)" value={notes} maxLength={300} onChange={(ev) => setNotes(ev.target.value)} />
      <dl className="mt-4 flex flex-wrap gap-4 text-sm">
        <div><dt className="inline text-slate-500">Gross: </dt><dd className="inline font-bold">{formatPaise(gross)}</dd></div>
        <div><dt className="inline text-slate-500">Deductions: </dt><dd className="inline font-bold">{formatPaise(ded)}</dd></div>
        <div><dt className="inline text-slate-500">Net: </dt><dd className={`inline font-extrabold ${ded > gross ? 'text-red-600' : 'text-brand-800'}`}>{formatPaise(gross - ded)}</dd></div>
      </dl>
      {ded > gross && <p className="mt-2 text-xs font-semibold text-red-600">Deductions cannot exceed gross earnings.</p>}
    </Modal>
  );
}
