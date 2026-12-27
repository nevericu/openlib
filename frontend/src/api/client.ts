export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!(init.body instanceof FormData) && init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });
  if (!resp.ok) {
    let msg = `请求失败 (${resp.status})`;
    try {
      const data = await resp.json();
      msg = data.detail || data.message || msg;
    } catch {
      const t = await resp.text();
      if (t) msg = t.slice(0, 200);
    }
    throw new ApiError(resp.status, msg);
  }
  return resp.json() as Promise<T>;
}

export const api = {
  get: <T>(url: string) => request<T>(url, { method: 'GET' }),
  post: <T>(url: string, body?: unknown) =>
    request<T>(url, {
      method: 'POST',
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
    }),
  put: <T>(url: string, body?: unknown) =>
    request<T>(url, {
      method: 'PUT',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  delete: <T>(url: string) => request<T>(url, { method: 'DELETE' }),
};

export interface SSEHandlers {
  onEvent: (event: string, data: any) => void;
  onError?: (err: Error) => void;
  signal?: AbortSignal;
}

export async function consumeSSE(url: string, init: RequestInit, handlers: SSEHandlers): Promise<void> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
    signal: handlers.signal,
  });
  if (!resp.ok || !resp.body) {
    let msg = `流式请求失败 (${resp.status})`;
    try {
      const d = await resp.json();
      msg = d.detail || msg;
    } catch {
      // ignore
    }
    const err = new ApiError(resp.status, msg);
    handlers.onError?.(err);
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';
      for (const rawBlock of parts) {
        let evName = 'message';
        const dataLines: string[] = [];
        for (const line of rawBlock.split('\n')) {
          if (line.startsWith('event:')) {
            evName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length > 0) {
          try {
            handlers.onEvent(evName, JSON.parse(dataLines.join('\n')));
          } catch {
            handlers.onEvent(evName, dataLines.join('\n'));
          }
        }
      }
    }
  } catch (err: any) {
    if (err?.name !== 'AbortError') {
      handlers.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
