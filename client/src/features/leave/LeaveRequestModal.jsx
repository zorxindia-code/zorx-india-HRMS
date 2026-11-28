import { useEffect, useMemo, useState } from 'react';
import { UploadCloud, X, FileText, AlertTriangle, Info } from 'lucide-react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Input, Select, Textarea } from '../../components/Input.jsx';
import * as leaveService from '../../services/leaveService.js';
import * as documentService from '../../services/documentService.js';
import { useToast } from '../../hooks/useToast.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { countDaysInclusive } from '../../utils/calendarDate.js';
import { formatDate } from '../../utils/formatters.js';
import { formatLeaveDays, accruedAvailable, renewalText, ACCRUING_TYPES } from './leaveFormat.js';
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENT_LABEL } from '../../utils/uploadLimits.js';

const LEAVE_OPTIONS = [
  { type: 'CASUAL', label: 'Casual Leave' },
  { type: 'SICK', label: 'Sick Leave' },
  { type: 'LOP', label: 'LoP (Loss of Pay)' },
];
const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const DURATIONS = [
  { value: 'FULL_DAY', label: 'Full Day' },
  { value: 'HALF_DAY', label: 'Half Day' },
];
const SESSIONS = [
  { value: 'MORNING', label: 'Morning' },
  { value: 'EVENING', label: 'Evening' },
];

