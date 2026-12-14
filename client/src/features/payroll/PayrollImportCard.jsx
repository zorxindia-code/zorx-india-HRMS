import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, FileSpreadsheet, UploadCloud } from 'lucide-react';
import { Button } from '../../components/Button.jsx';
import * as payrollService from '../../services/payrollService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { useEmployeeOptions } from '../reports/useEmployeeOptions.js';
import { formatPaise, errorsOf } from './payrollFormat.js';
import { IssueList } from './IssueList.jsx';

const STATUS = {
  MATCHED: ['Matched', 'text-emerald-700'],
  UNMATCHED: ['No match', 'text-red-700'],
  AMBIGUOUS: ['Several matches', 'text-red-700'],
  DUPLICATE: ['Duplicate row', 'text-red-700'],
  PUBLISHED: ['Already published', 'text-slate-500'],
};

/** Import HR's monthly payroll Excel: template, upload, per-row match and validation. */
export function PayrollImportCard({ period, onImported }) {
  const toast = useToast();
  const fileRef = useRef(null);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState('');
  const [imp, setImp] = useState(null);
  const { options } = useEmployeeOptions({ search: '', selectedId: '', toast });

  const loadLatest = useCallback(() => {
    payrollService
      .listImports(period)
      .then((list) => setImp(list[0] || null))
      .catch(() => setImp(null));
  }, [period]);
  useEffect(loadLatest, [loadLatest]);

  const run = async (key, fn) => {
    setBusy(key);
    try {
      return await fn();
    } catch (err) {
      toast.error(getErrorMessage(err));
      return null;
    } finally {
      setBusy('');
    }
  };

  const upload = async () => {
    const res = await run('import', () => payrollService.importExcel(period, file));
    if (!res) return;
    setImp(res.data);
    setFile(null);
    if (fileRef.current) fileRef.current.value = '';
    toast.success(`${res.data.summary.drafted} draft(s) prepared from ${res.data.summary.rows} row(s).`);
    onImported?.();
  };
  const match = async (row, employeeId) => {
    if (!employeeId) return;
    const res = await run(`m${row.rowNumber}`, () => payrollService.matchImportRow(imp._id, row.rowNumber, employeeId));
    if (res) {
      setImp(res);
      toast.success('Row matched; draft prepared.');
      onImported?.();
    }
  };

  const s = imp?.summary;
  return (
    <section aria-label="Import payroll Excel" className="mb-6 rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <FileSpreadsheet size={16} /> Import payroll Excel
          </h4>
          <p className="text-xs text-slate-500 mt-0.5">The sheet&apos;s values are used as approved; inconsistencies are flagged for you, never changed.</p>
        </div>
        <Button variant="outline" size="sm" icon={Download} loading={busy === 'template'} onClick={() => run('template', payrollService.downloadTemplate)}>
          Template
        </Button>
        <label className="text-sm">
          <span className="sr-only">Payroll Excel file</span>
          <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] || null)} className="text-xs file:mr-2 file:rounded-lg file:border file:border-slate-200 file:bg-white file:px-2.5 file:py-1.5 file:text-xs file:font-semibold" />
        </label>
        <Button size="sm" icon={UploadCloud} disabled={!file} loading={busy === 'import'} onClick={upload}>
          Import
        </Button>
      </div>

      {imp && (
        <div className="mt-4">
          <p className="text-xs text-slate-500 mb-2">
            <b className="text-slate-700">{imp.fileName}</b> · sheet “{imp.sheet}”, header on row {imp.headerRow} · imported by {imp.uploadedByName} · {s.rows} row(s): {s.drafted} draft(s)
            {s.unmatched + s.ambiguous + s.duplicates ? `, ${s.unmatched + s.ambiguous + s.duplicates} need an employee` : ''}
            {s.alreadyPublished ? `, ${s.alreadyPublished} already published` : ''}
            {s.withErrors ? `, ${s.withErrors} with errors` : ''}
          </p>
          <IssueList issues={imp.fileIssues} />
          <div className="overflow-x-auto rounded-lg border border-slate-200 mt-2">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-500 text-left">
                <tr>
                  {['Row', 'Name in sheet', 'Employee', 'Gross', 'OT allow.', 'Deductions', 'Net', 'Checks'].map((h) => (
                    <th key={h} scope="col" className="px-2.5 py-2 font-semibold whitespace-nowrap">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {imp.rows.map((row) => {
                  const [label, cls] = STATUS[row.matchStatus] || [row.matchStatus, ''];
                  const needsChoice = !row.entryId && ['UNMATCHED', 'AMBIGUOUS', 'DUPLICATE'].includes(row.matchStatus);
                  const candidates = row.candidates?.length ? options.filter((o) => row.candidates.includes(o.id)) : options;
                  return (
                    <tr key={row.rowNumber} className={errorsOf(row.issues).length ? 'bg-red-50/40' : ''}>
                      <td className="px-2.5 py-2 tabular-nums">{row.rowNumber}</td>
                      <td className="px-2.5 py-2 font-medium text-slate-800">{row.name || '—'}</td>
                      <td className="px-2.5 py-2">
                        <span className={`font-semibold ${cls}`}>{label}</span>
                        {needsChoice && (
                          <select aria-label={`Employee for row ${row.rowNumber}`} className="block mt-1 border border-slate-200 rounded px-1.5 py-1 text-xs" defaultValue="" disabled={busy === `m${row.rowNumber}`} onChange={(e) => match(row, e.target.value)}>
                            <option value="">Choose employee…</option>
                            {candidates.map((o) => (
                              <option key={o.id} value={o.id}>{o.label}</option>
                            ))}
                          </select>
                        )}
                      </td>
                      <td className="px-2.5 py-2 tabular-nums">{formatPaise(row.values?.grossPaise)}</td>
                      <td className="px-2.5 py-2 tabular-nums">{formatPaise(row.values?.otAllowancePaise)}</td>
                      <td className="px-2.5 py-2 tabular-nums">{formatPaise(row.values?.totalDeductionPaise)}</td>
                      <td className="px-2.5 py-2 tabular-nums font-bold">{formatPaise(row.values?.netPaise)}</td>
                      <td className="px-2.5 py-2 min-w-[220px]">
                        <IssueList issues={row.issues} compact />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
