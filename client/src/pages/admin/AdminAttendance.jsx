import { useEffect, useMemo, useState } from 'react';
import { CalendarX2, Coffee, Download, Search, X, AlertTriangle } from 'lucide-react';
import { Card } from '../../components/Card.jsx';
import { Table } from '../../components/Table.jsx';
import { Pagination } from '../../components/Pagination.jsx';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { EmptyState } from '../../components/EmptyState.jsx';
import { Input, Select } from '../../components/Input.jsx';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import * as attendanceService from '../../services/attendanceService.js';
import { formatDate, formatTime, formatMinutes, formatMeters, titleCase, timeZoneTag } from '../../utils/formatters.js';
import { getTodayDateInputValue } from '../../utils/calendarDate.js';
import { useToast } from '../../hooks/useToast.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { downloadReportCsv } from '../../services/reportService.js';
import { useEmployeeOptions } from '../../features/reports/useEmployeeOptions.js';

const PAGE_SIZES = [10, 20, 50];
const EMPTY_FILTERS = { range: 'today', date: getTodayDateInputValue(), month: getTodayDateInputValue().slice(0, 7), employeeId: '', status: '', mode: '' };
const STATUS_LABELS = { PRESENT: 'Present', LATE: 'Late', HALF_DAY: 'Half Day', ABSENT: 'Absent', LEAVE: 'Leave' };

