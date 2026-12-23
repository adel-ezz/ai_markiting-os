import type { ResourceRecord } from '@amos/shared';
import { api } from '../../lib/api-client';

export const resourcesApi = (companyId: string, kind: string) => {
  const base = `/companies/${companyId}/resources/${kind}`;
  return {
    list: (status?: string) =>
      api.get<{ data: ResourceRecord[] }>(
        `${base}${status ? `?status=${encodeURIComponent(status)}` : ''}`,
      ),
    create: (body: { name: string; status?: string; data: Record<string, unknown> }) =>
      api.post<ResourceRecord>(base, body),
    update: (
      id: string,
      body: { name?: string; status?: string; data?: Record<string, unknown>; version: number },
    ) => api.patch<ResourceRecord>(`${base}/${id}`, body),
    remove: (id: string) => api.del(`${base}/${id}`),
    singleton: () => api.get<{ data: ResourceRecord | null }>(`${base}/singleton`),
    putSingleton: (body: { data: Record<string, unknown>; status?: string; version?: number }) =>
      api.put<ResourceRecord>(`${base}/singleton`, body),
  };
};
