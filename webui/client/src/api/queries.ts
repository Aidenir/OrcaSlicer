import { useQuery } from '@tanstack/react-query';

import { api, unwrap } from './client';

/** The server's health, polled so the status bar notices when it goes away or comes back. */
export function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/health', { signal })),
    refetchInterval: 5000,
    retry: false,
  });
}
