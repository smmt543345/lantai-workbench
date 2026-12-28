export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function parseResponse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = text;
  if (text) {
    try { data = JSON.parse(text); } catch { /* keep text */ }
  }
  if (!res.ok) {
    const msg = typeof data === 'object' && data !== null && 'error' in data
      ? String((data as { error: unknown }).error)
      : typeof data === 'string' && data ? data : `HTTP ${res.status}`;
    throw new ApiError(msg, res.status, data);
  }
  return data as T;
}

function qs(params?: Record<string, unknown>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    search.set(k, String(v));
  }
  const s = search.toString();
  return s ? `?${s}` : '';
}

export const api = {
  get: <T = unknown>(url: string) => fetch(url).then((r) => parseResponse<T>(r)),
  post: <T = unknown>(url: string, body?: unknown) => fetch(url, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => parseResponse<T>(r)),
  put: <T = unknown>(url: string, body?: unknown) => fetch(url, {
    method: 'PUT',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => parseResponse<T>(r)),
  patch: <T = unknown>(url: string, body?: unknown) => fetch(url, {
    method: 'PATCH',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => parseResponse<T>(r)),
  del: <T = unknown>(url: string) => fetch(url, { method: 'DELETE' }).then((r) => parseResponse<T>(r)),
  upload: <T = unknown>(url: string, formData: FormData) => fetch(url, { method: 'POST', body: formData }).then((r) => parseResponse<T>(r)),
  qs,
};

export function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
