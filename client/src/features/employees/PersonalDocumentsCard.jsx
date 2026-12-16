import { useCallback, useEffect, useState } from 'react';
import { FileText, Eye, Download, RefreshCw, Trash2, Plus } from 'lucide-react';
import { Card, CardHeader } from '../../components/Card.jsx';
import { Button } from '../../components/Button.jsx';
import { Modal } from '../../components/Modal.jsx';
import { EmptyState } from '../../components/EmptyState.jsx';
import { Loader } from '../../components/Loader.jsx';
import { PersonalDocumentModal } from './PersonalDocumentModal.jsx';
import * as documentService from '../../services/documentService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { formatDate } from '../../utils/formatters.js';

const { formatBytes } = documentService;

/** Employee Details → Personal Documents (HR / Super Admin; the server checks the role). */
export function PersonalDocumentsCard({ employee }) {
  const toast = useToast();
  const [documents, setDocuments] = useState([]);
  const [meta, setMeta] = useState({ count: 0, totalBytes: 0 });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [replaceTarget, setReplaceTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const res = await documentService.listEmployeeDocuments(employee._id);
      setDocuments(res.documents);
      setMeta(res.meta || { count: res.documents.length, totalBytes: 0 });
    } catch (err) {
      setLoadError(getErrorMessage(err, 'Documents could not be loaded.'));
    } finally {
      setLoading(false);
    }
  }, [employee._id]);

  useEffect(() => {
    load();
  }, [load]);

  const saved = (doc) => {
    const reduced = doc.originalSizeBytes && doc.originalSizeBytes > doc.sizeBytes ? ` (${formatBytes(doc.originalSizeBytes)} → ${formatBytes(doc.sizeBytes)})` : ` (${formatBytes(doc.sizeBytes)})`;
    toast.success(`Document saved${reduced}.`);
    load();
  };

  const run = async (id, fn, failure) => {
    setBusyId(id);
    try {
      await fn();
    } catch (err) {
      toast.error(err.message || failure);
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    setDeleting(true);
    try {
      await documentService.deleteEmployeeDocument(deleteTarget._id);
      toast.success('Document deleted.');
      setDeleteTarget(null);
      load();
    } catch (err) {
      toast.error(getErrorMessage(err, 'The document could not be deleted.'));
    } finally {
      setDeleting(false);
    }
  };

  const name = `${employee.firstName || ''} ${employee.lastName || ''}`.trim();

  return (
    <Card padded={false} className="p-5">
      <CardHeader
        title="Personal Documents"
        subtitle={meta.count ? `${meta.count} document${meta.count === 1 ? '' : 's'} · ${formatBytes(meta.totalBytes)} stored` : 'Private: visible to HR, Super Admin and the employee only.'}
        action={
          <Button icon={Plus} size="sm" onClick={() => setAddOpen(true)}>
            Add Document
          </Button>
        }
      />
      {loading ? (
        <Loader />
      ) : loadError ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {loadError}
        </p>
      ) : documents.length === 0 ? (
        <EmptyState icon={FileText} title="No documents yet" description="Add ID proofs, certificates or letters for this employee." />
      ) : (
        <ul className="divide-y divide-slate-100">
          {documents.map((doc) => (
            <li key={doc._id} className="py-3 flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex-1 min-w-0">
                <p className="font-semibold text-slate-900 truncate">{doc.title || doc.categoryLabel}</p>
                <p className="text-xs text-slate-500 break-all">
                  {doc.categoryLabel} · {doc.originalFileName} · {formatBytes(doc.sizeBytes)}
                </p>
                <p className="text-xs text-slate-500">
                  Uploaded {formatDate(doc.updatedAt || doc.createdAt)}
                  {doc.uploadedByName ? ` by ${doc.uploadedByName}` : ''}
                  {doc.expiryDate ? ` · expires ${formatDate(doc.expiryDate)}` : ''}
                  {doc.status === 'PENDING' ? ' · awaiting approval' : doc.status === 'REJECTED' ? ' · rejected' : ''}
                </p>
                {doc.remarks && <p className="text-xs text-slate-600 mt-0.5">{doc.remarks}</p>}
              </div>
              <div className="flex flex-wrap gap-1.5 shrink-0">
                <Button size="sm" variant="outline" icon={Eye} aria-label={`Preview ${doc.title || doc.categoryLabel}`} disabled={busyId === doc._id} onClick={() => run(doc._id, () => documentService.openDocument(doc._id), 'Unable to open this document.')}>
                  <span className="hidden sm:inline">Preview</span>
                </Button>
                <Button size="sm" variant="outline" icon={Download} aria-label={`Download ${doc.title || doc.categoryLabel}`} disabled={busyId === doc._id} onClick={() => run(doc._id, () => documentService.downloadDocument(doc._id, doc.originalFileName), 'Unable to download this document.')}>
                  <span className="hidden sm:inline">Download</span>
                </Button>
                <Button size="sm" variant="outline" icon={RefreshCw} aria-label={`Replace ${doc.title || doc.categoryLabel}`} onClick={() => setReplaceTarget(doc)}>
                  <span className="hidden sm:inline">Replace</span>
                </Button>
                <Button size="sm" variant="danger" icon={Trash2} aria-label={`Delete ${doc.title || doc.categoryLabel}`} onClick={() => setDeleteTarget(doc)}>
                  <span className="hidden sm:inline">Delete</span>
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <PersonalDocumentModal open={addOpen} onClose={() => setAddOpen(false)} employee={employee} onSaved={saved} />
      <PersonalDocumentModal open={Boolean(replaceTarget)} onClose={() => setReplaceTarget(null)} employee={employee} document={replaceTarget} onSaved={saved} />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => !deleting && setDeleteTarget(null)}
        title="Delete document?"
        size="sm"
        footer={
          <>
            <Button variant="outline" disabled={deleting} onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" loading={deleting} onClick={confirmDelete}>
              Delete Document
            </Button>
          </>
        }
      >
        {deleteTarget && (
          <div className="space-y-2 text-sm text-slate-600">
            <p>
              Employee: <span className="font-semibold text-slate-900">{name}</span>
              <br />
              Document: <span className="font-semibold text-slate-900">{deleteTarget.title || deleteTarget.categoryLabel}</span>
            </p>
            <p>Are you sure you want to delete this document? It cannot be recovered.</p>
          </div>
        )}
      </Modal>
    </Card>
  );
}
