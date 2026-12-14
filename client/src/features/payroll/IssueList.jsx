import { AlertTriangle, Info } from 'lucide-react';
import { errorsOf, warningsOf } from './payrollFormat.js';

/** Validation results from the server: errors (block publishing) then warnings. */
export function IssueList({ issues = [], compact = false }) {
  const errors = errorsOf(issues);
  const warnings = warningsOf(issues);
  if (!errors.length && !warnings.length) return compact ? <span className="text-xs font-semibold text-emerald-700">OK</span> : null;
  return (
    <ul className={`space-y-0.5 ${compact ? 'text-[11px]' : 'text-xs'}`}>
      {errors.map((i, n) => (
        <li key={`e${n}`} className="flex gap-1 text-red-700">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden="true" /> {i.message}
        </li>
      ))}
      {warnings.map((i, n) => (
        <li key={`w${n}`} className="flex gap-1 text-amber-800">
          <Info size={12} className="mt-0.5 shrink-0" aria-hidden="true" /> {i.message}
        </li>
      ))}
    </ul>
  );
}
