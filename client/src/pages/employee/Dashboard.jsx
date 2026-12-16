import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Clock, CalendarDays, Megaphone } from 'lucide-react';
import { AttendanceWidget } from '../../features/attendance/AttendanceWidget.jsx';
import { WorkingHoursCard } from '../../features/attendance/WorkingHoursCard.jsx';
import { useTodayAttendance } from '../../features/attendance/useTodayAttendance.js';
import { TasksSummaryCard } from '../../features/tasks/TasksSummaryCard.jsx';
import { Card, CardHeader } from '../../components/Card.jsx';
import { EmptyState } from '../../components/EmptyState.jsx';
import { useAuth } from '../../hooks/useAuth.js';
import { useLiveClock } from '../../hooks/useLiveClock.js';
import * as taskService from '../../services/taskService.js';
import { peekRead } from '../../services/readCache.js';
import * as announcementService from '../../services/announcementService.js';
import { formatDate } from '../../utils/formatters.js';
import { useMobileShell } from '../../context/MobileShellContext.jsx';
import { MobileDashboardView } from '../../features/dashboard/MobileDashboardView.jsx';
import { useDiwaliActive } from '../../features/diwali/diwaliConfig.js';
import { Diya, DiwaliHeaderDecor } from '../../features/diwali/DiwaliArt.jsx';
import { DiwaliBanner } from '../../features/diwali/DiwaliBanner.jsx';
import { SeasonHeaderDecor } from '../../features/seasonal/ChristmasDecorations.jsx';
import { SeasonalGreeting } from '../../features/seasonal/SeasonalGreeting.jsx';
import { afterAttendance } from '../../features/attendance/attendanceBoot.js';

// The chart library is the app's largest download (~380 KB): load it only when
// the desktop dashboard actually shows the chart, never on the phone Home.
const TaskProgressChart = lazy(() => import('../../features/tasks/TaskProgressChart.jsx').then((m) => ({ default: m.TaskProgressChart })));

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}

// Isolated so the once-a-second tick only re-renders this small clock block,
// not the whole Dashboard (tasks/announcements/chart don't depend on the time).
function LiveClockBanner() {
  const clock = useLiveClock();
  return (
    <div className="flex items-center gap-5 bg-slate-50 border border-slate-200/80 rounded-2xl px-6 py-4 shadow-2xs self-start sm:self-auto">
      <div className="flex items-center gap-2.5">
        <Clock size={22} className="text-brand-800 shrink-0" />
        <span className="text-2xl sm:text-3xl font-black text-slate-900 tabular-nums tracking-tight">{clock.time}</span>
      </div>
      <div className="w-px h-8 bg-slate-300 shrink-0" />
      <div className="flex items-center gap-2.5">
        <CalendarDays size={22} className="text-brand-800 shrink-0" />
        <span className="text-base sm:text-lg font-extrabold text-slate-700 tracking-wide">{clock.dateShort}</span>
      </div>
    </div>
  );
}

// Isolated so the working-hours tick (every 1-10s while checked in) only
// re-renders the punch station, not the tasks/announcements/chart below it.
function PunchStation() {
  const attendance = useTodayAttendance();
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
      <div className="lg:col-span-2">
        <AttendanceWidget data={attendance} />
      </div>
      <div className="lg:col-span-1">
        <WorkingHoursCard data={attendance} />
      </div>
    </div>
  );
}

// Phone layout: owns its own useTodayAttendance, so only one copy runs.
function MobileDashboard({ tasks, tasksLoading }) {
  const attendance = useTodayAttendance();
  return <MobileDashboardView attendance={attendance} tasks={tasks} tasksLoading={tasksLoading} />;
}

