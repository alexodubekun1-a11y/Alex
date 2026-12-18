import crypto from 'node:crypto';
import { get, run, nowISO } from '../db.js';
import { OWNER_EMAIL, SESSION_COOKIE, SESSION_DAYS } from '../config.js';
import { fail } from './validate.js';

// ---------------------------------------------------------------- passwords
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(String(password).normalize('NFKC'), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('hex')}$${dk.toString('hex')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const dk = crypto.scryptSync(String(password).normalize('NFKC'), Buffer.from(saltHex, 'hex'), 64, { N: Number(N), r: Number(r), p: Number(p) });
    const expected = Buffer.from(hashHex, 'hex');
    return expected.length === dk.length && crypto.timingSafeEqual(expected, dk);
  } catch {
    return false;
  }
}

export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// ---------------------------------------------------------------- cookies
export function parseCookies(req) {
  const out = {};
  const header = req.headers?.cookie || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k) continue;
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function cookieAttrs(req, maxAgeSec) {
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '').split(',')[0].trim();
  const secure = proto === 'https' || req.secure;
  return [`Path=/`, `HttpOnly`, `SameSite=Lax`, `Max-Age=${maxAgeSec}`, ...(secure ? ['Secure'] : [])].join('; ');
}

// ---------------------------------------------------------------- sessions
export function createSession(req, res, userId) {
  const token = randomToken(48);
  const exp = new Date(Date.now() + SESSION_DAYS * 86400_000);
  run('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent, ip) VALUES (?,?,?,?,?,?)', [
    sha256(token), userId, nowISO(), exp.toISOString(), String(req.headers['user-agent'] || '').slice(0, 200), String(req.ip || '').slice(0, 64),
  ]);
  res.append('Set-Cookie', `${SESSION_COOKIE}=${token}; ${cookieAttrs(req, SESSION_DAYS * 86400)}`);
  return token;
}

export function destroySession(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', [sha256(token)]);
  res.append('Set-Cookie', `${SESSION_COOKIE}=; ${cookieAttrs(req, 0)}`);
}

export function revokeAllSessions(userId) {
  run('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

// ---------------------------------------------------------------- user model
export function isOwnerEmail(email) {
  return String(email || '').trim().toLowerCase() === OWNER_EMAIL;
}

// Permanently lock the owner role once email ownership is proven.
export function syncOwnerRole(row) {
  if (!row) return row;
  if (isOwnerEmail(row.email) && row.email_verified) {
    if (row.role !== 'super_admin' || !row.verified) {
      const ts = nowISO();
      run("UPDATE users SET role = 'super_admin', verified = 1, verified_at = COALESCE(verified_at, ?), updated_at = ? WHERE id = ?", [ts, ts, row.id]);
      row.role = 'super_admin';
      row.verified = 1;
      row.verified_at = row.verified_at || ts;
    }
  } else if (row.role === 'super_admin') {
    // Someone who is not the verified owner can never hold super admin.
    run("UPDATE users SET role = 'user', updated_at = ? WHERE id = ?", [nowISO(), row.id]);
    row.role = 'user';
  }
  return row;
}

export function publicUser(row, { self = false } = {}) {
  if (!row) return null;
  const owner = isOwnerEmail(row.email) && !!row.email_verified;
  const isSuperAdmin = owner && row.role === 'super_admin';
  const badges = [];
  if (isSuperAdmin) {
    badges.push('owner', 'verified', 'admin');
  } else {
    if (row.verified) badges.push('verified');
    if (row.email_verified) badges.push('email_verified');
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name || row.username,
    email: self ? row.email : undefined,
    bio: row.bio || '',
    avatarUrl: row.avatar_url || null,
    role: isSuperAdmin ? 'super_admin' : 'user',
    isOwner: isSuperAdmin,
    isAdmin: isSuperAdmin,
    emailVerified: !!row.email_verified,
    verified: !!row.verified,
    verifiedAt: row.verified_at || null,
    badges,
    notifyEmail: !!row.notify_email,
    createdAt: row.created_at,
    ...(self ? { isActive: !!row.is_active, lastLoginAt: row.last_login_at || null } : {}),
  };
}

// Attaches req.user (raw row synced) and req.view (public user) when a session cookie is valid.
export function attachUser(req, _res, next) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return next();
  const hash = sha256(token);
  const session = get('SELECT * FROM sessions WHERE token_hash = ?', [hash]);
  if (!session) return next();
  if (new Date(session.expires_at).getTime() < Date.now()) {
    run('DELETE FROM sessions WHERE token_hash = ?', [hash]);
    return next();
  }
  let row = get('SELECT * FROM users WHERE id = ?', [session.user_id]);
  if (!row) return next();
  row = syncOwnerRole(row);
  if (!row.is_active) return next();
  req.user = row;
  req.view = publicUser(row, { self: true });
  req.sessionHash = hash;
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(new ApiErrorish(401, 'auth_required', 'Please log in to continue.'));
  next();
}

export function requireOwner(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.', code: 'auth_required' });
  // Backend-only authorization: verified owner email AND permanent super_admin role.
  const ok = isOwnerEmail(req.user.email) && req.user.email_verified && req.user.role === 'super_admin';
  if (!ok) return res.status(403).json({ error: 'The Admin Studio is restricted to the Official Owner.', code: 'owner_required' });
  next();
}

class ApiErrorish extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = {};
  }
}

// small in-memory rate limiter (per process) for sensitive endpoints
const buckets = new Map();
export function rateLimit(key, { max = 10, windowMs = 10 * 60_000 } = {}) {
  const now = Date.now();
  const arr = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    buckets.set(key, arr);
    fail(429, 'rate_limited', 'Too many attempts. Please wait a moment and try again.');
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) buckets.clear();
}
