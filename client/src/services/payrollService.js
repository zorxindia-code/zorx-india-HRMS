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
