import { api, unwrap } from '../api/client';
import type { operations } from '../api/schema.gen';
import { useQuery } from '@tanstack/react-query';
export type RecordEntry =
  operations['listPrinterJobs']['responses'][200]['content']['application/json'][number];
export type MappingCheck = operations['checkBambuMapping']['responses'][200]['content']['application/json'];
type Request = operations['managePrinterJobs']['requestBody']['content']['application/json'];
export function imageUrl(id: string, key: string, kind = 'plate') {
  return (
    import.meta.env.BASE_URL +
    'api/v1/bambu/printers/' +
    encodeURIComponent(id) +
    '/library/' +
    encodeURIComponent(key) +
    '/' +
    kind
  );
}
export function useLibrary(id: string) {
  return useQuery({
    queryKey: ['print-library', id],
    queryFn: ({ signal }) =>
      unwrap(api.GET('/api/v1/bambu/printers/{id}/library', { params: { path: { id } }, signal })),
    retry: false,
    refetchInterval: 5000,
  });
}
export async function library<T = unknown>(id: string, body: Request): Promise<T> {
  const response = await fetch(
    import.meta.env.BASE_URL + 'api/v1/bambu/printers/' + encodeURIComponent(id) + '/library',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.message ?? 'Unable to update print jobs.');
  if (response.status !== 202) return data;
  for (;;) {
    const job = await unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: data.job } } }));
    if (job.state === 'done') return job.result as T;
    if (job.state !== 'running') throw new Error(String(job.error ?? 'Print job cancelled.'));
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
