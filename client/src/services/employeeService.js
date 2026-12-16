import { apiClient } from './apiClient.js';
import { readAndRemember, invalidateRead } from './readCache.js';

export async function listEmployees(params = {}) {
  const data = await readAndRemember('employees', params, async () => (await apiClient.get('/employees', { params })).data);
  return data;
}

export async function getEmployee(id) {
  const { data } = await apiClient.get(`/employees/${id}`);
  return data.data;
}

export async function createEmployee(payload) {
  const { data } = await apiClient.post('/employees', payload);
  invalidateRead('employees');
  return data.data;
}

export async function updateEmployee(id, payload) {
  const { data } = await apiClient.patch(`/employees/${id}`, payload);
  invalidateRead('employees');
  return data.data;
}

export async function updateEmployeeStatus(id, status) {
  const { data } = await apiClient.patch(`/employees/${id}/status`, { status });
  invalidateRead('employees');
  return data.data;
}

export async function approveUserAccount(id) {
  const { data } = await apiClient.patch(`/employees/${id}/approve-account`);
  invalidateRead('employees');
  return data.data;
}

export async function rejectUserAccount(id) {
  const { data } = await apiClient.patch(`/employees/${id}/reject-account`);
  invalidateRead('employees');
  return data.data;
}

export async function uploadProfilePicture(id, file, { onProgress } = {}) {
  const formData = new FormData();
  formData.append('file', file);
  const { data } = await apiClient.post(`/employees/${id}/profile-picture`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
    onUploadProgress: onProgress
      ? (e) => {
          if (e.total) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
        }
      : undefined,
  });
  // Only after the server confirmed the photo is stored: drop the remembered pages that
  // show it, so the employee list, dashboards and profile show the new photo at once.
  invalidateRead('employees');
  invalidateRead('employees/me/profile');
  invalidateRead('dashboard/admin');
  return data.data;
}

export async function getMyProfile() {
  const data = await readAndRemember('employees/me/profile', null, async () => (await apiClient.get('/employees/me/profile')).data.data);
  return data;
}

export async function updateMyProfile(payload) {
  const { data } = await apiClient.patch('/employees/me/profile', payload);
  invalidateRead('employees/me/profile');
  return data.data;
}

/** Approved personal check-out time from a date (HR / Super Admin; attendance rules only, never overtime). */
export async function addCheckoutOverride(id, payload) {
  const { data } = await apiClient.post(`/employees/${id}/checkout-overrides`, payload);
  return data.data;
}
export async function removeCheckoutOverride(id, overrideId) {
  const { data } = await apiClient.delete(`/employees/${id}/checkout-overrides/${overrideId}`);
  return data.data;
}
