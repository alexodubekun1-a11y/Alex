import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const abs = (p, fallback) => (process.env[p] ? path.resolve(process.env[p]) : fallback);

export const DATA_DIR = abs('DATA_DIR', path.join(ROOT, 'data'));
export const UPLOAD_DIR = abs('UPLOAD_DIR', path.join(ROOT, 'uploads'));
export const PUBLIC_DIR = abs('PUBLIC_DIR', path.join(ROOT, 'public'));
export const DIST_DIR = path.join(ROOT, 'dist');
export const PORT = Number(process.env.PORT || 3000);
export const HOST = '0.0.0.0';
export const NODE_ENV = process.env.NODE_ENV || 'development';
export const IS_PROD = NODE_ENV === 'production';

// The permanent Official Owner / Super Admin. Backend is the single source of truth.
export const OWNER_EMAIL = (process.env.OWNER_EMAIL || 'alexodubekun1@gmail.com').trim().toLowerCase();
export const OWNER_NAME = 'Official Owner';

export const SESSION_DAYS = 30;
export const SESSION_COOKIE = 'mood_sid';
export const VERIFY_TTL_HOURS = 24;
export const RESET_TTL_MINUTES = 60;

// Audius integration (secret stays on the server, sent as x-api-key)
export const AUDIUS_API_KEY = (process.env.AUDIUS_API_KEY || '').trim();
export const AUDIUS_APP_NAME = (process.env.AUDIUS_APP_NAME || 'MOOD').trim();
export const AUDIUS_API_BASE = (process.env.AUDIUS_API_BASE || 'https://api.audius.co').replace(/\/$/, '');

export const MAIL = {
  host: (process.env.SMTP_HOST || '').trim(),
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_SECURE === 'true' || Number(process.env.SMTP_PORT) === 465,
  user: (process.env.SMTP_USER || '').trim(),
  pass: process.env.SMTP_PASS || '',
  from: (process.env.MAIL_FROM || 'MOOD <no-reply@mood.local>').trim(),
  resendKey: (process.env.RESEND_API_KEY || '').trim(),
};
export const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');

export const limits = {
  username: [3, 24],
  displayName: [1, 48],
  bio: [0, 280],
  playlistTitle: [1, 80],
  playlistDesc: [0, 300],
  trackTitle: [1, 120],
  audioMaxBytes: 150 * 1024 * 1024,
  imageMaxBytes: 6 * 1024 * 1024,
};
