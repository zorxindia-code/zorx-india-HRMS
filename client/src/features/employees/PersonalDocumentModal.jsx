import { useEffect, useState } from 'react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Input, Select, Textarea } from '../../components/Input.jsx';
import * as documentService from '../../services/documentService.js';
import { getErrorMessage } from '../../services/apiClient.js';

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
const MAX_SELECT_BYTES = 15 * 1024 * 1024;

/**
 * Add a personal document for an employee, or replace an existing document's file
 * (`document` given). Nothing is stored until Save; success is shown only after the
 * server confirms the file is stored. A failed replacement leaves the current file.
 */
export function PersonalDocumentModal({ open, onClose, employee, document: existing, onSaved }) {
  const replacing = Boolean(existing);
  const [category, setCategory] = useState('');
  const [title, setTitle] = useState('');
  const [issueDate, setIssueDate] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [remarks, setRemarks] = useState('');
  const [file, setFile] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setCategory('');
      setTitle('');
      setIssueDate('');
      setExpiryDate('');
      setRemarks('');
      setFile(null);
      setProgress(null);
      setError('');
    }
  }, [open]);

  const uploading = progress !== null;
  const name = `${employee?.firstName || ''} ${employee?.lastName || ''}`.trim();

  const choose = (e) => {
    const selected = e.target.files?.[0];
    e.target.value = '';
    if (!selected) return;
    setError('');
    if (!ACCEPT.split(',').includes(selected.type)) {
      setFile(null);
      setError('Allowed formats: PDF, JPG, PNG or WEBP.');
      return;
    }
    if (selected.size > MAX_SELECT_BYTES) {
      setFile(null);
      setError('This file is larger than 15 MB. Please choose a smaller scan.');
      return;
    }
    setFile(selected);
  };

  const canSave = file && (replacing || (category && (category !== 'OTHER_DOCUMENT' || title.trim())));

  const save = async () => {
    if (!canSave || uploading) return;
    setError('');
    setProgress(0);
    try {
      const saved = replacing
        ? await documentService.replaceEmployeeDocument(existing._id, file, { onProgress: setProgress })
        : await documentService.uploadEmployeeDocument(employee._id, { category, title: title.trim(), issueDate, expiryDate, remarks: remarks.trim(), file }, { onProgress: setProgress });
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, replacing ? 'The document could not be replaced. The current file has not changed.' : 'The document could not be saved.'));
      setProgress(null);
    }
  };

  const close = () => {
    if (!uploading) onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title={replacing ? 'Replace document' : 'Add document'}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={uploading}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!canSave} loading={uploading}>
            {uploading ? `Uploading… ${progress}%` : 'Save'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          Employee: <span className="font-semibold text-slate-900">{name}</span>
          {replacing && (
            <>
              <br />
              Document: <span className="font-semibold text-slate-900">{existing.title || existing.categoryLabel}</span>
            </>
          )}
        </p>

        {!replacing && (
          <>
            <Select label="Document category" value={category} onChange={(e) => setCategory(e.target.value)} disabled={uploading}>
              <option value="">Choose a category…</option>
              {documentService.PERSONAL_DOCUMENT_CATEGORIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
            <Input
              label={category === 'OTHER_DOCUMENT' ? 'Document title (required)' : 'Document title (optional)'}
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              disabled={uploading}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input type="date" label="Issue date (optional)" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} disabled={uploading} />
              <Input type="date" label="Expiry date (optional)" value={expiryDate} min={issueDate || undefined} onChange={(e) => setExpiryDate(e.target.value)} disabled={uploading} />
            </div>
            <Textarea label="Remarks (optional)" rows={2} maxLength={500} value={remarks} onChange={(e) => setRemarks(e.target.value)} disabled={uploading} />
          </>
        )}

        <label className={`flex items-center justify-center rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700 ${uploading ? 'opacity-50' : 'cursor-pointer hover:bg-slate-50'}`}>
          {file ? 'Choose a different file' : 'Select file'}
          <input type="file" accept={ACCEPT} className="hidden" disabled={uploading} onChange={choose} />
        </label>
        {file && (
          <p className="text-sm text-slate-700 break-all">
            {file.name} · original size {documentService.formatBytes(file.size)}
          </p>
        )}
        <p className="text-xs text-slate-500">
          PDF preferred. PDFs are stored unchanged (up to 2 MB). JPG, PNG and WEBP scans are reduced automatically (usually under 500 KB). Upload masked Aadhaar where possible.
        </p>

        {uploading && (
          <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-brand-600 transition-all" style={{ width: `${progress}%` }} />
          </div>
        )}
        {error && (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
