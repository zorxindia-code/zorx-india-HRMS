import { useState } from 'react';
import { Clock3, Plus, Trash2 } from 'lucide-react';
import { Card, CardHeader } from '../../components/Card.jsx';
import { Input } from '../../components/Input.jsx';
import { Button } from '../../components/Button.jsx';
import * as employeeService from '../../services/employeeService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';

const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

/** Approved personal check-out times (e.g. 17:20), effective-dated. Attendance rules only; overtime is unaffected. */
export function CheckoutOverridesCard({ employee }) {
  const toast = useToast();
  const [overrides, setOverrides] = useState(employee.checkoutOverrides || []);
  const [form, setForm] = useState({ time: '17:20', effectiveFrom: '', effectiveTo: '', note: '' });
  const [busy, setBusy] = useState(false);
  const todayKey = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  const add = async () => {
    setBusy(true);
    try {
      setOverrides(await employeeService.addCheckoutOverride(employee._id, { time: form.time, effectiveFrom: form.effectiveFrom, effectiveTo: form.effectiveTo || null, note: form.note }));
      toast.success('Check-out time saved.');
      setForm((f) => ({ ...f, effectiveFrom: '', effectiveTo: '', note: '' }));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id) => {
    try {
      setOverrides(await employeeService.removeCheckoutOverride(employee._id, id));
    } catch (err) {
      toast.error(getErrorMessage(err));
    }
  };

  return (
    <Card padded={false} className="p-5">
      <CardHeader title="Approved check-out time" subtitle="Used by the attendance rules for early check-out. Overtime rules are unchanged." />
      {overrides.length ? (
        <ul className="divide-y divide-slate-100 border border-slate-100 rounded-lg mb-4">
          {overrides.map((o) => (
            <li key={o._id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800">
                <Clock3 size={14} /> {o.time}
              </span>
              <span className="text-slate-500">
                {day(o.effectiveFrom)} → {o.effectiveTo ? day(o.effectiveTo) : 'ongoing'}
                {o.note ? ` · ${o.note}` : ''}
              </span>
              {day(o.effectiveFrom) > todayKey && (
                <button type="button" className="p-1 rounded hover:bg-slate-100 text-slate-500" aria-label="Remove future override" onClick={() => remove(o._id)}>
                  <Trash2 size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-slate-500 mb-4">Office check-out time applies.</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
        <Input label="Check-out time" type="time" value={form.time} onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))} />
        <Input label="From" type="date" min={todayKey} value={form.effectiveFrom} onChange={(e) => setForm((f) => ({ ...f, effectiveFrom: e.target.value }))} />
        <Input label="Until (optional)" type="date" value={form.effectiveTo} onChange={(e) => setForm((f) => ({ ...f, effectiveTo: e.target.value }))} />
        <Input label="Approval note" value={form.note} maxLength={200} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} />
      </div>
      <div className="flex justify-end mt-3">
        <Button icon={Plus} loading={busy} disabled={!form.time || !form.effectiveFrom} onClick={add}>
          Add check-out time
        </Button>
      </div>
    </Card>
  );
}
