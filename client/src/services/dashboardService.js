import { apiClient } from './apiClient.js';
import { rememberRead } from './readCache.js';

// Remembered for instant re-display while the dashboard fetches fresh figures (memory only).
export async function getAdminDashboard(range = 'all') {
  const { data } = await apiClient.get('/dashboard/admin', { params: { range } });
  rememberRead('dashboard/admin', { range }, data.data);
  return data.data;
}
