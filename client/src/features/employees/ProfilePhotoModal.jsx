import { useEffect, useState } from 'react';
import { Modal } from '../../components/Modal.jsx';
import { Button } from '../../components/Button.jsx';
import { Avatar } from '../../components/Avatar.jsx';
import * as employeeService from '../../services/employeeService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { prepareProfilePhoto } from '../../utils/profilePhoto.js';

/**
 * Upload / change an employee's profile photo (HR and Super Admin; the server checks).
 * Shows the current photo and the new one side by side; nothing is stored until Save,
 * and success is reported only after the server confirms the photo is stored. If the
 * upload fails, the current photo stays as it is.
 */
export function ProfilePhotoModal({ open, onClose, employee, onUploaded }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setFile(null);
      setPreview('');
      setProgress(null);
      setError('');
    }
  }, [open]);

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  const uploading = progress !== null;
  const hasPhoto = Boolean(employee?.profileImage || employee?.avatarUrl);

  const choose = async (e) => {
    const selected = e.target.files?.[0];
    e.target.value = '';
    if (!selected) return;
    setError('');
    setPreparing(true);
    try {
      const prepared = await prepareProfilePhoto(selected);
      setFile(prepared);
      setPreview(URL.createObjectURL(prepared));
    } catch (err) {
      setFile(null);
      setPreview('');
      setError(err.message);
    } finally {
      setPreparing(false);
    }
  };

  const save = async () => {
    if (!file || uploading) return;
    setError('');
    setProgress(0);
    try {
      const updated = await employeeService.uploadProfilePicture(employee._id, file, { onProgress: setProgress });
      onUploaded?.(updated);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, 'The photo could not be uploaded. The current photo has not changed.'));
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
      title={hasPhoto ? 'Change profile photo' : 'Upload profile photo'}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={uploading}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!file || preparing} loading={uploading}>
            {uploading ? `Uploading… ${progress}%` : 'Save photo'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center justify-center gap-6">
          <div className="text-center">
            <Avatar src={employee?.profileImage || employee?.avatarUrl} firstName={employee?.firstName} lastName={employee?.lastName} size="w-24 h-24" shape="square" textSize="text-2xl" className="border-2 border-slate-200" />
            <p className="mt-1.5 text-xs font-semibold text-slate-500">Current</p>
          </div>
          {preview && (
            <div className="text-center">
              <Avatar src={preview} firstName={employee?.firstName} lastName={employee?.lastName} size="w-24 h-24" shape="square" textSize="text-2xl" className="border-2 border-brand-500" />
              <p className="mt-1.5 text-xs font-semibold text-brand-700">New</p>
            </div>
          )}
        </div>

        <label className={`flex items-center justify-center rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm font-semibold text-slate-700 ${uploading ? 'opacity-50' : 'cursor-pointer hover:bg-slate-50'}`}>
          {preparing ? 'Preparing photo…' : file ? 'Choose a different photo' : 'Select photo'}
          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={uploading || preparing} onChange={choose} />
        </label>
        <p className="text-xs text-slate-500 text-center">JPG, PNG or WEBP. Large phone photos are reduced automatically before upload.</p>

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
