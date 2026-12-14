import { apiClient } from './apiClient.js';
import { readAndRemember, invalidateRead } from './readCache.js';

export async function listNotifications(params = {}) {
  const data = await readAndRemember('notifications', params, async () => (await apiClient.get('/notifications', { params })).data);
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
