import { useEffect, useState } from 'react';
import { Card } from '../../components/Card.jsx';
import { ConfirmDialog } from '../../components/ConfirmDialog.jsx';
import { Loader } from '../../components/Loader.jsx';
import { LeaveCalendar } from '../../features/leave/LeaveCalendar.jsx';
import { LeaveRequestModal } from '../../features/leave/LeaveRequestModal.jsx';
import { LeaveDetailModal } from '../../features/leave/LeaveDetailModal.jsx';
import * as leaveService from '../../services/leaveService.js';
import { peekRead } from '../../services/readCache.js';
import { formatDate } from '../../utils/formatters.js';
import { useToast } from '../../hooks/useToast.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useMobileShell } from '../../context/MobileShellContext.jsx';
import { MobileLeaveView } from '../../features/leave/MobileLeaveView.jsx';
import { leaveTypeName, renewalNote } from '../../features/leave/leaveFormat.js';
import { toDateInputValue } from '../../utils/calendarDate.js';

const LEAVE_TYPE_ORDER = ['CASUAL', 'SICK', 'LOP'];

export function Leave() {
  const toast = useToast();
  const mobile = useMobileShell();
  // Opened again: last leaves and balances show at once; fresh ones always load (readCache snapshot).
  const [leaves, setLeaves] = useState(() => peekRead('leaves/me', null)?.leaves ?? []);
  const [summary, setSummary] = useState(() => peekRead('leaves/me', null)?.summary ?? null);
  const [loading, setLoading] = useState(() => peekRead('leaves/me', null) === undefined);
  const [requestDate, setRequestDate] = useState(null);
  const [requestSession, setRequestSession] = useState(null); // preset when booking the other half of a date
  const [detailLeave, setDetailLeave] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelling, setCancelling] = useState(false);

  const load = () => {
    leaveService
      .getMyLeaves()
      .then((data) => {
        setLeaves(data.leaves);
        setSummary(data.summary);
      })
      .catch((err) => toast.error(getErrorMessage(err)))
      .finally(() => setLoading(false));
  };

  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDayClick = (dateValue, existingLeave) => {
    if (existingLeave) {
      setDetailLeave(existingLeave);
      return;
    }

    const todayYMD = (() => {
      const d = new Date();
      const year = d.getFullYear();
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${year}-${month}-${day}`;
    })();

    if (dateValue < todayYMD) {
      toast.error('Cannot request leave for past dates.');
      return; // Block opening modal for past dates
    }

    setRequestDate(dateValue);
  };

  const handleCancel = async () => {
    setCancelling(true);
    try {
      await leaveService.cancelLeave(cancelTarget._id);
      toast.success('Leave request cancelled.');
      setCancelTarget(null);
      setDetailLeave(null);
      load();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setCancelling(false);
    }
  };

  // An upcoming active half day whose other session is still free can be topped up
  // with the other half (the server re-checks overlap and balance either way).
  const otherHalfFor = (leave) => {
    if (leave?.duration !== 'HALF_DAY' || !['PENDING', 'APPROVED'].includes(leave.status)) return null;
    const day = new Date(leave.startDate).toISOString().slice(0, 10);
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    if (day < todayKey) return null;
    const other = leave.halfDaySession === 'MORNING' ? 'EVENING' : 'MORNING';
    const taken = leaves.some(
      (l) => l._id !== leave._id && ['PENDING', 'APPROVED'].includes(l.status) && new Date(l.startDate).toISOString().slice(0, 10) <= day && new Date(l.endDate).toISOString().slice(0, 10) >= day && (l.duration !== 'HALF_DAY' || l.halfDaySession === other)
    );
    return taken ? null : { day, session: other };
  };
  const requestOtherHalf = (leave) => {
    const next = otherHalfFor(leave);
    if (!next) return;
    setDetailLeave(null);
    setRequestSession(next.session);
    setRequestDate(next.day);
  };

  // Request, detail and cancel dialogs — shared by both layouts (they portal to <body>).
  const dialogs = (
    <>
      <LeaveRequestModal
        open={Boolean(requestDate)}
        onClose={() => {
          setRequestDate(null);
          setRequestSession(null);
        }}
        initialDate={requestDate}
        initialHalfDaySession={requestSession}
        onSubmitted={load}
        leaves={leaves}
        summary={summary}
      />

      <LeaveDetailModal
        open={Boolean(detailLeave)}
        onClose={() => setDetailLeave(null)}
        leave={detailLeave}
        onRequestCancel={(leave) => setCancelTarget(leave)}
        onRequestOtherHalf={otherHalfFor(detailLeave) ? requestOtherHalf : undefined}
      />

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleCancel}
        loading={cancelling}
        title="Cancel leave request?"
        description="This will cancel your leave request. Its day will count as unused again for that month."
        confirmLabel="Cancel Leave"
        variant="danger"
      />
    </>
  );

  if (mobile) {
    const today = new Date();
    return (
      <>
        <MobileLeaveView
          leaves={leaves}
          summary={summary}
          loading={loading}
          onOpenRequest={() => setRequestDate(toDateInputValue(today.getFullYear(), today.getMonth(), today.getDate()))}
          onOpenDetail={setDetailLeave}
          onRequestCancel={setCancelTarget}
        />
        {dialogs}
      </>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">Leave Requests</h2>
        <p className="text-base text-slate-500 mt-1">Manage your leave requests and upcoming time off.</p>
      </div>

      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          {LEAVE_TYPE_ORDER.map((type) => {
            // Older API (before the LoP rename) returns it as PAID.
            const info = summary.types[type] || (type === 'LOP' ? summary.types.PAID : null);
            if (!info) return null;
            const isPaid = info.allowance === null;
            const sickLocked = type === 'SICK' && !info.eligibleNow;

            return (
              <div key={type} className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="flex items-center justify-between gap-1">
                  <p className="text-sm text-slate-500 font-medium">{leaveTypeName(type)}</p>
                  {isPaid && (
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                      User Risk
                    </span>
                  )}
                </div>
                <p className="text-lg font-bold text-slate-900 mt-1">
                  {type === 'CASUAL' || (type === 'SICK' && !sickLocked) ? (
                    <>
                      {info.available}{' '}
                      <span className="text-sm font-normal text-slate-500">day{info.available === 1 ? '' : 's'} available</span>
                      <span className="block text-xs font-medium text-slate-400 mt-0.5">
                        +1 each month · {renewalNote(info)}
                        {info.pending > 0 ? ` · ${info.pending} pending` : ''}
                      </span>
                    </>
                  ) : sickLocked ? (
                    <span className="text-sm font-semibold text-slate-500">
                      {info.eligibleFrom
                        ? `Available from ${formatDate(info.eligibleFrom, { month: 'long', year: 'numeric', timeZone: 'UTC' })}`
                        : 'Needs a joining date — contact HR'}
                    </span>
                  ) : isPaid ? (
                    <>
                      {info.used} <span className="text-sm font-normal text-slate-500">day{info.used === 1 ? '' : 's'} this month</span>
                    </>
                  ) : (
                    <>
                      {Math.max(0, info.allowance - info.used)}{' '}
                      <span className="text-sm font-normal text-slate-400">/ {info.allowance} left this month</span>
                    </>
                  )}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <Card>
        {loading ? <Loader label="Loading leave calendar…" /> : <LeaveCalendar leaves={leaves} onDayClick={handleDayClick} />}
      </Card>

      {dialogs}
    </div>
  );
}
