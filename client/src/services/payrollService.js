import { apiClient, authorizedFetch } from './apiClient.js';

// Payroll (Super Admin / HR). Never cached on the client: confidential.
export async function listPayroll(period) {
  const { data } = await apiClient.get('/payroll', { params: { period } });
  return data.data;
}
export async function preparePayroll(period, employeeIds) {
  const { data } = await apiClient.post('/payroll/prepare', { period, ...(employeeIds?.length ? { employeeIds } : {}) });
  return data;
}
export async function saveDraft(id, body) {
  const { data } = await apiClient.patch(`/payroll/${id}`, body);
  return data.data;
}
export async function refreshAttendance(id) {
  const { data } = await apiClient.post(`/payroll/${id}/refresh-attendance`);
  return data.data;
}
export async function publishPayroll(ids) {
  const { data } = await apiClient.post('/payroll/publish', { ids, confirm: true });
  return data;
}
export async function revisePayroll(id, reason) {
  const { data } = await apiClient.post(`/payroll/${id}/revise`, { reason });
  return data.data;
}
/** Opens the draft's PDF preview in a new tab (opened inside the click: no pop-up block). */
export async function previewDraft(id) {
  const win = window.open('', '_blank');
  try {
    const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
    const res = await authorizedFetch(`${API_URL}/payroll/${id}/preview`);
    if (!res.ok) throw new Error('Unable to open the preview.');
    const url = window.URL.createObjectURL(await res.blob());
    if (win) win.location.href = url;
    else window.location.assign(url);
    setTimeout(() => window.URL.revokeObjectURL(url), 60000);
  } catch (err) {
    win?.close();
    throw err;
  }
}

const API = () => import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

/** Saves the Excel template (HR's column order) to the device. */
export async function downloadTemplate() {
  const res = await authorizedFetch(`${API()}/payroll/template`);
  if (!res.ok) throw new Error('Unable to download the template.');
  const url = window.URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = 'ZORX-payroll-template.xlsx';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => window.URL.revokeObjectURL(url), 60000);
}
/** Uploads the month's payroll Excel: parsed, validated, matched; drafts are prepared. */
export async function importExcel(period, file) {
  const form = new FormData();
  form.append('period', period);
  form.append('file', file);
  const { data } = await apiClient.post('/payroll/imports', form, { headers: { 'Content-Type': 'multipart/form-data' } });
  return data;
}
export async function listImports(period) {
  const { data } = await apiClient.get('/payroll/imports', { params: { period } });
  return data.data;
}
export async function matchImportRow(importId, rowNumber, employeeId) {
  const { data } = await apiClient.post(`/payroll/imports/${importId}/rows/${rowNumber}/match`, { employeeId });
  return data.data;
}
/** HR confirms this exact version (mapping, attendance, salary). adjustmentReason only for a totals mismatch. */
export async function reviewEntry(id, { version, adjustmentReason, applySignature = false }) {
  const { data } = await apiClient.post(`/payroll/${id}/review`, { version, confirm: true, applySignature: applySignature === true, ...(adjustmentReason ? { adjustmentReason } : {}) });
  return data.data;
}

// The signed-in user's OWN payslip signature (the server has no route to anyone else's).
export async function getMySignature() {
  const { data } = await apiClient.get('/payroll/signature/me');
  return data.data;
}
/** Object URL of the caller's own signature, for their own preview; revoke it when done. Never cached. */
export async function mySignatureImageUrl() {
  const { data } = await apiClient.get('/payroll/signature/me/image', { responseType: 'blob' });
  return URL.createObjectURL(data);
}
export async function saveMySignature(file, { signatoryName, signatoryTitle }) {
  const form = new FormData();
  form.append('signatoryName', signatoryName || '');
  form.append('signatoryTitle', signatoryTitle || '');
  form.append('file', file);
  const { data } = await apiClient.put('/payroll/signature/me', form, { headers: { 'Content-Type': 'multipart/form-data' } });
  return data;
}
export async function deleteMySignature() {
  const { data } = await apiClient.delete('/payroll/signature/me');
  return data;
}
export async function remapEntry(id, employeeId) {
  const { data } = await apiClient.post(`/payroll/${id}/remap`, { employeeId });
  return data.data;
}
