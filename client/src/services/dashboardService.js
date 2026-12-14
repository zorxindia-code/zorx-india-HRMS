import { apiClient } from './apiClient.js';
import { readAndRemember } from './readCache.js';

// Remembered for instant re-display while the dashboard fetches fresh figures (memory only).
export async function getAdminDashboard(range = 'all') {
  const data = await readAndRemember('dashboard/admin', { range }, async () => (await apiClient.get('/dashboard/admin', { params: { range } })).data.data);
  return data;
}
