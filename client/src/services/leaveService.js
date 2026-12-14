import { apiClient } from './apiClient.js';
import { rememberRead, invalidateRead } from './readCache.js';

export async function createLeave(payload) {
  const { data } = await apiClient.post('/leaves', payload);
  invalidateRead('leaves/me');
  return data.data;
}

// Remembered for instant re-display while the page fetches fresh balances (memory only).
export async function getMyLeaves() {
  const { data } = await apiClient.get('/leaves/me');
  rememberRead('leaves/me', null, data.data);
  return data.data;
}

export async function cancelLeave(id) {
  const { data } = await apiClient.patch(`/leaves/${id}/cancel`);
  invalidateRead('leaves/me');
  return data.data;
}

export async function listLeaves(params = {}) {
  const { data } = await apiClient.get('/leaves', { params });
  return data;
}

export async function approveLeave(id, reviewNote = '') {
  const { data } = await apiClient.patch(`/leaves/${id}/approve`, { reviewNote });
  return data.data;
}

export async function rejectLeave(id, reviewNote = '') {
  const { data } = await apiClient.patch(`/leaves/${id}/reject`, { reviewNote });
  return data.data;
}

/** HR/Admin: one employee's leave balances (same calculation the employee sees). */
export async function getEmployeeLeaveBalance(employeeId) {
  const { data } = await apiClient.get(`/leaves/balance/${employeeId}`);
  return data.data;
}