/** Compact segmented radio group, styled with the same tokens as the form fields. */
function Segmented({ label, name, options, value, onChange }) {
  return (
    <fieldset>
      <legend className="text-[15px] font-semibold text-slate-800 tracking-tight mb-2">{label}</legend>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 border border-slate-200">
        {options.map((o) => {
          const active = value === o.value;
          return (
            <label
              key={o.value}
              className={`min-h-[42px] rounded-lg flex items-center justify-center text-sm font-semibold cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-brand-200 ${
                active ? 'bg-white text-brand-800 border border-brand-300 shadow-sm' : 'text-slate-600 border border-transparent'
              }`}
            >
              <input type="radio" name={name} value={o.value} checked={active} onChange={() => onChange(o.value)} className="sr-only" />
              {o.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
const MAX_SIZE_BYTES = MAX_DOCUMENT_BYTES;

const ymd = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');
const monthLabel = (value) => formatDate(value, { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function LeaveRequestModal({ open, onClose, initialDate, initialHalfDaySession = null, onSubmitted, leaves = [], summary = null }) {
  const toast = useToast();
  const [form, setForm] = useState({ leaveType: 'CASUAL', duration: 'FULL_DAY', halfDaySession: '', startDate: '', endDate: '', reason: '' });
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const todayYMD = (() => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  })();

  const sickEligibleFrom = ymd(summary?.types?.SICK?.eligibleFrom);

  // Casual and Sick Leave share one accrual (server authoritative): balance for the chosen start month.
  const accrued = ACCRUING_TYPES.includes(form.leaveType) ? summary?.types?.[form.leaveType] : null;
  const accruedLeft = useMemo(() => (accrued ? accruedAvailable(accrued, form.startDate) : null), [accrued, form.startDate]);
  const typeName = form.leaveType === 'SICK' ? 'Sick Leave' : 'Casual Leave';

  const unavailableReason = (type) => {
    if (type === 'SICK' && summary?.types?.SICK && !sickEligibleFrom) {
      return 'Sick Leave needs a joining date on your profile. Please contact HR.';
    }
    if (type === 'SICK' && sickEligibleFrom && form.startDate && form.startDate < sickEligibleFrom) {
      return `Sick Leave will be available from ${formatDate(sickEligibleFrom, { month: 'long', year: 'numeric', timeZone: 'UTC' })} (the second calendar month after your joining month).`;
    }
    return '';
  };

  useEffect(() => {
    if (open) {
      if (initialDate && initialDate < todayYMD) {
        onClose();
        return;
      }
      const defaultDate = initialDate && initialDate >= todayYMD ? initialDate : todayYMD;
      setForm({
        leaveType: 'CASUAL',
        // Opened as "request the other half" of a date: start as that half day.
        duration: initialHalfDaySession ? 'HALF_DAY' : 'FULL_DAY',
        halfDaySession: initialHalfDaySession || '',
        startDate: defaultDate,
        endDate: defaultDate,
        reason: '',
      });
      setFile(null);
      setFileError('');
      setError('');
    }
  }, [open, initialDate, initialHalfDaySession, todayYMD, onClose]);

  // A half day is always one date and counts 0.5 (the server computes the same).
  const isHalf = form.duration === 'HALF_DAY';
  const days = isHalf ? (form.startDate ? 0.5 : 0) : countDaysInclusive(form.startDate, form.endDate);
  // Notes for the types that are disabled for the chosen dates (shown even when not selected).
  const blockedNotes = LEAVE_OPTIONS.map(({ type }) => unavailableReason(type)).filter(Boolean);
  const accruedShortfall =
    accruedLeft !== null && days > accruedLeft
      ? `Not enough ${typeName}: ${accruedLeft} day${accruedLeft === 1 || accruedLeft === 0.5 ? '' : 's'} available for ${monthLabel(form.startDate)}, this request needs ${days} (short by ${days - accruedLeft}). You can choose LoP instead.`
      : '';
  // The selected type is never changed automatically — the request is just blocked with the reason.
  const blockingReason = unavailableReason(form.leaveType) || accruedShortfall;

  const handleFileChange = (e) => {
    setFileError('');
    const selected = e.target.files?.[0];
    if (!selected) return;
    if (!ALLOWED_TYPES.includes(selected.type)) {
      setFileError('Unsupported document type. Please upload a PDF, JPG, or PNG file.');
      return;
    }
    if (selected.size > MAX_SIZE_BYTES) {
      setFileError(`File size exceeds the allowed limit of ${MAX_DOCUMENT_LABEL}.`);
      return;
    }
    setFile(selected);
  };

  const handleClose = () => {
    if (submitting) return;
    onClose();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.leaveType) return setError('Please select a leave type.');
    if (!form.startDate || !form.endDate) return setError('Please select an end date.');
    if (form.startDate < todayYMD) return setError('You cannot request leave for past dates.');
    if (!isHalf && days < 1) return setError('End date must be on or after the start date.');
    if (isHalf && !form.halfDaySession) return setError('Please choose Morning or Evening for a half-day leave.');
    if (blockingReason) return setError(blockingReason);
    if (!form.reason.trim()) return setError('Please provide a reason.');

    setSubmitting(true);
    try {
      let supportingDocumentId = null;
      if (file) {
        const uploaded = await documentService.uploadDocument('MEDICAL_PROOF', file);
        supportingDocumentId = uploaded._id;
      }
      await leaveService.createLeave({
        leaveType: form.leaveType,
        startDate: form.startDate,
        endDate: isHalf ? form.startDate : form.endDate,
        reason: form.reason,
        duration: form.duration,
        halfDaySession: isHalf ? form.halfDaySession : null,
        supportingDocumentId,
      });
      toast.success('Leave request submitted successfully.');
      onSubmitted();
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'Unable to submit leave request.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={handleClose} title="Request Leave">
      <p className="text-base font-semibold text-brand-800 -mt-1 mb-4">
        {form.startDate ? formatDate(form.startDate, { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' }) : ''}
      </p>

      <form onSubmit={handleSubmit} className="space-y-4">
        {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">{error}</p>}

        <Select label="Leave Type" value={form.leaveType} onChange={(e) => setForm((f) => ({ ...f, leaveType: e.target.value }))}>
          {LEAVE_OPTIONS.map(({ type, label }) => (
            <option key={type} value={type} disabled={Boolean(unavailableReason(type))}>
              {label}
            </option>
          ))}
        </Select>

        {blockedNotes.map((note) => (
          <div key={note} className="flex items-center gap-2 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
            <Info size={16} className="text-slate-500 shrink-0" />
            <span>{note}</span>
          </div>
        ))}

        {accruedLeft !== null && !accruedShortfall && !unavailableReason(form.leaveType) && (
          <div className="flex items-center gap-2 text-xs font-semibold text-brand-900 bg-brand-50 border border-brand-200 rounded-lg p-2.5">
            <Info size={16} className="text-brand-600 shrink-0" />
            <span>
              {accruedLeft} {typeName} day{accruedLeft === 1 || accruedLeft === 0.5 ? '' : 's'} available for {monthLabel(form.startDate)}. {renewalText(accrued)}
            </span>
          </div>
        )}

        {accruedShortfall && (
          <div role="alert" className="flex items-center gap-2 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
            <AlertTriangle size={16} className="text-amber-600 shrink-0" />
            <span>{accruedShortfall}</span>
          </div>
        )}

        {form.leaveType === 'LOP' && (
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-2.5">
            <AlertTriangle size={16} className="text-amber-600 shrink-0" />
            <span>LoP (Loss of Pay) is outside the company allowance and is taken at your own risk.</span>
          </div>
        )}

        <Segmented
          label="Duration"
          name="leave-duration"
          options={DURATIONS}
          value={form.duration}
          onChange={(duration) =>
            setForm((f) => ({ ...f, duration, halfDaySession: duration === 'HALF_DAY' ? f.halfDaySession : '', endDate: duration === 'HALF_DAY' ? f.startDate : f.endDate }))
          }
        />

        {isHalf && (
          <Segmented label="Half-Day Session" name="half-day-session" options={SESSIONS} value={form.halfDaySession} onChange={(halfDaySession) => setForm((f) => ({ ...f, halfDaySession }))} />
        )}

        <div className={isHalf ? '' : 'grid grid-cols-2 gap-3'}>
          <Input
            type="date"
            label={isHalf ? 'Date' : 'Start Date'}
            min={todayYMD}
            value={form.startDate}
            onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value, endDate: f.duration === 'HALF_DAY' ? e.target.value : f.endDate }))}
            required
          />
          {!isHalf && (
            <Input
              type="date"
              label="End Date"
              min={form.startDate || todayYMD}
              value={form.endDate}
              onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))}
              required
            />
          )}
        </div>

        {days > 0 && (
          <p className="text-sm font-semibold text-slate-500 -mt-2">
            {formatLeaveDays(days)}
            {isHalf && form.halfDaySession ? ` · ${form.halfDaySession === 'MORNING' ? 'Morning' : 'Evening'}` : ''}
          </p>
        )}

        <Textarea
          label="Reason"
          rows={3}
          placeholder="Please provide a short reason for your leave request."
          value={form.reason}
          onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
          required
        />

        {form.leaveType === 'SICK' && (
          <div>
            <label className="text-sm font-medium text-slate-700 block mb-1.5">Supporting Document</label>
            {!file ? (
              <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 rounded-xl py-5 px-4 cursor-pointer hover:border-brand-400 hover:bg-brand-50/40 transition-colors">
                <UploadCloud size={20} className="text-slate-400" />
                <span className="text-sm font-semibold text-slate-600">Upload Prescription / Medical Proof</span>
                <input type="file" accept=".pdf,.jpg,.jpeg,.png" className="hidden" onChange={handleFileChange} />
              </label>
            ) : (
              <div className="flex items-center justify-between gap-3 border border-slate-200 rounded-xl px-3.5 py-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <FileText size={18} className="text-brand-700 shrink-0" />
                  <span className="text-sm font-medium text-slate-700 truncate">{file.name}</span>
                </div>
                <button type="button" onClick={() => setFile(null)} className="text-slate-400 hover:text-red-600 shrink-0">
                  <X size={16} />
                </button>
              </div>
            )}
            {fileError && <p className="text-xs text-red-600 mt-1.5">{fileError}</p>}
            <p className="text-xs text-slate-400 mt-1.5">PDF, JPG or PNG · Max {MAX_DOCUMENT_LABEL} · Optional</p>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" type="button" onClick={handleClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" loading={submitting} disabled={Boolean(blockingReason)}>
            {submitting ? 'Submitting…' : 'Submit Leave Request'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
