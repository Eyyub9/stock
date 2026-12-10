import * as SecureStore from 'expo-secure-store';
import { getApiUrl } from '@/services/syncService';

const TOKEN_KEY = 'stock.accessToken';

export type ManagedUser = {
  id: string;
  username: string;
  role: 'admin' | 'manager' | 'staff';
  active: boolean;
  createdAt: string;
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  if (!token) throw new Error('Kullanıcı yönetimi için sunucu oturumu açın.');
  const response = await fetch((await getApiUrl()) + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.detail ?? `İstek başarısız (${response.status}).`);
  return body as T;
}

export const listManagedUsers = () => request<ManagedUser[]>('/api/admin/users');
export const createManagedUser = (username: string, password: string, role: 'manager' | 'staff') =>
  request<{ id: string }>('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, password, role }) });
export const setManagedUserActive = (id: string, active: boolean) =>
  request<{ id: string; active: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/active?active=${active}`, { method: 'PATCH' });
export const deleteManagedUser = (id: string) =>
  request<void>(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' });
