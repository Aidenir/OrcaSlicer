import { useQuery } from '@tanstack/react-query';
import { api, unwrap } from './client';
import type { paths } from './schema.gen';

type Request = paths['/api/v1/extensions']['post']['requestBody']['content']['application/json'];
export type Capability = {
  name: string;
  kind: 'Page' | 'Script' | 'Texture' | 'PrinterAsset' | 'Pipeline';
  config: Record<string, unknown>;
  assets: string[];
};
export type Plugin = {
  id: string;
  name: string;
  version: string;
  source: string;
  enabled: boolean;
  capabilities: Capability[];
  digest: string;
  blocked: string[];
  permissions: string[];
  dependencies: string[];
  kinds: string[];
};
export type Subscription = { id: string; name: string; version: string };
export type Profile = Record<string, unknown> & { name: string };
export type ExtensionResult = {
  disabled?: boolean;
  error?: string;
  plugins?: Plugin[];
  review?: Plugin;
  ticket?: string;
  session?: string;
  subscriptions?: Subscription[];
  profiles?: Profile[];
  html?: string;
  messages?: unknown[];
  message?: string;
  status?: string;
  content?: string;
  data?: unknown;
};
export async function extension(body: Request, signal?: AbortSignal) {
  const result = (await unwrap(api.POST('/api/v1/extensions', { body, signal }))) as ExtensionResult;
  if (result.error) throw new Error(result.error);
  return result;
}
export function useExtensions() {
  return useQuery({
    queryKey: ['extensions'],
    queryFn: ({ signal }) => extension({ action: 'list' }, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
}