export function Dashboard() {
  const { user } = useAuth();
  const mobile = useMobileShell();
  const diwali = useDiwaliActive();
  const employee = user?.employee;
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  // Opened again: the last task list shows at once while fresh data loads (readCache snapshot).
  const [tasks, setTasks] = useState(() => peekRead('tasks/me', {}) ?? []);
  const [tasksLoading, setTasksLoading] = useState(() => peekRead('tasks/me', {}) === undefined);
  const [announcements, setAnnouncements] = useState([]);
  const [announcementsLoading, setAnnouncementsLoading] = useState(true);

  // Secondary content loads after today's attendance (attendance-first; capped wait),
  // each section on its own, so a slow or failing one never blocks the punch station.
  useEffect(() => {
    if (isSuperAdmin) return undefined; // administrative-only — never fetch/show the employee punch-station dashboard
    let alive = true;
    afterAttendance()
      .then(() => alive && taskService.getMyTasks())
      .then((data) => alive && data && setTasks(data))
      .catch(() => {})
      .finally(() => alive && setTasksLoading(false));
    return () => {
      alive = false;
    };
  }, [isSuperAdmin]);

  // Announcements are only shown on the tablet/desktop dashboard.
  useEffect(() => {
    if (isSuperAdmin || mobile) return undefined;
    let alive = true;
    afterAttendance()
      .then(() => alive && announcementService.listAnnouncements())
      .then((data) => alive && data && setAnnouncements(data))
      .catch(() => {})
      .finally(() => alive && setAnnouncementsLoading(false));
    return () => {
      alive = false;
    };
  }, [isSuperAdmin, mobile]);

  // Super Admin never sees the employee punch-station dashboard, even via
  // direct navigation (their sidebar never links here).
  if (isSuperAdmin) {
    return <Navigate to="/admin" replace />;
  }

  if (mobile) {
    return <MobileDashboard tasks={tasks} tasksLoading={tasksLoading} />;
  }

  return (
    <div className="flex flex-col space-y-8 pb-8">
      {/* Greeting Header & Live Clock Banner */}
      <div className="relative isolate order-2 min-[425px]:order-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-6 bg-white p-6 sm:p-8 rounded-3xl border border-slate-200/90 shadow-sm">
        {diwali && <DiwaliHeaderDecor />}
        <SeasonHeaderDecor />
        <div>
          <span className="text-xs sm:text-sm font-extrabold uppercase tracking-widest text-brand-700 bg-brand-50 px-3 py-1 rounded-md border border-brand-200/60">
            Employee Portal
          </span>
          <h2 className="text-3xl sm:text-4xl font-extrabold text-slate-900 tracking-tight mt-2.5">
            {greeting()}, {employee?.firstName || 'there'} 👋
            {diwali && <Diya size={40} className="inline-block align-middle ml-2 -mt-2" />}
          </h2>
        </div>

        <LiveClockBanner />
      </div>

      {/* Diwali 6–10 Nov 2026 only (useDiwaliActive), directly under the greeting. */}
      {diwali && (
        <div className="order-2 min-[425px]:order-1 -mt-4">
          <DiwaliBanner />
        </div>
      )}

      {/* Christmas / New Year 16 Dec 2026 – 1 Jan 2027 only (renders nothing otherwise). */}
      <SeasonalGreeting className="order-2 min-[425px]:order-1 -mt-4" />

      {/* Punch Station & Working Hours */}
      <div className="order-1 min-[425px]:order-2">
        <PunchStation />
      </div>

      {/* Tasks, Announcements & Progress */}
      <div className="order-3 grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* My Tasks Summary */}
        <div className="lg:col-span-1">
          <TasksSummaryCard tasks={tasks} loading={tasksLoading} />
        </div>

        {/* Announcements Card */}
        <div className="lg:col-span-2">
          <Card className="h-full flex flex-col">
            <CardHeader
              title="Company Announcements"
              subtitle="Latest news and updates from ZORX INDIA management"
              action={
                <Link to="/announcements" className="text-base font-bold text-brand-800 hover:text-brand-900 hover:underline">
                  View all →
                </Link>
              }
            />
            {announcementsLoading ? (
              <div className="flex-1 animate-pulse min-h-[150px] bg-slate-100 rounded-xl" />
            ) : announcements.length === 0 ? (
              <div className="flex-1 flex items-center justify-center py-8">
                <EmptyState icon={Megaphone} title="No active announcements" />
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {announcements.slice(0, 3).map((a) => (
                  <div key={a._id} className="py-4.5 first:pt-0 last:pb-0 space-y-1">
                    <p className="text-base sm:text-lg font-bold text-slate-900">{a.title}</p>
                    <p className="text-base text-slate-600 line-clamp-2 leading-relaxed">{a.content}</p>
                    <p className="text-xs sm:text-sm font-semibold text-slate-400 pt-1">{formatDate(a.publishDate)}</p>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        {/* Task Progress Chart */}
        <div className="lg:col-span-3">
          {/* Fallback = the chart's own loading skeleton, so nothing shifts. */}
          <Suspense fallback={<Card className="h-full min-h-[220px] animate-pulse" />}>
            <TaskProgressChart tasks={tasks} loading={tasksLoading} />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
