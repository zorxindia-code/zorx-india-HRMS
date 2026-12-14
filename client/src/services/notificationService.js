import { apiClient } from './apiClient.js';
import { rememberRead, invalidateRead } from './readCache.js';

export async function listNotifications(params = {}) {
  const { data } = await apiClient.get('/notifications', { params });
  rememberRead('notifications', params, data);
  return data;
}

export async function markAsRead(id) {
  const { data } = await apiClient.patch(`/notifications/${id}/read`);
  invalidateRead('notifications');
  return data.data;
}

export async function markAllAsRead() {
  const { data } = await apiClient.patch('/notifications/read-all');
  invalidateRead('notifications');
  return data;
}