/** Server-side filtered, paginated attendance (GET /attendance); totals cover every matching record. */
export function AdminAttendance() {
  const toast = useToast();
  const [records, setRecords] = useState([]);
  const [meta, setMeta] = useState({ page: 1, pages: 1, total: 0, summary: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // Lands on today's attendance; computed fresh on every mount, never persisted.
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [search, setSearch] = useState('');
  const [exporting, setExporting] = useState(false);
  const [breaksRecord, setBreaksRecord] = useState(null);
  const { options } = useEmployeeOptions({ search, selectedId: filters.employeeId, toast });

  const query = useMemo(
    () => ({
      range: filters.range,
      date: filters.range === 'date' ? filters.date : undefined,
      month: filters.range === 'month' ? filters.month : undefined,
      employeeId: filters.employeeId || undefined,
      status: filters.status || undefined,
      mode: filters.mode || undefined,
    }),
    [filters]
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    attendanceService
      .listAttendance({ ...query, page, limit })
      .then((res) => {
        if (!alive) return;
        setRecords(res.data);
        setMeta(res.meta);
      })
      .catch((err) => alive && setError(getErrorMessage(err, 'Could not load attendance.')))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [query, page, limit]);

  // Any filter change starts again from page 1.
  const setFilter = (key, value) => {
    setPage(1);
    setFilters((f) => ({ ...f, [key]: value }));
  };
  const clearFilters = () => {
    setPage(1);
    setSearch('');
    setFilters(EMPTY_FILTERS);
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadReportCsv('/attendance/export', query);
      toast.success('Attendance exported as CSV.');
    } catch (err) {
      toast.error(err?.message || 'Could not export attendance.');
    } finally {
      setExporting(false);
    }
  };
  const summary = meta.summary;

  const columns = [
    {
      key: 'employee',
      header: 'Employee',
      render: (r) => (
        <div>
          <p className="font-medium text-slate-800">
            {r.employeeId?.firstName} {r.employeeId?.lastName}
          </p>
          <p className="text-xs text-slate-400">{r.employeeId?.employeeCode}</p>
        </div>
      ),
    },
    { key: 'department', header: 'Department', render: (r) => r.employeeId?.departmentId?.name || '—' },
    { key: 'date', header: 'Date', render: (r) => formatDate(r.date) },
    // Times in the employee's own office zone (e.g. Dubai for the UAE office), tagged when not India time.
    { key: 'checkIn', header: 'Check In', render: (r) => (r.checkIn ? <ZonedTime value={r.checkIn.timestamp} zone={r.displayTimeZone} /> : '—') },
    { key: 'checkOut', header: 'Check Out', render: (r) => (r.checkOut ? <ZonedTime value={r.checkOut.timestamp} zone={r.displayTimeZone} /> : '—') },
    { key: 'working', header: 'Working Hours', render: (r) => formatMinutes(r.totalWorkingMinutes) },
    { key: 'late', header: 'Late', render: (r) => (r.lateMinutes ? formatMinutes(r.lateMinutes) : '—') },
    {
      key: 'location',
      header: 'Location',
      render: (r) => (r.checkIn ? formatMeters(r.checkIn.distanceFromOffice) : '—'),
    },
    {
      key: 'breaks',
      header: 'Breaks',
      render: (r) =>
        r.breaks?.length ? (
          <button
            onClick={() => setBreaksRecord(r)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
          >
            <Coffee size={13} /> {r.breaks.length} ({formatMinutes(r.breakMinutes)})
          </button>
        ) : (
          '—'
        ),
    },
    { key: 'status', header: 'Status', render: (r) => <StatusBadge status={r.status} /> },
    // Records predating attendanceMode have no value and were office attendance.
    { key: 'mode', header: 'Mode', render: (r) => ({ WFH: 'WFH', ONSITE: 'Onsite Work' })[r.attendanceMode] || 'Office' },
  ];

  return (
    <Card padded={false} className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h3 className="font-semibold text-slate-900">Attendance Records</h3>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" icon={X} onClick={clearFilters}>
            Clear filters
          </Button>
          <Button variant="outline" size="sm" icon={Download} loading={exporting} disabled={exporting || !meta.total} onClick={exportCsv}>
            Export CSV
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 mb-4">
        <Select label="Period" value={filters.range} onChange={(e) => setFilter('range', e.target.value)}>
          <option value="today">Today</option>
          <option value="date">Specific date</option>
          <option value="month">Month</option>
          <option value="all">All time</option>
        </Select>
        {filters.range === 'date' && <Input label="Date" type="date" value={filters.date} onChange={(e) => setFilter('date', e.target.value)} />}
        {filters.range === 'month' && <Input label="Month" type="month" value={filters.month} onChange={(e) => setFilter('month', e.target.value)} />}
        <div className="flex flex-col gap-1.5 lg:col-span-2">
          <Input label="Employee" placeholder="Search name or ID" value={search} onChange={(e) => setSearch(e.target.value)} rightElement={<Search size={16} className="text-slate-400" aria-hidden="true" />} aria-label="Search employees" />
          <Select value={filters.employeeId} onChange={(e) => setFilter('employeeId', e.target.value)} aria-label="Employee">
            <option value="">All employees</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <Select label="Status" value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">All statuses</option>
          {Object.entries(STATUS_LABELS).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </Select>
        <Select label="Mode" value={filters.mode} onChange={(e) => setFilter('mode', e.target.value)}>
          <option value="">All modes</option>
          <option value="OFFICE">Office</option>
          <option value="WFH">WFH</option>
          <option value="ONSITE">Onsite Work</option>
        </Select>
      </div>
      {summary && (
        <dl aria-label="Totals for all matching records" className="flex flex-wrap gap-2 mb-4 text-xs">
          {[
            ['Records', summary.total],
            ...Object.entries(STATUS_LABELS).filter(([k]) => summary.byStatus?.[k]).map(([k, l]) => [l, summary.byStatus[k]]),
            ['Worked', formatMinutes(summary.workedMinutes)],
            ['Late', formatMinutes(summary.lateMinutes)],
            ['Early check-out', formatMinutes(summary.earlyCheckoutMinutes)],
            ['Overtime', formatMinutes(summary.overtimeMinutes)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
              <dt className="inline font-semibold text-slate-500">{k}: </dt>
              <dd className="inline font-bold text-slate-900 tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {error && (
        <p role="alert" className="mb-3 inline-flex items-center gap-1.5 text-sm font-semibold text-red-600">
          <AlertTriangle size={15} /> {error}
        </p>
      )}
      <Table
        columns={columns}
        data={records}
        loading={loading}
        emptyState={<EmptyState icon={CalendarX2} title="No attendance records match these filters" />}
      />
      <div className="flex flex-wrap items-center justify-end gap-2 mt-3 text-xs text-slate-500">
        <label htmlFor="att-page-size">Rows per page</label>
        <select
          id="att-page-size"
          className="border border-slate-200 rounded-lg px-2 py-1 text-xs font-semibold"
          value={limit}
          onChange={(e) => {
            setPage(1);
            setLimit(Number(e.target.value));
          }}
        >
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <span>
          Page {meta.page} of {meta.pages}
        </span>
      </div>
      <Pagination page={meta.page} pages={meta.pages} total={meta.total} limit={limit} itemLabel="records" onPageChange={setPage} />

      <Modal
        open={Boolean(breaksRecord)}
        onClose={() => setBreaksRecord(null)}
        title="Break Details"
        size="sm"
        footer={
          <Button variant="outline" onClick={() => setBreaksRecord(null)}>
            Close
          </Button>
        }
      >
        {breaksRecord && (
          <div className="space-y-3">
            <p className="text-sm text-slate-500">
              {breaksRecord.employeeId?.firstName} {breaksRecord.employeeId?.lastName} · {formatDate(breaksRecord.date)}
            </p>
            <div className="divide-y divide-slate-100 border border-slate-100 rounded-lg">
              {breaksRecord.breaks.map((b, i) => (
                <div key={i} className="flex items-center justify-between px-3.5 py-2.5 text-sm">
                  <span className="font-semibold text-slate-700">{titleCase(b.type)}</span>
                  <span className="text-slate-500">
                    {formatTime(b.startTime, breaksRecord.displayTimeZone)} → {b.endTime ? formatTime(b.endTime, breaksRecord.displayTimeZone) : 'Active'}
                  </span>
                  <span className="font-medium text-slate-800">{formatMinutes(b.durationMinutes)}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between px-1 text-sm font-bold text-slate-800">
              <span>Total</span>
              <span>{formatMinutes(breaksRecord.breakMinutes)}</span>
            </div>
            {breaksRecord.extraBreakMinutes > 0 && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                Exceeded the daily break allowance by {formatMinutes(breaksRecord.extraBreakMinutes)}.
              </p>
            )}
          </div>
        )}
      </Modal>
    </Card>
  );
}

function ZonedTime({ value, zone }) {
  const tag = timeZoneTag(zone);
  return (
    <span className="whitespace-nowrap">
      {formatTime(value, zone)}
      {tag && <span className="ml-1.5 text-[10px] font-bold uppercase tracking-wide text-sky-700 bg-sky-50 border border-sky-200 rounded px-1 py-px">{tag}</span>}
    </span>
  );
}
