/** 3300050 paise → "₹33,000.50" (display only; the server stores whole paise). */
export const formatPaise = (p) => (p === null || p === undefined ? '—' : `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const errorsOf = (issues = []) => issues.filter((i) => i.level === 'error');
export const warningsOf = (issues = []) => issues.filter((i) => i.level === 'warning');

/** Review column (server: payrollService.reviewState). */
export const REVIEW = {
  PENDING_REVIEW: ['Pending Review', 'bg-amber-50 text-amber-800 border-amber-200'],
  REQUIRES_CORRECTION: ['Requires Correction', 'bg-red-50 text-red-700 border-red-200'],
  REVIEWED: ['Reviewed', 'bg-sky-50 text-sky-800 border-sky-200'],
  READY_TO_PUBLISH: ['Ready to Publish', 'bg-emerald-50 text-emerald-800 border-emerald-200'],
  PUBLISHED: ['Published', 'bg-slate-100 text-slate-700 border-slate-200'],
  PUBLISHING: ['Publishing…', 'bg-slate-100 text-slate-700 border-slate-200'],
  FAILED: ['Failed', 'bg-red-50 text-red-700 border-red-200'],
};
export const isPublishable = (entry) => entry?.status === 'DRAFT' && ['REVIEWED', 'READY_TO_PUBLISH'].includes(entry.reviewState);
export const NP_LABEL = 'Net Present (NP)';
