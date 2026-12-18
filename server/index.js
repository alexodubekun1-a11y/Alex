import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { ROOT, PORT, HOST, UPLOAD_DIR, PUBLIC_DIR, DIST_DIR, IS_PROD } from './config.js';
import { flush, DB_FILE } from './db.js';
import { attachUser } from './lib/auth.js';
import { ApiError } from './lib/validate.js';
import { mailStatus } from './lib/email.js';
import { audiusStatus } from './lib/audius.js';
import { seedCatalog } from './seed.js';
import authRoutes from './routes/auth.js';
import catalogRoutes from './routes/catalog.js';
import libraryRoutes from './routes/library.js';
import wishlistRoutes from './routes/wishlist.js';
import notificationRoutes from './routes/notifications.js';
import adminRoutes from './routes/admin.js';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const seedInfo = seedCatalog();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(attachUser);

app.get('/healthz', (req, res) => {
  res.json({ ok: true, app: 'MOOD', db: DB_FILE, seeded: seedInfo.seeded || 0, mail: mailStatus().configured, audius: audiusStatus().mode });
});

// API
app.use('/api/auth', authRoutes);
app.use('/api', libraryRoutes);
app.use('/api', notificationRoutes);
app.use('/api', wishlistRoutes);
app.use('/api', catalogRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.', code: 'not_found' }));

// Media: generated catalogue (public/) and owner uploads (uploads/) with Range support.
app.use('/media/uploads', express.static(UPLOAD_DIR, { maxAge: '1h', fallthrough: false, acceptRanges: true }));
app.use('/media', express.static(path.join(PUBLIC_DIR, 'media'), { maxAge: '1d', fallthrough: true, acceptRanges: true }));

// Built client (production)
if (fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR, { index: false, maxAge: '1h' }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/') || req.path.startsWith('/media/')) return next();
    if (path.extname(req.path)) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// Error handler
app.use((err, req, res, _next) => {
  if (err instanceof ApiError) {
    return res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
  }
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large. Audio limit is 150 MB and images 6 MB.' : `Upload error: ${err.message}`;
    return res.status(413).json({ error: msg, code: 'upload_error' });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body.', code: 'bad_json' });
  if (err?.status === 404 || err?.statusCode === 404) return res.status(404).json({ error: 'Not found.', code: 'not_found' });
  console.error('[error]', req.method, req.path, err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Something went wrong on our side. Please try again.', code: 'server_error' });
});

const server = app.listen(PORT, HOST, () => {
  console.log(`[MOOD] listening on http://${HOST}:${PORT} | prod=${IS_PROD} | seed=${JSON.stringify(seedInfo)} | mail=${mailStatus().configured ? mailStatus().provider : 'not configured'} | audius=${audiusStatus().mode}`);
});

function shutdown() {
  try { flush(); } catch { /* ignore */ }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export default app;
