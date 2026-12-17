import { queryClient } from './queryClient';
import createClient from 'openapi-fetch';

import type { paths } from './schema.gen';

/** Typed client of orca-server's REST API, generated from webui/protocol/openapi.yaml. */
export const api = createClient<paths>({ baseUrl: import.meta.env.BASE_URL.replace(/\/$/, '') });

// A browser tab selects its own preset workspace, independently of other windows.
let projectId: string | undefined;
export function setApiProject(id?: string) {
  projectId = id;
}
api.use({
  onResponse({ response, schemaPath }) {
    if (response.status === 401 && schemaPath !== '/api/v1/auth')
      void queryClient.invalidateQueries({ queryKey: ['access'] });
  },
  onRequest({ request, schemaPath }) {
    if (
      projectId &&
      (schemaPath.startsWith('/api/v1/presets') ||
        schemaPath.startsWith('/api/v1/printers/') ||
        schemaPath === '/api/v1/projects')
    )
      request.headers.set('X-Orca-Project', projectId);
  },
});

/** A failed API call: the HTTP status and, when the server sent one, its error code and body. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  /** The error body, which for some errors has more than the code and the message. */
  readonly body: unknown;

  constructor(status: number, code: string | undefined, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

interface FetchResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/** The data of a call, or an ApiError: the form TanStack Query's queryFn wants. */
export async function unwrap<T>(call: Promise<FetchResult<T>>): Promise<T> {
  const { data, error, response } = await call;
  if (response.ok && data !== undefined) return data;
  const body = (error ?? {}) as { error?: string; message?: string };
  throw new ApiError(response.status, body.error, body.message ?? `HTTP ${response.status}`, error);
}
