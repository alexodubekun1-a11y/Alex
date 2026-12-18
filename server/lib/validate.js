// Input validation and small helpers shared by all routes.

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function fail(status, code, message, extra) { throw new ApiError(status, code, message, extra); }

export const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

export function asEmail(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s || s.length > 254 || !EMAIL_RE.test(s)) fail(422, 'invalid_email', 'Enter a valid email address.');
  return s;
}

export function asStr(v, { min = 0, max = 200, name = 'field', required = false } = {}) {
  const s = String(v ?? '').trim();
  if (required && !s) fail(422, 'invalid_' + name, `${name} is required.`);
  if (s.length < min) fail(422, 'invalid_' + name, `${name} must be at least ${min} characters.`);
  if (s.length > max) fail(422, 'invalid_' + name, `${name} must be under ${max} characters.`);
  return s;
}

export function passwordError(pw) {
  const s = String(pw ?? '');
  if (s.length < 8) return 'Password must be at least 8 characters.';
  if (s.length > 200) return 'Password is too long.';
  if (!/[A-Za-z]/.test(s) || !/[0-9]/.test(s)) return 'Password must include a letter and a number.';
  return null;
}

export function asPassword(v) {
  const err = passwordError(v);
  if (err) fail(422, 'weak_password', err);
  return String(v);
}

export function asUsername(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!/^[a-z0-9_.]{3,24}$/.test(s)) fail(422, 'invalid_username', 'Username must be 3–24 characters: letters, numbers, dot or underscore.');
  return s;
}

export function slugify(v, fallback = 'item') {
  const s = String(v ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return s || fallback;
}

export function asInt(v, { min = 0, max = Number.MAX_SAFE_INTEGER, name = 'id', required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) fail(422, 'invalid_' + name, `${name} is required.`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) fail(422, 'invalid_' + name, `Invalid ${name}.`);
  return n;
}

export function asEnum(v, allowed, name = 'value') {
  const s = String(v ?? '').trim();
  if (!allowed.includes(s)) fail(422, 'invalid_' + name, `${name} must be one of: ${allowed.join(', ')}.`);
  return s;
}

export function asUrl(v, { required = false } = {}) {
  const s = String(v ?? '').trim();
  if (!s) { if (required) fail(422, 'invalid_url', 'URL is required.'); return ''; }
  if (s.startsWith('/')) return s.slice(0, 500);
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('bad protocol');
    return u.toString().slice(0, 500);
  } catch {
    fail(422, 'invalid_url', 'Enter a valid URL.');
  }
}

export const bool = (v) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on';

export function parseJson(v, fallback = null) {
  if (!v) return fallback;
  try { return JSON.parse(v); } catch { return fallback; }
}
