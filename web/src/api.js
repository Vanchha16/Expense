const KEY = 'mt.accessCode';
const get = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
export const getCode = () => get(KEY);
export const setCode = (c) => { try { c ? localStorage.setItem(KEY, c) : localStorage.removeItem(KEY); } catch { /* ignore */ } };
const BASE = import.meta.env.VITE_API_URL || '';
// Preview build (npm run build:preview): no server; the API is answered inside the page.
export const PREVIEW = import.meta.env.VITE_PREVIEW === '1';
let accountToken = null;
export const setAccountToken = (token) => { accountToken = token; };
const bearer = () => `Bearer ${accountToken ?? getCode()}`;

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export async function api(method, path, body) {
  if (PREVIEW) {
    const { localApi } = await import('@local');
    try { return await localApi(method, path, body); } catch (e) { throw new ApiError(e.message, e.status || 500); }
  }
  let res;
  try {
    res = await fetch(BASE + '/api' + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: bearer() },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive: method === 'DELETE',
    });
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection.', 0);
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  return data;
}

/** Saves a text file, using claude.ai's downloads or clipboard when hosted there. */
export async function saveText(filename, text, { json = false } = {}) {
  if (PREVIEW && (!json || window.claude?.use)) {
    const { saveFile } = await import('@local');
    return saveFile(filename, text);
  }
  const blob = json
    ? new Blob([text], { type: 'application/json' })
    : new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return 'saved';
}

/** For non-JSON requests such as raw audio uploads and file downloads. */
export async function apiRaw(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(BASE + '/api' + path, { method, headers: { authorization: bearer(), ...headers }, body });
  } catch {
    throw new ApiError('Cannot reach the server. Check your connection.', 0);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  }
  return res;
}
