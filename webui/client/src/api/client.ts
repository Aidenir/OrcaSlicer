import createClient from 'openapi-fetch';

import type { paths } from './schema.gen';

/** Typed client of orca-server's REST API, generated from webui/protocol/openapi.yaml. */
export const api = createClient<paths>({ baseUrl: import.meta.env.BASE_URL.replace(/\/$/, '') });

/** A failed API call: the HTTP status and, when the server sent one, its error code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, code: string | undefined, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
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
  throw new ApiError(response.status, body.error, body.message ?? `HTTP ${response.status}`);
}
