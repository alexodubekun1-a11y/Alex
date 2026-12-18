import express from 'express';
import { get, run, all } from '../db.js';
import { requireAuth, rateLimit } from '../lib/auth.js';
import { fail, asStr, asInt } from '../lib/validate.js';
import { limits } from '../config.js';
import { notify, audit } from '../lib/repo.js';
import { getSetting } from '../lib/repo.js';

const router = express.Router();
export const WISHLIST_STATUSES = ['pending', 'under_review', 'approved', 'added', 'rejected'];
export const WISHLIST_KINDS = ['song', 'artist', 'album'];

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 120);
}
function dedupeKey(kind, title, artistName) {
  return `${kind}|${norm(title)}|${norm(artistName || '')}`;
}

// ---------------------------------------------------------------- submit request
router.post('/wishlist', requireAuth, (req, res) => {
  if (getSetting('wishlist_enabled', true) === false) fail(403, 'closed', 'The MOOD Wishlist is temporarily paused by the administrator.');
  rateLimit(`wish:ip:${req.ip}`, { max: 20, windowMs: 60 * 60_000 });
  rateLimit(`wish:user:${req.user.id}`, { max: 6, windowMs: 15 * 60_000 });
  const kind = String(req.body?.kind || 'song').toLowerCase();
  if (!WISHLIST_KINDS.includes(kind)) fail(422, 'invalid_kind', 'Request type must be song, artist or album.');
  const title = asStr(req.body?.title, { min: 2, max: limits.wishTitle[1], name: 'title', required: true });
  const artistName = kind === 'artist' ? title : asStr(req.body?.artistName ?? '', { max: 120, name: 'artist name' });
  if (kind !== 'artist' && artistName.length < 2) fail(422, 'invalid_artist', 'Artist name is required for song and album requests.');
  const notes = asStr(req.body?.notes ?? '', { max: 500, name: 'notes' });
  const link = asStr(req.body?.link ?? '', { max: 300, name: 'link' });
  if (link && !/^https?:\/\//i.test(link)) fail(422, 'invalid_link', 'Reference link must start with http:// or https://');

  // Anti-spam: naive link/url stuffing and shouting
  if ((title.match(/https?:\/\//g) || []).length) fail(422, 'invalid_title', 'Keep links in the reference field, not the title.');
  if (/(.)\1{9,}/.test(notes + title)) fail(422, 'spam', 'That request looks like spam.');

  // Duplicate prevention: same person's open request, plus an existing catalogue match.
  const key = dedupeKey(kind, title, artistName);
  const openDup = get("SELECT * FROM wishlist_requests WHERE user_id = ? AND dedupe_key = ? AND status IN ('pending','under_review','approved','added')", [req.user.id, key]);
  if (openDup) {
    return res.status(409).json({
      error: 'You already requested this.', code: 'duplicate', existing: { id: openDup.id, status: openDup.status, createdAt: openDup.created_at },
    });
  }
  const anyOpen = get("SELECT id FROM wishlist_requests WHERE dedupe_key = ? AND status IN ('pending','under_review','approved')", [key]);
  if (kind === 'song') {
    const catalogueMatch = get('SELECT id, title FROM tracks WHERE published = 1 AND LOWER(title) = ?', [norm(title)]);
    if (catalogueMatch) {
      return res.status(409).json({ error: `“${catalogueMatch.title}” is already in the MOOD catalogue — search for it to play it.`, code: 'already_available', trackId: catalogueMatch.id });
    }
  }

  const ts = new Date().toISOString();
  const { lastId } = run(
    `INSERT INTO wishlist_requests (user_id, kind, title, artist_name, notes, link, dedupe_key, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'pending', ?, ?)`,
    [req.user.id, kind, title, artistName, notes, link, key, ts, ts],
  );
  notify(req.user.id, 'wishlist', 'Wishlist request received', `Your request for “${title}” is now pending review. We’ll notify you as its status changes.`, '/wishlist');
  const owner = get('SELECT id FROM users WHERE email = ?', [process.env.OWNER_EMAIL || 'alexodubekun1@gmail.com']);
  if (owner) notify(owner.id, 'admin', 'New MOOD Wishlist request', `${req.view.displayName} requested ${kind}: “${title}”${artistName ? ` by ${artistName}` : ''}.`, '/admin?tab=requests');
  audit(req.user, 'wishlist_create', `Requested ${kind}: ${title}${artistName ? ' — ' + artistName : ''}`);
  const row = get('SELECT * FROM wishlist_requests WHERE id = ?', [lastId]);
  res.status(201).json({ request: mapRequest(row), message: 'Request submitted! Track its status in MOOD Wishlist.' });
});

function mapRequest(r) {
  return {
    id: r.id, kind: r.kind, title: r.title, artistName: r.artist_name || '', notes: r.notes || '', link: r.link || '',
    status: r.status, adminNote: r.admin_note || '', createdAt: r.created_at, updatedAt: r.updated_at,
    user: r.username ? { id: r.user_id, username: r.username, displayName: r.display_name, avatarUrl: r.avatar_url } : undefined,
  };
}

router.get('/wishlist/mine', requireAuth, (req, res) => {
  const rows = all('SELECT * FROM wishlist_requests WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200', [req.user.id]);
  res.json({ requests: rows.map(mapRequest) });
});

router.get('/wishlist/popular', (req, res) => {
  const kind = req.query.kind && WISHLIST_KINDS.includes(String(req.query.kind)) ? String(req.query.kind) : null;
  const rows = all(
    `SELECT kind, title, artist_name, COUNT(*) AS requests,
            SUM(CASE WHEN status = 'added' THEN 1 ELSE 0 END) AS added
     FROM wishlist_requests ${kind ? 'WHERE kind = ?' : ''}
     GROUP BY kind, LOWER(title), LOWER(artist_name) ORDER BY requests DESC, MAX(created_at) DESC LIMIT 20`, kind ? [kind] : [],
  );
  res.json({ popular: rows.map((r) => ({ kind: r.kind, title: r.title, artistName: r.artist_name, requests: r.requests, added: r.added })) });
});

router.delete('/wishlist/:id', requireAuth, (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'request id', required: true });
  const row = get('SELECT * FROM wishlist_requests WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!row) fail(404, 'not_found', 'Request not found.');
  if (row.status === 'added' || row.status === 'approved') fail(409, 'locked', 'This request has already been approved and can no longer be withdrawn.');
  run('DELETE FROM wishlist_requests WHERE id = ?', [id]);
  res.json({ ok: true });
});

export default router;
