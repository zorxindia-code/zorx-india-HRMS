import { Clock, AlertTriangle, MapPin, House } from 'lucide-react';
import { MonthCalendarGrid, CELL_BASE } from './MonthCalendarGrid.jsx';
import { toneFor, STATUS_TEXT } from './attendanceCalendarFormat.js';

/**
 * One employee's attendance month (server: attendanceCalendarService) on the
 * same grid as the Salary calendar. The background colour is the day's status;
 * the clock appears only for finalized overtime (> 0, check-out recorded).
 */
export function AttendanceCalendar({ calendar, selectedKey, onSelect }) {
  return <MonthCalendarGrid weeks={calendar.weeks} label={`${calendar.employeeName}, ${calendar.monthLabel} attendance`} renderCell={(cell) => <Cell cell={cell} selected={cell.dateKey === selectedKey} onSelect={onSelect} />} />;
}

function Cell({ cell, selected, onSelect }) {
  const muted = ['UPCOMING', 'NOT_EMPLOYED', 'TODAY', 'WEEKLY_OFF'].includes(cell.status);
  const showLabel = cell.status !== 'UPCOMING';
  const label = cell.holiday && cell.status === 'HOLIDAY' ? cell.holiday : `${cell.label}${cell.leaveHalfDay ? ' (half day)' : ''}`;
  return (
    <div
      role="cell"
      data-status={cell.status}
      tabIndex={onSelect && cell.status !== 'UPCOMING' ? 0 : undefined}
      onClick={onSelect && cell.status !== 'UPCOMING' ? () => onSelect(cell) : undefined}
      onKeyDown={onSelect ? (e) => (e.key === 'Enter' || e.key === ' ') && cell.status !== 'UPCOMING' && (e.preventDefault(), onSelect(cell)) : undefined}
      className={`${CELL_BASE} ${toneFor(cell.status)} ${onSelect && cell.status !== 'UPCOMING' ? 'cursor-pointer hover:ring-2 hover:ring-brand-300' : ''} ${selected ? 'ring-2 ring-brand-600' : ''} ${cell.incomplete ? 'border-dashed' : ''}`}
      aria-label={`${cell.day}: ${label}${cell.hasOvertime ? `, overtime ${cell.overtime}` : ''}`}
    >
      <div className="flex items-start justify-between gap-1">
        <span className={`text-sm font-bold ${muted ? 'text-slate-400' : 'text-slate-900'}`}>{cell.day}</span>
        <span className="flex items-center gap-1">
          {cell.conflict && (
            <span title={cell.conflict}>
              <AlertTriangle size={13} className="text-amber-600" aria-label={cell.conflict} />
            </span>
          )}
          {cell.onsite && (
            <span title="Onsite work">
              <MapPin size={12} className="text-slate-500" aria-hidden="true" />
            </span>
          )}
          {cell.wfh && (
            <span title="Work from home">
              <House size={12} className="text-slate-500" aria-hidden="true" />
            </span>
          )}
          {cell.hasOvertime && (
            <span title={`Overtime ${cell.overtime}`} data-overtime="true">
              <Clock size={14} className="text-brand-800" aria-hidden="true" />
            </span>
          )}
        </span>
      </div>
      {showLabel && <p className={`mt-0.5 font-semibold leading-tight ${STATUS_TEXT[cell.status] || 'text-slate-700'}`}>{label}</p>}
      {cell.checkIn && (
        <div className="mt-0.5 tabular-nums text-slate-700">
          <p>In: {cell.checkIn}</p>
          {cell.checkOut ? <p>Out: {cell.checkOut}</p> : <p className="text-amber-800">Out: —</p>}
          {cell.lateMinutes > 0 && <p className="text-amber-800">Late {cell.late}</p>}
          {cell.earlyCheckoutMinutes > 0 && <p className="text-amber-800">Early {cell.earlyCheckoutDuration}</p>}
        </div>
      )}
      {cell.pendingLeave && <p className="mt-0.5 text-[10px] font-semibold text-slate-600">Leave request pending</p>}
    </div>
  );
}
