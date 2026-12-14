import { X } from 'lucide-react';

const LEAVE_NAMES = { SICK: 'Sick Leave', CASUAL: 'Casual Leave', LOP: 'LoP', PAID: 'LoP' };
const SOURCE = { override: 'approved personal check-out time', employee: "employee's working end time", office: 'office working end time' };

/** One clicked day of the Attendance Report calendar (all values from the server). */
export function DayDetails({ cell, onClose }) {
  const rows = [
    ['Status', cell.holiday && cell.status === 'HOLIDAY' ? `Holiday — ${cell.holiday}` : cell.label],
    cell.checkIn && ['Check-in', cell.checkIn],
    cell.checkIn && ['Check-out', cell.checkOut || 'Not recorded'],
    cell.checkIn && ['Worked', cell.worked],
    cell.checkIn && ['Late arrival', cell.lateMinutes ? cell.late : '—'],
    cell.checkIn && ['Early check-out', cell.earlyCheckoutMinutes ? cell.earlyCheckoutDuration : '—'],
    cell.checkIn && ['Overtime', cell.hasOvertime ? cell.overtime : '—'],
    cell.leave && ['Leave', `${LEAVE_NAMES[cell.leave.type] || 'Leave'}${cell.leave.duration === 'HALF_DAY' ? ` (half day${cell.leave.halfDaySession ? `, ${cell.leave.halfDaySession.toLowerCase()}` : ''})` : ''}`],
    cell.pendingLeave && ['Leave request', 'Pending (does not protect the day)'],
    cell.policy && ['Policy', `Company rules ${cell.policy.version}; scheduled check-out ${cell.policy.scheduledCheckout || '—'} (${SOURCE[cell.policy.source] || 'office'})`],
    cell.conflict && ['Review', cell.conflict],
    cell.incomplete && ['Note', 'Checked in but no check-out was recorded'],
  ].filter(Boolean);
  return (
    <section aria-label={`Details for ${cell.dateKey}`} className="mt-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between mb-2">
        <h4 className="text-sm font-bold text-slate-900">{new Date(`${cell.dateKey}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</h4>
        <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-100" aria-label="Close details">
          <X size={16} />
        </button>
      </div>
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-slate-100 py-1">
            <dt className="text-slate-500">{k}</dt>
            <dd className="font-semibold text-slate-800 text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Monthly totals (server-computed). */
export function MonthTotals({ totals }) {
  if (!totals) return null;
  const items = [
    ['Working days', totals.workingDays],
    ['Present', totals.presentDays],
    ['Late', totals.lateDays],
    ['Half days', totals.halfDays],
    ['Absent', totals.absentDays],
    ['Approved leave', totals.leaveDays],
    ['Holidays', totals.holidays],
    ['Weekly offs', totals.weeklyOffs],
    ['Worked', totals.worked],
    ['Late arrival time', totals.late],
    ['Early check-out time', totals.earlyCheckout],
    ['Lost time (late + early)', totals.lost],
    ['Overtime', totals.overtime],
  ];
  return (
    <dl aria-label="Monthly totals" className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 mb-4">
      {items.map(([k, v]) => (
        <div key={k} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{k}</dt>
          <dd className="text-base font-bold text-slate-900 tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
