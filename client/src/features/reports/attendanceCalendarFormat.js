// Colours and legend for the Attendance Report calendar. The status itself
// always comes from the server (attendanceCalendarService.classifyDay).

/** Cell background per day status (Present = the normal calendar background). */
export const STATUS_TONE = Object.freeze({
  PRESENT: 'bg-emerald-100',
  LATE: 'bg-amber-100',
  HALF_DAY: 'bg-orange-200',
  ABSENT: 'bg-red-200',
  // Approved leave: the blue family (type in the label).
  SICK_LEAVE: 'bg-blue-100',
  CASUAL_LEAVE: 'bg-sky-100',
  LOP_LEAVE: 'bg-indigo-100',
  OTHER_LEAVE: 'bg-blue-50',
  HOLIDAY: 'bg-purple-100',
  WEEKLY_OFF: 'bg-slate-100',
  TODAY: 'bg-white',
  UPCOMING: 'bg-white',
  NOT_EMPLOYED: 'bg-white',
});

/** Text colour of the status line, readable on its background. */
export const STATUS_TEXT = Object.freeze({
  PRESENT: 'text-emerald-900',
  LATE: 'text-amber-900',
  HALF_DAY: 'text-orange-900',
  ABSENT: 'text-red-900',
  SICK_LEAVE: 'text-blue-900',
  CASUAL_LEAVE: 'text-sky-900',
  LOP_LEAVE: 'text-indigo-900',
  OTHER_LEAVE: 'text-blue-900',
  HOLIDAY: 'text-purple-900',
  WEEKLY_OFF: 'text-slate-500',
  TODAY: 'text-slate-400',
  UPCOMING: 'text-slate-400',
  NOT_EMPLOYED: 'text-slate-400',
});

export const toneFor = (status) => STATUS_TONE[status] || 'bg-white';

/** The legend, in the order HR reads it; swatches use the same classes as the cells. */
export const LEGEND = Object.freeze([
  { status: 'PRESENT', label: 'Present' },
  { status: 'LATE', label: 'Late / Early checkout' },
  { status: 'HALF_DAY', label: 'Half Day' },
  { status: 'ABSENT', label: 'Absent' },
  { status: 'CASUAL_LEAVE', label: 'Approved leave' },
  { status: 'HOLIDAY', label: 'Holiday' },
  { status: 'WEEKLY_OFF', label: 'Weekly off' },
]);

/** Short monthly summary line: "Present 18 · Late 2 · Absent 1 …" (only non-zero, working statuses). */
const SUMMARY_ORDER = [
  ['PRESENT', 'Present'],
  ['LATE', 'Late'],
  ['HALF_DAY', 'Half Day'],
  ['SICK_LEAVE', 'Sick Leave'],
  ['CASUAL_LEAVE', 'Casual Leave'],
  ['LOP_LEAVE', 'LoP'],
  ['OTHER_LEAVE', 'Leave'],
  ['ABSENT', 'Absent'],
];
export function summaryItems(summary = {}) {
  return SUMMARY_ORDER.filter(([k]) => summary[k] > 0).map(([k, label]) => ({ status: k, label, count: summary[k] }));
}
