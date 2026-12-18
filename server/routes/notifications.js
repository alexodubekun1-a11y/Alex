import express from 'express';
import { get, run, all } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { fail, asInt } from '../lib/validate.js';

const router = express.Router();

function mapN(r) {
  return { id: r.id, type: r.type, title: r.title, body: r.body, link: r.link, read: !!r.read_at, createdAt: r.created_at };
}

router.get('/notifications', requireAuth, (req, res) => {
  const limit = Math.min(Math.max(asInt(req.query.limit ?? 50, { min: 1, max: 100 }), 1), 100);
  const rows = all('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', [req.user.id, limit]);
  const unread = get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]).c;
  res.json({ notifications: rows.map(mapN), unreadCount: unread });
});

router.get('/notifications/unread-count', requireAuth, (req, res) => {
  res.json({ unreadCount: get('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read_at IS NULL', [req.user.id]).c });
});

router.post('/notifications/:id/read', requireAuth, (req, res) => {
  run('UPDATE notifications SET read_at = COALESCE(read_at, datetime(''now'')) WHERE id = ? AND user_id = ?', [asInt(req.params.id, { min: 1 }), req.user.id]);
  res.json({ ok: true });
});

router.post('/notifications/read-all', requireAuth, (req, res) => {
  run("UPDATE notifications SET read_at = datetime('now') WHERE user_id = ? AND read_at IS NULL", [req.user.id]);
  res.json({ ok: true });
});

router.delete('/notifications/read', requireAuth, (req, res) => {
  run("DELETE FROM notifications WHERE user_id = ? AND read_at IS NOT NULL", [req.user.id]);
  res.json({ ok: true });
});

router.delete('/notifications/:id', requireAuth, (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'id', required: true });
  const row = get('SELECT id FROM notifications WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!row) fail(404, 'not_found', 'Notification not found.');
  run('DELETE FROM notifications WHERE id = ?', [id]);
  res.json({ ok: true });
});

export default router;
