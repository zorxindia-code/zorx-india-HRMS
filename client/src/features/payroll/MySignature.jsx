import { useCallback, useEffect, useState } from 'react';
import { PenLine, Trash2, Upload } from 'lucide-react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Input } from '../../components/Input.jsx';
import * as payrollService from '../../services/payrollService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { useAuth } from '../../hooks/useAuth.js';

/** The signed-in user's own signature details (null = none on file). Kept in memory only. */
export function useMySignature() {
  const [signature, setSignature] = useState(undefined);
  const reload = useCallback(() => {
    payrollService.getMySignature().then(setSignature).catch(() => setSignature(null));
  }, []);
  useEffect(reload, [reload]);
  return { signature, reload };
}

/**
 * The reviewer's explicit, per-record choice to sign with their OWN stored signature.
 * Shown only when they have one; never pre-ticked; usable only after verifying the record.
 */
export function SignatureConsent({ signature, verified, checked, onChange }) {
  if (!signature) return null;
  return (
    <label className={`mt-2 flex items-start gap-2 rounded-lg border p-3 text-sm ${verified ? 'border-emerald-200 bg-emerald-50/60 text-slate-800' : 'border-slate-200 bg-slate-50 text-slate-400'}`}>
      <input type="checkbox" className="mt-0.5" disabled={!verified} checked={verified && checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        Add my signature to this payslip ({signature.signatoryName}, {signature.signatoryTitle}). I authorize its use for this record only.
        <span className="block text-xs text-slate-500 mt-0.5">Any later change to this record removes the signature until it is reviewed again.</span>
      </span>
    </label>
  );
}

/** "Your payslip signature" — upload, preview, replace or remove YOUR OWN signature. */
export function MySignatureButton() {
  const { signature, reload } = useMySignature();
  const [open, setOpen] = useState(false);
  if (signature === undefined) return null;
  return (
    <>
      <Button variant="outline" icon={PenLine} onClick={() => setOpen(true)}>
        {signature ? `My signature: ${signature.signatoryName}` : 'Add my signature'}
      </Button>
      {open && <MySignatureModal signature={signature} onClose={() => setOpen(false)} onChanged={reload} />}
    </>
  );
}

function MySignatureModal({ signature, onClose, onChanged }) {
  const toast = useToast();
  const [current, setCurrent] = useState(null);
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const { user } = useAuth();
  // First upload: prefilled from the user's own profile ("Safna ." → "Safna").
  const profileName = [user?.employee?.firstName, user?.employee?.lastName].map((x) => String(x || '').trim()).filter((x) => x && !/^\.+$/.test(x)).join(' ');
  const [name, setName] = useState(signature?.signatoryName || profileName);
  const [title, setTitle] = useState(signature?.signatoryTitle || user?.employee?.designation || '');
  const [busy, setBusy] = useState('');

  // Own image only, fetched with the session (never a public URL), revoked on close.
  useEffect(() => {
    if (!signature) return undefined;
    let url;
    let alive = true;
    payrollService.mySignatureImageUrl().then((u) => (alive ? setCurrent((url = u)) : URL.revokeObjectURL(u))).catch(() => {});
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [signature]);
  useEffect(() => {
    if (!file) return undefined;
    const u = URL.createObjectURL(file);
    setPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);

  const run = async (key, fn) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setBusy('');
    }
  };
  const save = () =>
    run('save', async () => {
      const res = await payrollService.saveMySignature(file, { signatoryName: name, signatoryTitle: title });
      toast.success(res.message || 'Signature saved.');
      onChanged();
      onClose();
    });
  const remove = () =>
    run('remove', async () => {
      const res = await payrollService.deleteMySignature();
      toast.success(res.message || 'Signature removed.');
      onChanged();
      onClose();
    });

  return (
    <Modal
      open
      onClose={onClose}
      title="My payslip signature"
      footer={
        <div className="flex flex-wrap gap-2 justify-end w-full">
          {signature && <Button variant="outline" icon={Trash2} loading={busy === 'remove'} onClick={remove}>Remove</Button>}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button icon={Upload} loading={busy === 'save'} disabled={!file || !name.trim() || !title.trim()} onClick={save}>{signature ? 'Replace signature' : 'Save signature'}</Button>
        </div>
      }
    >
      <p className="text-sm text-slate-600">
        Your own handwritten signature, as a PNG with a transparent background. It is private to your account and is added only to payslips that <strong>you</strong> review and choose to sign. Nobody else can see or use it.
      </p>
      <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Current</p>
          <div className="h-28 rounded-lg border border-slate-200 bg-white flex items-center justify-center">
            {signature ? current ? <img src={current} alt="Your current signature" className="max-h-24 max-w-full object-contain" /> : <span className="text-xs text-slate-400">Loading…</span> : <span className="text-xs text-slate-400">None on file</span>}
          </div>
        </div>
        <div>
          <p className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">New</p>
          <div className="h-28 rounded-lg border border-dashed border-slate-300 bg-white flex items-center justify-center">
            {preview ? <img src={preview} alt="New signature" className="max-h-24 max-w-full object-contain" /> : <span className="text-xs text-slate-400">No file selected</span>}
          </div>
        </div>
      </div>
      <label className="mt-3 block text-sm font-semibold text-slate-700">
        Signature image (PNG, transparent background)
        <input type="file" accept="image/png,image/webp" className="mt-1 block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] || null)} />
      </label>
      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input label="Name printed under the signature" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Input label="Designation" value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <p className="mt-3 text-xs text-slate-500">The payslip shows it as an approval mark with your name, designation and the review time. It is not a certificate-based digital signature.</p>
    </Modal>
  );
}
