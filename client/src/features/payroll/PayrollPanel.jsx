import { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, FilePlus2, Pencil, RefreshCw, Send, History, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { Table } from '../../components/Table.jsx';
import { EmptyState } from '../../components/EmptyState.jsx';
import { Input, Select } from '../../components/Input.jsx';
import { Button } from '../../components/Button.jsx';
import { Modal } from '../../components/Modal.jsx';
import * as payrollService from '../../services/payrollService.js';
import { MySignatureButton, SignatureConsent, useMySignature } from './MySignature.jsx';
import * as documentService from '../../services/documentService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { currentPayslipPeriod, payslipPeriodLabel } from '../payslips/payslipFormat.js';
import { formatPaise, errorsOf, REVIEW, isPublishable, NP_LABEL } from './payrollFormat.js';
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

  const drafts = rows.filter((r) => r.entry?.status === 'DRAFT');
  const ready = drafts.filter((r) => isPublishable(r.entry));
  const chosen = rows.filter((r) => r.entry && selected.has(r.entry._id));
  const chosenBlocked = chosen.filter((r) => !isPublishable(r.entry));
  const toggle = (id, on) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  // Summary of the month (all entries, not only the page).
  const entries = rows.map((r) => r.entry).filter(Boolean);
  const count = (f) => entries.filter(f).length;
  const summary = [
    ['Employees with payroll', entries.length],
    ['Imported from Excel', count((e) => e.source === 'EXCEL')],
    ['Requires correction', count((e) => e.reviewState === 'REQUIRES_CORRECTION' || e.reviewState === 'FAILED')],
    ['Pending review', count((e) => e.reviewState === 'PENDING_REVIEW')],
    ['Reviewed', count((e) => ['REVIEWED', 'READY_TO_PUBLISH'].includes(e.reviewState))],
    ['Published', count((e) => e.status === 'PUBLISHED')],
    ['Total net payroll', formatPaise(entries.reduce((t, e) => t + (e.netPaise || 0), 0))],
  ];
  const x = (r, k) => (r.entry?.source === 'EXCEL' ? r.entry.excel?.[k] : undefined);
  const money = (r, k) => (r.entry?.source === 'EXCEL' ? formatPaise(r.entry.excel?.[k]) : '—');

  const columns = [
    {
      key: 'select',
      header: '',
      render: (r) =>
        r.entry?.status === 'DRAFT' ? <input type="checkbox" aria-label={`Select ${name(r.employee)}`} checked={selected.has(r.entry._id)} onChange={(e) => toggle(r.entry._id, e.target.checked)} /> : null,
    },
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => (
        <div className="min-w-[150px]">
          <p className="font-medium text-slate-800">{name(r.employee)}</p>
          <p className="text-xs text-slate-400">
            {r.employee.employeeCode || '—'}
            {r.entry?.source === 'EXCEL' && <span className="ml-1.5 rounded bg-slate-100 px-1 py-px text-[10px] font-bold text-slate-600">EXCEL row {r.entry.excel?.rowNumber}</span>}
          </p>
        </div>
      ),
    },
    { key: 'basic', header: 'Basic', render: (r) => money(r, 'basicPaise') },
    { key: 'wd', header: 'W.D', render: (r) => x(r, 'workingDays') ?? (r.entry?.payableDays ?? '—') },
    { key: 'leave', header: 'Leave', render: (r) => x(r, 'leave') ?? '—' },
    { key: 'np', header: NP_LABEL, render: (r) => x(r, 'np') || '—' },
    { key: 'gross', header: 'Gross', render: (r) => (r.entry?.source === 'EXCEL' ? money(r, 'grossPaise') : r.entry ? formatPaise(r.entry.grossPaise) : '—') },
    { key: 'oth', header: 'OT h', render: (r) => x(r, 'otHours') ?? '—' },
    { key: 'ota', header: 'OT allow.', render: (r) => money(r, 'otAllowancePaise') },
    { key: 'pf', header: 'Punch. fine', render: (r) => money(r, 'punchingFinePaise') },
    { key: 'of', header: 'Other fine', render: (r) => money(r, 'otherFinePaise') },
    { key: 'ded', header: 'Total ded.', render: (r) => (r.entry ? formatPaise(r.entry.deductionsPaise) : '—') },
    { key: 'net', header: 'Net', render: (r) => (r.entry ? <b className="whitespace-nowrap">{formatPaise(r.entry.netPaise)}</b> : '—') },
    { key: 'match', header: 'Match', render: (r) => (r.entry ? <span className="text-xs font-semibold text-emerald-700">Matched</span> : <span className="text-xs text-slate-400">—</span>) },
    {
      key: 'valid',
      header: 'Validation',
      render: (r) => {
        if (!r.entry) return '—';
        const errs = r.entry.blockingErrors ?? errorsOf(r.entry.issues).length;
        const warns = (r.entry.issues || []).filter((i) => i.level === 'warning').length;
        return errs ? <span className="text-xs font-bold text-red-700">{errs} error(s)</span> : warns ? <span className="text-xs font-semibold text-amber-700">{warns} note(s)</span> : <span className="text-xs font-semibold text-emerald-700">Valid</span>;
      },
    },
    {
      key: 'review',
      header: 'Review',
      render: (r) => {
        if (!r.entry) return <span className="text-xs text-slate-400">Not prepared</span>;
        const [label, cls] = REVIEW[r.entry.reviewState] || [r.entry.reviewState, ''];
        return (
          <div className="min-w-[120px]">
            <span className={`inline-block rounded border px-1.5 py-0.5 text-[11px] font-bold ${cls}`}>{label}</span>
            {r.entry.reviewState === 'FAILED' && <p className="text-[11px] text-red-700 mt-0.5">{r.entry.lastPublishError}</p>}
            {r.entry.review?.reviewedByName && ['REVIEWED', 'READY_TO_PUBLISH'].includes(r.entry.reviewState) && (
              <p className="text-[11px] text-slate-500 mt-0.5">by {r.entry.review.reviewedByName}{r.entry.review.signature?.applied ? ' · signed' : ''}</p>
            )}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: '',
      render: (r) => (
        <div className="flex gap-1.5 justify-end whitespace-nowrap">
          {r.entry?.status === 'DRAFT' && (
            <>
              <Button size="sm" variant="outline" icon={Pencil} onClick={() => setEditing(r)}>Edit</Button>
              <Button size="sm" variant="outline" icon={Eye} loading={busy === `pv:${r.entry._id}`} onClick={() => act(`pv:${r.entry._id}`, () => payrollService.previewDraft(r.entry._id))}>Preview</Button>
              {isPublishable(r.entry) && <Button size="sm" icon={Send} onClick={() => { setSelected(new Set([r.entry._id])); setConfirmPublish(true); }}>Publish</Button>}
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

  const chosenNet = chosen.reduce((t, r) => t + (r.entry.netPaise || 0), 0);

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <Input label="Salary month" type="month" className="w-48" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} />
        <Button variant="outline" icon={FilePlus2} loading={busy === 'prepare-all'} onClick={() => act('prepare-all', () => payrollService.preparePayroll(period), (res) => res.message).then(load)}>
          Prepare manual drafts
        </Button>
        <MySignatureButton />
      </div>
      <PayrollImportCard period={period} onImported={load} />

      <h4 className="text-sm font-bold text-slate-900 mb-2">Payroll review — {payslipPeriodLabel(period)}</h4>
      <dl aria-label="Payroll summary" className="flex flex-wrap gap-2 mb-3 text-xs">
        {summary.map(([k, v]) => (
          <div key={k} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
            <dt className="inline font-semibold text-slate-500">{k}: </dt>
            <dd className="inline font-bold text-slate-900 tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <Button icon={Send} disabled={!chosen.length || chosenBlocked.length > 0} onClick={() => setConfirmPublish(true)}>
          Publish selected ({chosen.length})
        </Button>
        {ready.length > 0 && (
          <button type="button" className="text-xs font-semibold text-brand-700 hover:underline" onClick={() => setSelected(new Set(ready.map((r) => r.entry._id)))}>
            Select all reviewed ({ready.length})
          </button>
        )}
        {selected.size > 0 && (
          <button type="button" className="text-xs font-semibold text-slate-500 hover:underline" onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
        )}
        {chosenBlocked.length > 0 && <p className="text-xs font-semibold text-red-700">{chosenBlocked.length} selected record(s) are not reviewed or have errors: publishing is disabled.</p>}
      </div>
      <p className="text-xs text-slate-500 mb-3">Every record must be opened, checked and marked as reviewed by HR. Any later change resets its review. Published payslips are frozen.</p>
      {error ? (
        <p role="alert" className="inline-flex items-center gap-1.5 text-sm font-semibold text-red-600"><AlertTriangle size={15} /> {error}</p>
      ) : (
        <Table columns={columns} data={rows} loading={loading} emptyState={<EmptyState title="No active employees" />} />
      )}

      {editing && editing.entry.source === 'EXCEL' && <ExcelDraftEditor row={editing} period={period} onClose={() => { setEditing(null); load(); }} onSaved={() => { setEditing(null); load(); }} />}
      {editing && editing.entry.source !== 'EXCEL' && <DraftEditor row={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}

      <Modal
        open={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        title="Publish payslips"
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmPublish(false)}>Cancel</Button>
            <Button
              icon={Send}
              loading={busy === 'publish'}
              disabled={!chosen.length || chosenBlocked.length > 0}
              onClick={async () => {
                const res = await act('publish', () => payrollService.publishPayroll(chosen.map((r) => r.entry._id)), (r) => r.message);
                setConfirmPublish(false);
                const failed = res?.data?.filter((y) => !y.ok) || [];
                if (failed.length) toast.error(`${failed.length} not published: ${failed[0].message}`);
                load();
              }}
            >
              Yes, publish
            </Button>
          </>
        }
      >
        <dl className="space-y-1.5 text-sm">
          {[
            ['Salary month', payslipPeriodLabel(period)],
            ['Selected employees', chosen.length],
            ['Reviewed', chosen.length - chosenBlocked.length],
            ['Invalid or pending', chosenBlocked.length],
            ['Total net payroll', formatPaise(chosenNet)],
            ['Not yet reviewed this month', count((e) => ['PENDING_REVIEW', 'REQUIRES_CORRECTION', 'FAILED'].includes(e.reviewState))],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3 border-b border-slate-100 py-1">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-bold text-slate-900 tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-sm font-semibold text-slate-800">Have you verified the payroll details and approved these payslips for publication?</p>
        <p className="mt-1 text-xs text-slate-500">Each employee then receives only their own PDF and a notification.</p>
      </Modal>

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

  const [confirmed, setConfirmed] = useState(false);
  const [sign, setSign] = useState(false);
  const { signature } = useMySignature();
  // Save the draft; with `review`, also mark exactly the saved version as reviewed.
  const save = async (review = false) => {
    setSaving(true);
    try {
      const clean = (ls) => ls.filter((l) => l.label.trim() || l.amount).map((l) => ({ label: l.label.trim(), amount: Number(l.amount) || 0 }));
      const s = await payrollService.saveDraft(e._id, { version: entry.version, earnings: clean(earnings), deductions: clean(deductions), payableDays: payableDays === '' ? null : Number(payableDays), paymentStatus, paymentDate: paymentDate || null, notes });
      if (review) await payrollService.reviewEntry(s._id, { version: s.version, applySignature: Boolean(signature) && confirmed && sign });
      toast.success(review ? 'Saved and marked as reviewed.' : 'Draft saved. It needs review before publishing.');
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
          <Button variant="outline" loading={saving} disabled={ded > gross} onClick={() => save(false)}>Save Draft</Button>
          <Button loading={saving} disabled={ded > gross || !confirmed} onClick={() => save(true)}>Save &amp; Mark as Reviewed</Button>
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
      <label className="mt-4 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">
        <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(ev) => setConfirmed(ev.target.checked)} />
        <span>I have verified the employee mapping, attendance details and salary information.</span>
      </label>
      <SignatureConsent signature={signature} verified={confirmed} checked={sign} onChange={setSign} />
    </Modal>
  );
}
