import { useState } from 'react';
import { ShieldCheck, Save } from 'lucide-react';
import { Card, CardHeader } from '../../components/Card.jsx';
import { Input, Select } from '../../components/Input.jsx';
import { Button } from '../../components/Button.jsx';
import * as settingsService from '../../services/settingsService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { useAuth } from '../../hooks/useAuth.js';

const DEFAULTS = { enabled: false, effectiveFrom: '', onTimeUntil: '09:35', lateUntil: '11:00', halfDayArrivalUntil: '13:30', halfDayCheckoutBefore: '17:00', boundaryAtHalfDayCheckout: 'EARLY_CHECKOUT', lateCountFrom: 'GRACE_END' };

/** Company attendance rules (server: attendancePolicyService). Off until a Super Admin enables them from a date. */
export function AttendancePolicyCard({ policy }) {
  const toast = useToast();
  const { user } = useAuth();
  const canEdit = user?.role === 'SUPER_ADMIN';
  const [form, setForm] = useState(() => ({ ...DEFAULTS, ...(policy || {}), effectiveFrom: policy?.effectiveFrom ? String(policy.effectiveFrom).slice(0, 10) : '' }));
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const save = async () => {
    setSaving(true);
    try {
      const { enabled, effectiveFrom, onTimeUntil, lateUntil, halfDayArrivalUntil, halfDayCheckoutBefore, boundaryAtHalfDayCheckout, lateCountFrom } = form;
      await settingsService.updateAttendancePolicy({ enabled, effectiveFrom: effectiveFrom || null, onTimeUntil, lateUntil, halfDayArrivalUntil, halfDayCheckoutBefore, boundaryAtHalfDayCheckout, lateCountFrom });
      toast.success('Attendance rules saved.');
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card padded={false} className="p-5">
      <CardHeader title="Attendance Rules" subtitle="Company check-in / check-out classification (IST). Never applied to days before the effective date." />
      <p className={`mb-4 inline-flex items-center gap-1.5 text-xs font-semibold rounded-lg px-2.5 py-1 border ${form.enabled ? 'text-emerald-800 bg-emerald-50 border-emerald-200' : 'text-slate-600 bg-slate-50 border-slate-200'}`}>
        <ShieldCheck size={14} /> {form.enabled ? `Active from ${form.effectiveFrom}` : 'Not active — the original late / half-day rule applies'}
      </p>
      <fieldset disabled={!canEdit} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Input label="On time until" type="time" value={form.onTimeUntil} onChange={set('onTimeUntil')} hint="Later = Late" />
        <Input label="Late until" type="time" value={form.lateUntil} onChange={set('lateUntil')} hint="Later = Half day" />
        <Input label="Half-day arrival until" type="time" value={form.halfDayArrivalUntil} onChange={set('halfDayArrivalUntil')} hint="Later: original rule (pending decision)" />
        <Input label="Check-out before = half day" type="time" value={form.halfDayCheckoutBefore} onChange={set('halfDayCheckoutBefore')} />
        <Select label="Check-out exactly at that time" value={form.boundaryAtHalfDayCheckout} onChange={set('boundaryAtHalfDayCheckout')} hint="Pending decision">
          <option value="EARLY_CHECKOUT">Early check-out (Late)</option>
          <option value="HALF_DAY">Half day</option>
        </Select>
        <Select label="Late minutes counted from" value={form.lateCountFrom} onChange={set('lateCountFrom')} hint="Pending decision before any salary use">
          <option value="GRACE_END">End of grace period (09:35)</option>
          <option value="START">Working start (09:30)</option>
        </Select>
        <Input label="Effective from" type="date" value={form.effectiveFrom} onChange={set('effectiveFrom')} hint="Today or later" />
        <label className="flex items-center gap-2 text-sm text-slate-700 self-end pb-2">
          <input type="checkbox" checked={form.enabled} onChange={set('enabled')} className="rounded border-slate-300" />
          Enable these rules
        </label>
      </fieldset>
      {canEdit ? (
        <div className="flex justify-end mt-4">
          <Button icon={Save} loading={saving} onClick={save}>
            Save attendance rules
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-slate-500">Only a Super Admin can change or enable these rules.</p>
      )}
    </Card>
  );
}
