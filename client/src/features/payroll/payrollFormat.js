/** 3300050 paise → "₹33,000.50" (display only; the server stores whole paise). */
export const formatPaise = (p) => (p === null || p === undefined ? '—' : `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const errorsOf = (issues = []) => issues.filter((i) => i.level === 'error');
export const warningsOf = (issues = []) => issues.filter((i) => i.level === 'warning');
