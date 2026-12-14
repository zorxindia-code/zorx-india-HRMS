import { apiClient } from './apiClient.js';
import { readAndRemember, invalidateRead } from './readCache.js';

// Remembered for instant re-display (stale-while-revalidate, memory only — readCache.js).
export async function getMyTasks(params = {}) {
  const data = await readAndRemember('tasks/me', params, async () => (await apiClient.get('/tasks/me', { params })).data.data);
  return data;
}

export async function listTasks(params = {}) {
  const { data } = await apiClient.get('/tasks', { params });
  return data;
}

export async function getTask(id) {
  const { data } = await apiClient.get(`/tasks/${id}`);
  return data.data;
}

export async function createTask(payload) {
  const { data } = await apiClient.post('/tasks', payload);
  return data.data;
}

export async function updateTask(id, payload) {
  const { data } = await apiClient.patch(`/tasks/${id}`, payload);
  return data.data;
}

export async function updateTaskStatus(id, status) {
  const { data } = await apiClient.patch(`/tasks/${id}/status`, { status });
  invalidateRead('tasks/me');
  return data.data;
}
