// Tiny fetch wrapper around the MOOD backend. Sessions are httpOnly cookies (same-origin).
export class ApiError extends Error {
  constructor(message, status, code, data) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || null;
    this.data = data || null;
  }
}

export async function api(path, { method = 'GET', body, signal, form } = {}) {
  const opts = { method, credentials: 'same-origin', signal, headers: { Accept: 'application/json' } };
  if (form) {
    opts.body = form;
  } else if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch('/api' + path, opts);
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError('Could not reach the MOOD server. Check your connection and try again.', 0, 'network');
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text.slice(0, 300) };
    }
  }
  if (!res.ok) {
    throw new ApiError(data?.error || `Request failed (${res.status}).`, res.status, data?.code, data);
  }
  return data;
}

export const apiGet = (path, opts) => api(path, { ...opts, method: 'GET' });
export const apiPost = (path, body, opts) => api(path, { ...opts, method: 'POST', body });
export const apiPut = (path, body, opts) => api(path, { ...opts, method: 'PUT', body });
export const apiPatch = (path, body, opts) => api(path, { ...opts, method: 'PATCH', body });
export const apiDel = (path, opts) => api(path, { ...opts, method: 'DELETE' });
