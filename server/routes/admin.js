import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { get, run, all, tx, nowISO } from '../db.js';
import { requireOwner, publicUser, revokeAllSessions } from '../lib/auth.js';
import { fail, asStr, asInt, asEnum, asUrl, bool } from '../lib/validate.js';
import { limits } from '../config.js';
import { saveImageBuffer, saveAudioBuffer, removeUploadByUrl } from '../lib/upload.js';
import { notify, audit, getSetting, setSetting, allSettings, uniqueSlug, createArtistRow, mapTrack, mapArtist, getTrackById } from '../lib/repo.js';
import { WISHLIST_STATUSES } from './wishlist.js';
import { mailStatus } from '../lib/email.js';
import { audiusStatus } from '../lib/audius.js';
import { UPLOAD_DIR, OWNER_EMAIL } from '../config.js';

const router = express.Router();
router.use(requireOwner); // Backend-only authorization: verified owner email + permanent super_admin role.

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: limits.audioMaxBytes, files: 3, fieldSize: 1024 * 1024 } });
const imgUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: limits.imageMaxBytes, files: 1 } });

// ---------------------------------------------------------------- helpers
function dirStats(dir) {
  let bytes = 0; let files = 0;
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else { files += 1; bytes += fs.statSync(full).size; }
    }
  };
  walk(dir);
  return { files, bytes };
}

function resolveArtist({ artistId, artistName }) {
  if (artistId) {
    const row = get('SELECT * FROM artists WHERE id = ?', [asInt(artistId, { min: 1, name: 'artist id' })]);
    if (!row) fail(404, 'artist_not_found', 'Selected artist does not exist.');
    return row.id;
  }
  const name = asStr(artistName, { min: 1, max: 100, name: 'artist name', required: true });
  const existing = get('SELECT * FROM artists WHERE LOWER(name) = LOWER(?)', [name]);
  if (existing) return existing.id;
  return createArtistRow({ name }).id;
}

function resolveAlbum({ albumId, albumTitle, artistId, genre = '' }) {
  if (albumId === '' || albumId === 'none' || albumId === null) return null;
  if (albumId !== undefined) {
    const row = get('SELECT * FROM albums WHERE id = ?', [asInt(albumId, { min: 1, name: 'album id' })]);
    if (!row) fail(404, 'album_not_found', 'Selected album does not exist.');
    return row.id;
  }
  const title = asStr(albumTitle ?? '', { max: 120, name: 'album title' });
  if (!title) return null;
  const existing = get('SELECT * FROM albums WHERE LOWER(title) = LOWER(?)', [title]);
  if (existing) return existing.id;
  const ts = nowISO();
  const { lastId } = run(
    "INSERT INTO albums (slug, title, artist_id, genre, source, created_at, updated_at) VALUES (?,?,?,?, 'local', ?, ?)",
    [uniqueSlug('albums', title), title, artistId || null, genre, ts, ts],
  );
  return lastId;
}

function adminTrackList({ where = '1=1', params = [], limit = 200 } = {}) {
  const rows = all(
    `SELECT t.*, ar.name AS artist_name, ar.slug AS artist_slug, ar.image_url AS artist_image, ar.audius_id AS artist_audius_id, ar.verified AS artist_verified,
            al.title AS album_title, al.slug AS album_slug, al.artwork_url AS album_artwork
     FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
     WHERE ${where} ORDER BY t.created_at DESC, t.id DESC LIMIT ?`, [...params, limit],
  );
  return rows.map((r) => ({ ...mapTrack(r), fileKey: r.file_key || null, uploadedBy: r.uploaded_by || null }));
}

// ---------------------------------------------------------------- overview
router.get('/overview', (req, res) => {
  const count = (sql, p = []) => get(sql, p).c;
  const uploadsUsage = dirStats(UPLOAD_DIR);
  const requests = {};
  for (const s of WISHLIST_STATUSES) requests[s] = count('SELECT COUNT(*) AS c FROM wishlist_requests WHERE status = ?', [s]);
  requests.total = Object.values(requests).reduce((a, b) => a + b, 0);

  const recentUsers = all('SELECT * FROM users ORDER BY created_at DESC, id DESC LIMIT 6').map((u) => ({
    ...publicUser(u, { self: true }),
    ownedByOwner: u.email === OWNER_EMAIL,
    tracksUploaded: count('SELECT COUNT(*) AS c FROM tracks WHERE uploaded_by = ?', [u.id]),
  }));
  const pendingVerifications = count("SELECT COUNT(*) AS c FROM verification_requests WHERE status = 'pending'");

  res.json({
    stats: {
      users: count('SELECT COUNT(*) AS c FROM users'),
      activeUsers: count('SELECT COUNT(*) AS c FROM users WHERE is_active = 1'),
      verifiedUsers: count('SELECT COUNT(*) AS c FROM users WHERE verified = 1'),
      emailVerifiedUsers: count('SELECT COUNT(*) AS c FROM users WHERE email_verified = 1'),
      tracks: count('SELECT COUNT(*) AS c FROM tracks'),
      publishedTracks: count('SELECT COUNT(*) AS c FROM tracks WHERE published = 1'),
      ownerUploads: count("SELECT COUNT(*) AS c FROM tracks WHERE source = 'upload'"),
      albums: count('SELECT COUNT(*) AS c FROM albums'),
      artists: count('SELECT COUNT(*) AS c FROM artists'),
      playlists: count('SELECT COUNT(*) AS c FROM playlists'),
      likes: count('SELECT COUNT(*) AS c FROM user_likes'),
      plays: count('SELECT COALESCE(SUM(plays), 0) AS c FROM tracks'),
      listens: count('SELECT COUNT(*) AS c FROM play_history'),
      listenedSeconds: count('SELECT COALESCE(SUM(listened_seconds), 0) AS c FROM play_history'),
      sessions: count('SELECT COUNT(*) AS c FROM sessions WHERE expires_at > ?', [nowISO()]),
      pendingVerifications,
      requests,
      uploads: uploadsUsage,
    },
    recentUsers,
    recentUploads: adminTrackList({ where: "t.source = 'upload'", limit: 8 }),
    recentAudit: all('SELECT * FROM audit_log ORDER BY id DESC LIMIT 15').map((a) => ({ id: a.id, actorEmail: a.actor_email, action: a.action, detail: a.detail, createdAt: a.created_at })),
    recentHistory: all('SELECT h.played_at AS playedAt, t.title, u.username FROM play_history h JOIN tracks t ON t.id = h.track_id JOIN users u ON u.id = h.user_id ORDER BY h.id DESC LIMIT 8'),
    mail: mailStatus(),
    audius: audiusStatus(),
    ownerEmail: OWNER_EMAIL,
  });
});

// ---------------------------------------------------------------- users
router.get('/users', (req, res) => {
  const q = asStr(req.query.q ?? '', { max: 100, name: 'search' });
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = all(
    `SELECT u.*, (SELECT COUNT(*) FROM user_likes l WHERE l.user_id = u.id) AS liked_count,
            (SELECT COUNT(*) FROM playlists p WHERE p.user_id = u.id) AS playlist_count,
            (SELECT COUNT(*) FROM play_history h WHERE h.user_id = u.id) AS listen_count,
            (SELECT COUNT(*) FROM wishlist_requests w WHERE w.user_id = u.id) AS request_count,
            (SELECT status FROM verification_requests v WHERE v.user_id = u.id) AS verification_status
     FROM users u WHERE u.email LIKE ? OR u.username LIKE ? OR u.display_name LIKE ? ORDER BY u.created_at DESC, u.id DESC LIMIT 200`, [like, like, like],
  );
  res.json({ users: rows.map((u) => ({ ...publicUser(u, { self: true }), counts: { liked: u.liked_count, playlists: u.playlist_count, listens: u.listen_count, requests: u.request_count }, verificationStatus: u.verification_status || null })) });
});

router.patch('/users/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'user id', required: true });
  const target = get('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) fail(404, 'not_found', 'User not found.');
  if (req.body?.role !== undefined) fail(403, 'role_forbidden', 'Roles cannot be changed through user editing. Only the verified Official Owner holds Super Admin.');
  const ownerTarget = target.email === OWNER_EMAIL;
  if (ownerTarget && (req.body?.isActive === false || req.body?.verified === false)) {
    fail(403, 'owner_protected', 'The Official Owner account can never be restricted, deactivated or unverified.');
  }
  const ts = nowISO();
  let message = 'Account updated.';
  if (req.body?.isActive !== undefined) {
    const active = bool(req.body.isActive);
    if (active !== !!target.is_active) {
      run('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', [active ? 1 : 0, ts, id]);
      if (!active) revokeAllSessions(id);
      notify(id, 'account', active ? 'Account restored' : 'Account suspended', active ? 'Your MOOD account has been restored by an administrator.' : 'Your MOOD account has been suspended by an administrator.', '/settings');
      audit(req.user, 'admin_user_restrict', `${active ? 'Reactivated' : 'Suspended'} ${target.username}`);
      message = active ? 'Account reactivated.' : 'Account suspended and sessions revoked.';
    }
  }
  if (req.body?.verified !== undefined && !ownerTarget) {
    const verified = bool(req.body.verified);
    if (verified !== !!target.verified) {
      run('UPDATE users SET verified = ?, verified_at = ?, updated_at = ? WHERE id = ?', [verified ? 1 : 0, verified ? ts : null, ts, id]);
      notify(id, 'verification', verified ? 'Verification approved' : 'Verification removed', verified ? 'Your profile now carries the MOOD verified badge.' : 'Your verified badge was removed by an administrator.', '/settings');
      audit(req.user, 'admin_verify_toggle', `${verified ? 'Granted' : 'Removed'} verified badge for ${target.username}`);
      message = verified ? 'Verified badge granted.' : 'Verified badge removed.';
    }
  }
  const fresh = get('SELECT * FROM users WHERE id = ?', [id]);
  res.json({ user: publicUser(fresh, { self: true }), message });
});

// ---------------------------------------------------------------- verification requests
router.get('/verifications', (req, res) => {
  const status = req.query.status ? asEnum(String(req.query.status), ['pending', 'approved', 'rejected', 'all'], 'status') : 'all';
  const where = status === 'all' ? '1=1' : 'v.status = ?';
  const rows = all(
    `SELECT v.*, u.username, u.display_name, u.email, u.avatar_url, u.verified AS user_verified, u.email_verified, u.created_at AS user_created_at
     FROM verification_requests v JOIN users u ON u.id = v.user_id WHERE ${where}
     ORDER BY CASE WHEN v.status = 'pending' THEN 0 ELSE 1 END, v.created_at DESC LIMIT 200`, status === 'all' ? [] : [status],
  );
  res.json({
    requests: rows.map((r) => ({
      id: r.id, status: r.status, statement: r.statement, links: r.links, reviewNote: r.review_note, createdAt: r.created_at, reviewedAt: r.reviewed_at,
      user: { id: r.user_id, username: r.username, displayName: r.display_name, email: r.email, avatarUrl: r.avatar_url, verified: !!r.user_verified, emailVerified: !!r.email_verified, createdAt: r.user_created_at },
    })),
  });
});

router.patch('/verifications/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'request id', required: true });
  const action = asEnum(req.body?.action, ['approve', 'reject'], 'action');
  const note = asStr(req.body?.note ?? '', { max: 400, name: 'note' });
  const row = get('SELECT * FROM verification_requests WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Verification request not found.');
  if (row.status !== 'pending') fail(409, 'already_reviewed', 'This request has already been reviewed.');
  const ts = nowISO();
  tx(() => {
    run('UPDATE verification_requests SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?', [action === 'approve' ? 'approved' : 'rejected', note, req.user.id, ts, id]);
    if (action === 'approve') {
      const target = get('SELECT * FROM users WHERE id = ?', [row.user_id]);
      if (target && target.email !== OWNER_EMAIL) run('UPDATE users SET verified = 1, verified_at = ?, updated_at = ? WHERE id = ?', [ts, ts, row.user_id]);
    }
  });
  if (action === 'approve') {
    notify(row.user_id, 'verification', 'Verification approved 🎉', `Your profile now carries the MOOD verified badge.${note ? ` Note: ${note}` : ''}`, '/profile');
    audit(req.user, 'admin_verification', `Approved verification for user #${row.user_id}`);
  } else {
    notify(row.user_id, 'verification', 'Verification not approved', `Your verification request was reviewed and not approved.${note ? ` Reason: ${note}` : ''}`, '/settings');
    audit(req.user, 'admin_verification', `Rejected verification for user #${row.user_id}`);
  }
  res.json({ ok: true, message: action === 'approve' ? 'Verification approved — badge granted.' : 'Verification request rejected.' });
});

// ---------------------------------------------------------------- wishlist requests
function adminRequestRow(r) {
  return {
    id: r.id, kind: r.kind, title: r.title, artistName: r.artist_name || '', notes: r.notes || '', link: r.link || '', status: r.status,
    adminNote: r.admin_note || '', createdAt: r.created_at, updatedAt: r.updated_at,
    user: r.username ? { id: r.user_id, username: r.username, displayName: r.display_name, email: r.email } : null,
  };
}

router.get('/requests', (req, res) => {
  const q = asStr(req.query.q ?? '', { max: 100, name: 'search' });
  const status = req.query.status ? asEnum(String(req.query.status), [...WISHLIST_STATUSES, 'all'], 'status') : 'all';
  const kind = req.query.kind ? asEnum(String(req.query.kind), ['song', 'artist', 'album', 'all'], 'kind') : 'all';
  const clauses = ['1=1']; const params = [];
  if (status !== 'all') { clauses.push('w.status = ?'); params.push(status); }
  if (kind !== 'all') { clauses.push('w.kind = ?'); params.push(kind); }
  if (q) {
    const like = `%${q.replace(/[%_]/g, '')}%`;
    clauses.push('(w.title LIKE ? OR w.artist_name LIKE ? OR w.notes LIKE ? OR u.username LIKE ? OR u.email LIKE ?)');
    params.push(like, like, like, like, like);
  }
  const rows = all(
    `SELECT w.*, u.username, u.display_name, u.email FROM wishlist_requests w JOIN users u ON u.id = w.user_id
     WHERE ${clauses.join(' AND ')} ORDER BY CASE w.status WHEN 'pending' THEN 0 WHEN 'under_review' THEN 1 WHEN 'approved' THEN 2 ELSE 3 END, w.created_at DESC, w.id DESC LIMIT 200`, params,
  );
  const counts = {};
  for (const r of all('SELECT status, COUNT(*) AS c FROM wishlist_requests GROUP BY status')) counts[r.status] = r.c;
  res.json({ requests: rows.map(adminRequestRow), counts });
});

router.patch('/requests/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'request id', required: true });
  const row = get('SELECT * FROM wishlist_requests WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Request not found.');
  const status = asEnum(req.body?.status, WISHLIST_STATUSES, 'status');
  const adminNote = req.body?.adminNote !== undefined ? asStr(req.body.adminNote, { max: 400, name: 'note' }) : row.admin_note;
  run('UPDATE wishlist_requests SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?', [status, adminNote || '', nowISO(), id]);
  const labels = { pending: 'Pending', under_review: 'Under Review', approved: 'Approved', added: 'Added to MOOD', rejected: 'Rejected' };
  notify(row.user_id, 'wishlist', `Wishlist update: ${labels[status]}`, `Your request “${row.title}” is now marked “${labels[status]}”.${adminNote ? ` Note: ${adminNote}` : ''}`, '/wishlist');
  audit(req.user, 'admin_wishlist_status', `Request #${id} (${row.title}) → ${status}`);
  res.json({ message: `Request marked as ${labels[status]}.`, status });
});

router.delete('/requests/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'request id', required: true });
  const row = get('SELECT * FROM wishlist_requests WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Request not found.');
  run('DELETE FROM wishlist_requests WHERE id = ?', [id]);
  audit(req.user, 'admin_wishlist_delete', `Deleted request #${id}: ${row.title}`);
  res.json({ ok: true, message: 'Request removed.' });
});

// ---------------------------------------------------------------- music: tracks
router.get('/tracks', (req, res) => {
  const q = asStr(req.query.q ?? '', { max: 100, name: 'search' });
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const rows = q
    ? adminTrackList({ where: 't.title LIKE ? OR ar.name LIKE ? OR al.title LIKE ? OR t.genre LIKE ?', params: [like, like, like, like], limit: 300 })
    : adminTrackList({ limit: 300 });
  res.json({ tracks: rows });
});

router.post('/tracks', (req, res, next) => {
  upload.fields([{ name: 'audio', maxCount: 1 }, { name: 'artwork', maxCount: 1 }])(req, res, (err) => {
    if (err) return next(err);
    try {
      const audioFile = req.files?.audio?.[0];
      if (!audioFile) fail(422, 'audio_required', 'Choose an audio file to upload.');
      const title = asStr(req.body?.title, { min: 1, max: limits.trackTitle[1], name: 'track title', required: true });
      const genre = asStr(req.body?.genre ?? '', { max: 60, name: 'genre' });
      const mood = asStr(req.body?.mood ?? '', { max: 60, name: 'mood' });
      const releaseDate = req.body?.releaseDate ? asStr(req.body.releaseDate, { max: 24, name: 'release date' }) : nowISO().slice(0, 10);
      const published = bool(req.body?.published);
      const featured = bool(req.body?.featured);
      const artistId = resolveArtist({ artistId: req.body?.artistId, artistName: req.body?.artistName });
      const albumId = resolveAlbum({ albumId: req.body?.albumId, albumTitle: req.body?.albumTitle, artistId, genre });
      const artworkUrl = asStr(req.body?.artworkUrl ?? '', { max: 500, name: 'artwork URL' });
      if (artworkUrl && !/^(https?:\/\/|\/media\/)/i.test(artworkUrl)) fail(422, 'invalid_artwork', 'Artwork URL must be an https link or a /media/ path.');

      const savedAudio = saveAudioBuffer(audioFile.buffer, path.extname(audioFile.originalname || '').replace('.', ''));
      let artwork = artworkUrl || null;
      let uploadedArtwork = null;
      if (req.files?.artwork?.[0]) {
        const savedImg = saveImageBuffer(req.files.artwork[0].buffer);
        artwork = savedImg.url; uploadedArtwork = savedImg.file;
      }
      let duration = savedAudio.duration;
      const hint = Number(req.body?.durationSeconds);
      if ((!duration || duration <= 1) && Number.isFinite(hint) && hint > 0) duration = Math.round(hint);

      const ts = nowISO();
      const { lastId } = run(
        `INSERT INTO tracks (slug, title, artist_id, album_id, duration, genre, mood, audio_url, artwork_url, source, file_key, published, featured, release_date, uploaded_by, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?, 'upload', ?, ?, ?, ?, ?, ?, ?)`,
        [uniqueSlug('tracks', title), title, artistId, albumId, duration || 0, genre, mood, savedAudio.url, artwork, savedAudio.file, published ? 1 : 0, featured ? 1 : 0, releaseDate, req.user.id, ts, ts],
      );
      audit(req.user, 'admin_upload_track', `Uploaded “${title}” (${(audioFile.size / 1024 / 1024).toFixed(1)} MB${published ? ', published' : ', draft'})`);
      const track = adminTrackList({ where: 't.id = ?', params: [lastId], limit: 1 })[0];
      res.status(201).json({ track, message: published ? `“${title}” uploaded and published.` : `“${title}” uploaded as a draft.` });
    } catch (e) { next(e); }
  });
});

router.patch('/tracks/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'track id', required: true });
  const row = get('SELECT * FROM tracks WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Track not found.');
  const b = req.body || {};
  const sets = []; const params = [];
  const push = (col, val) => { sets.push(`${col} = ?`); params.push(val); };
  if (b.title !== undefined) push('title', asStr(b.title, { min: 1, max: limits.trackTitle[1], name: 'track title', required: true }));
  if (b.genre !== undefined) push('genre', asStr(b.genre, { max: 60, name: 'genre' }));
  if (b.mood !== undefined) push('mood', asStr(b.mood, { max: 60, name: 'mood' }));
  if (b.releaseDate !== undefined) push('release_date', b.releaseDate ? asStr(b.releaseDate, { max: 24, name: 'release date' }) : null);
  if (b.published !== undefined) push('published', bool(b.published) ? 1 : 0);
  if (b.featured !== undefined) push('featured', bool(b.featured) ? 1 : 0);
  if (b.durationSeconds !== undefined) push('duration', Math.max(0, asInt(b.durationSeconds, { min: 0, max: 36000, name: 'duration' })));
  if (b.artworkUrl !== undefined) {
    const v = asStr(b.artworkUrl, { max: 500, name: 'artwork URL' });
    if (v && !/^(https?:\/\/|\/media\/)/i.test(v)) fail(422, 'invalid_artwork', 'Artwork URL must be an https link or a /media/ path.');
    if (row.artwork_url && row.artwork_url !== v) removeUploadByUrl(row.artwork_url);
    push('artwork_url', v || null);
  }
  if (b.artistName !== undefined || b.artistId !== undefined) {
    push('artist_id', resolveArtist({ artistId: b.artistId || undefined, artistName: b.artistName }));
  }
  if (b.albumTitle !== undefined || b.albumId !== undefined) {
    const artistId = b.artistId ? Number(b.artistId) : row.artist_id;
    const albumId = (b.albumId === '' || b.albumId === 'none' || b.albumId == null) && !b.albumTitle
      ? null
      : resolveAlbum({ albumId: b.albumId || undefined, albumTitle: b.albumTitle, artistId, genre: b.genre ?? row.genre });
    push('album_id', albumId);
  }
  if (!sets.length) return res.json({ track: getTrackById(id), message: 'Nothing to change.' });
  push('updated_at', nowISO());
  run(`UPDATE tracks SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  audit(req.user, 'admin_edit_track', `Edited track #${id} (${b.title || row.title})`);
  res.json({ track: getTrackById(id), message: 'Track updated.' });
});

router.post('/tracks/:id/artwork', (req, res, next) => {
  imgUpload.single('artwork')(req, res, (err) => {
    if (err) return next(err);
    try {
      const id = asInt(req.params.id, { min: 1, name: 'track id', required: true });
      const row = get('SELECT * FROM tracks WHERE id = ?', [id]);
      if (!row) fail(404, 'not_found', 'Track not found.');
      if (!req.file) fail(422, 'no_file', 'Choose an image to upload.');
      const saved = saveImageBuffer(req.file.buffer);
      if (row.artwork_url) removeUploadByUrl(row.artwork_url);
      run('UPDATE tracks SET artwork_url = ?, updated_at = ? WHERE id = ?', [saved.url, nowISO(), id]);
      res.json({ artworkUrl: saved.url, track: getTrackById(id), message: 'Artwork updated.' });
    } catch (e) { next(e); }
  });
});

router.delete('/tracks/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'track id', required: true });
  const row = get('SELECT * FROM tracks WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Track not found.');
  run('DELETE FROM tracks WHERE id = ?', [id]);
  if (row.source === 'upload') {
    removeUploadByUrl(row.audio_url);
    if (row.file_key && !row.file_key.startsWith(UPLOAD_DIR) ? false : row.file_key) { try { fs.unlinkSync(row.file_key); } catch { /* already gone */ } }
    removeUploadByUrl(row.artwork_url);
  }
  audit(req.user, 'admin_delete_track', `Deleted “${row.title}” (#${id})`);
  res.json({ ok: true, message: `“${row.title}” deleted.` });
});

// ---------------------------------------------------------------- music: artists
router.get('/artists', (req, res) => {
  const rows = all('SELECT ar.*, (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = ar.id) AS all_tracks, (SELECT COUNT(*) FROM user_follows f WHERE f.artist_id = ar.id) AS followers FROM artists ar ORDER BY ar.name ASC');
  res.json({ artists: rows.map((r) => ({ ...mapArtist(r, { followers: r.followers, trackCount: r.all_tracks }), allTracks: r.all_tracks })) });
});

router.post('/artists', (req, res, next) => {
  imgUpload.single('image')(req, res, (err) => {
    if (err) return next(err);
    try {
      const name = asStr(req.body?.name, { min: 1, max: 100, name: 'artist name', required: true });
      if (get('SELECT id FROM artists WHERE LOWER(name) = LOWER(?)', [name])) fail(409, 'duplicate', 'An artist with that name already exists.');
      const bio = asStr(req.body?.bio ?? '', { max: 600, name: 'bio' });
      const genre = asStr(req.body?.genre ?? '', { max: 60, name: 'genre' });
      let imageUrl = null;
      if (req.file) imageUrl = saveImageBuffer(req.file.buffer).url;
      const row = createArtistRow({ name, bio, genre, imageUrl });
      audit(req.user, 'admin_create_artist', `Created artist “${name}”`);
      res.status(201).json({ artist: mapArtist(row), message: `Artist “${name}” created.` });
    } catch (e) { next(e); }
  });
});

router.patch('/artists/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'artist id', required: true });
  const row = get('SELECT * FROM artists WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Artist not found.');
  const name = req.body?.name !== undefined ? asStr(req.body.name, { min: 1, max: 100, name: 'artist name', required: true }) : row.name;
  const bio = req.body?.bio !== undefined ? asStr(req.body.bio, { max: 600, name: 'bio' }) : row.bio;
  const genre = req.body?.genre !== undefined ? asStr(req.body.genre, { max: 60, name: 'genre' }) : row.genre;
  const verified = req.body?.verified !== undefined ? (bool(req.body.verified) ? 1 : 0) : row.verified;
  run('UPDATE artists SET name = ?, bio = ?, genre = ?, verified = ?, updated_at = ? WHERE id = ?', [name, bio, genre, verified, nowISO(), id]);
  audit(req.user, 'admin_edit_artist', `Edited artist “${name}”`);
  res.json({ artist: mapArtist(get('SELECT * FROM artists WHERE id = ?', [id])), message: 'Artist updated.' });
});

router.post('/artists/:id/image', (req, res, next) => {
  imgUpload.single('image')(req, res, (err) => {
    if (err) return next(err);
    try {
      const id = asInt(req.params.id, { min: 1, name: 'artist id', required: true });
      const row = get('SELECT * FROM artists WHERE id = ?', [id]);
      if (!row) fail(404, 'not_found', 'Artist not found.');
      if (!req.file) fail(422, 'no_file', 'Choose an image to upload.');
      const saved = saveImageBuffer(req.file.buffer);
      if (row.image_url) removeUploadByUrl(row.image_url);
      run('UPDATE artists SET image_url = ?, updated_at = ? WHERE id = ?', [saved.url, nowISO(), id]);
      res.json({ imageUrl: saved.url, message: 'Artist image updated.' });
    } catch (e) { next(e); }
  });
});

router.delete('/artists/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'artist id', required: true });
  const row = get('SELECT * FROM artists WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Artist not found.');
  const c = get('SELECT COUNT(*) AS c FROM tracks WHERE artist_id = ?', [id]).c;
  if (c > 0) fail(409, 'in_use', `“${row.name}” still has ${c} track(s). Reassign or delete those tracks first.`);
  run('DELETE FROM albums SET artist_id = NULL WHERE artist_id = ?'.replace('DELETE FROM albums SET', 'UPDATE albums SET'), [id]);
  run('DELETE FROM artists WHERE id = ?', [id]);
  if (row.image_url) removeUploadByUrl(row.image_url);
  audit(req.user, 'admin_delete_artist', `Deleted artist “${row.name}”`);
  res.json({ ok: true, message: `Artist “${row.name}” deleted.` });
});

// ---------------------------------------------------------------- music: albums
router.get('/albums', (req, res) => {
  const rows = all(
    `SELECT al.*, ar.name AS artist_name, ar.slug AS artist_slug, ar.image_url AS artist_image,
            (SELECT COUNT(*) FROM tracks t WHERE t.album_id = al.id) AS track_count,
            (SELECT COUNT(*) FROM tracks t WHERE t.album_id = al.id AND t.published = 1) AS published_count
     FROM albums al LEFT JOIN artists ar ON ar.id = al.artist_id ORDER BY al.created_at DESC, al.id DESC LIMIT 300`,
  );
  res.json({ albums: rows.map((r) => ({ id: r.id, title: r.title, artist: r.artist_id ? { id: r.artist_id, name: r.artist_name } : null, artworkUrl: r.artwork_url, releaseDate: r.release_date, genre: r.genre, description: r.description, trackCount: r.track_count, publishedCount: r.published_count, createdAt: r.created_at })) });
});

router.post('/albums', (req, res, next) => {
  imgUpload.single('artwork')(req, res, (err) => {
    if (err) return next(err);
    try {
      const title = asStr(req.body?.title, { min: 1, max: 120, name: 'album title', required: true });
      const artistId = resolveArtist({ artistId: req.body?.artistId, artistName: req.body?.artistName });
      const genre = asStr(req.body?.genre ?? '', { max: 60, name: 'genre' });
      const description = asStr(req.body?.description ?? '', { max: 400, name: 'description' });
      const releaseDate = req.body?.releaseDate ? asStr(req.body.releaseDate, { max: 24, name: 'release date' }) : null;
      let artworkUrl = null;
      if (req.file) artworkUrl = saveImageBuffer(req.file.buffer).url;
      const ts = nowISO();
      const { lastId } = run("INSERT INTO albums (slug, title, artist_id, artwork_url, release_date, genre, description, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'local', ?, ?)", [uniqueSlug('albums', title), title, artistId, artworkUrl, releaseDate, genre, description, ts, ts]);
      audit(req.user, 'admin_create_album', `Created album “${title}”`);
      res.status(201).json({ albumId: lastId, message: `Album “${title}” created.` });
    } catch (e) { next(e); }
  });
});

router.patch('/albums/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'album id', required: true });
  const row = get('SELECT * FROM albums WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Album not found.');
  const b = req.body || {};
  const title = b.title !== undefined ? asStr(b.title, { min: 1, max: 120, name: 'album title', required: true }) : row.title;
  const genre = b.genre !== undefined ? asStr(b.genre, { max: 60, name: 'genre' }) : row.genre;
  const description = b.description !== undefined ? asStr(b.description, { max: 400, name: 'description' }) : row.description;
  const releaseDate = b.releaseDate !== undefined ? (b.releaseDate ? asStr(b.releaseDate, { max: 24, name: 'release date' }) : null) : row.release_date;
  const artistId = b.artistId !== undefined ? (b.artistId ? asInt(b.artistId, { min: 1, name: 'artist id' }) : null) : row.artist_id;
  run('UPDATE albums SET title = ?, artist_id = ?, genre = ?, description = ?, release_date = ?, updated_at = ? WHERE id = ?', [title, artistId, genre, description, releaseDate, nowISO(), id]);
  audit(req.user, 'admin_edit_album', `Edited album “${title}”`);
  res.json({ message: 'Album updated.' });
});

router.post('/albums/:id/artwork', (req, res, next) => {
  imgUpload.single('artwork')(req, res, (err) => {
    if (err) return next(err);
    try {
      const id = asInt(req.params.id, { min: 1, name: 'album id', required: true });
      const row = get('SELECT * FROM albums WHERE id = ?', [id]);
      if (!row) fail(404, 'not_found', 'Album not found.');
      if (!req.file) fail(422, 'no_file', 'Choose an image to upload.');
      const saved = saveImageBuffer(req.file.buffer);
      if (row.artwork_url) removeUploadByUrl(row.artwork_url);
      run('UPDATE albums SET artwork_url = ?, updated_at = ? WHERE id = ?', [saved.url, nowISO(), id]);
      res.json({ artworkUrl: saved.url, message: 'Album artwork updated.' });
    } catch (e) { next(e); }
  });
});

router.delete('/albums/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'album id', required: true });
  const row = get('SELECT * FROM albums WHERE id = ?', [id]);
  if (!row) fail(404, 'not_found', 'Album not found.');
  const c = get('SELECT COUNT(*) AS c FROM tracks WHERE album_id = ?', [id]).c;
  if (c > 0) fail(409, 'in_use', `“${row.title}” still has ${c} track(s). Move or delete those tracks first.`);
  run('DELETE FROM albums WHERE id = ?', [id]);
  if (row.artwork_url) removeUploadByUrl(row.artwork_url);
  audit(req.user, 'admin_delete_album', `Deleted album “${row.title}”`);
  res.json({ ok: true, message: `Album “${row.title}” deleted.` });
});

// ---------------------------------------------------------------- platform settings & announcements
router.get('/settings', (req, res) => {
  res.json({
    settings: {
      signupEnabled: getSetting('signup_enabled', true) !== false,
      wishlistEnabled: getSetting('wishlist_enabled', true) !== false,
      verificationRequestsEnabled: getSetting('verification_requests_enabled', true) !== false,
      announcement: getSetting('announcement', { text: '', active: false }),
    },
    mail: mailStatus(),
    audius: audiusStatus(),
    ownerEmail: OWNER_EMAIL,
  });
});

router.patch('/settings', (req, res) => {
  const b = req.body || {};
  if (b.signupEnabled !== undefined) setSetting('signup_enabled', bool(b.signupEnabled));
  if (b.wishlistEnabled !== undefined) setSetting('wishlist_enabled', bool(b.wishlistEnabled));
  if (b.verificationRequestsEnabled !== undefined) setSetting('verification_requests_enabled', bool(b.verificationRequestsEnabled));
  if (b.announcementText !== undefined || b.announcementActive !== undefined) {
    const prev = getSetting('announcement', { text: '', active: false });
    const text = b.announcementText !== undefined ? asStr(b.announcementText, { max: 300, name: 'announcement' }) : prev.text;
    const active = b.announcementActive !== undefined ? bool(b.announcementActive) : !!prev.active;
    setSetting('announcement', { text, active: active && !!text });
  }
  audit(req.user, 'admin_settings', 'Updated platform settings');
  res.json({ message: 'Platform settings saved.' });
});

router.post('/announcement', (req, res) => {
  const title = asStr(req.body?.title, { min: 2, max: 120, name: 'title', required: true });
  const body = asStr(req.body?.body, { min: 2, max: 600, name: 'message', required: true });
  const link = asStr(req.body?.link ?? '', { max: 200, name: 'link' });
  const users = all('SELECT id FROM users WHERE is_active = 1');
  tx(() => {
    for (const u of users) notify(u.id, 'announcement', title, body, link);
  });
  audit(req.user, 'admin_announce', `Sent announcement “${title}” to ${users.length} users`);
  res.json({ message: `Announcement sent to ${users.length} account(s).`, recipients: users.length });
});

// ---------------------------------------------------------------- mail outbox / diagnostics
router.get('/mail', (req, res) => {
  const rows = all('SELECT id, to_email, user_id, kind, subject, status, provider, error, link, created_at FROM email_outbox ORDER BY id DESC LIMIT 60');
  res.json({
    mail: mailStatus(),
    messages: rows.map((r) => ({
      id: r.id, to: r.to_email, userId: r.user_id, kind: r.kind, subject: r.subject, status: r.status, provider: r.provider, error: r.error,
      // When delivery failed or mail is unconfigured, the owner can retrieve the link to help the user.
      link: r.status === 'sent' ? null : r.link || null, createdAt: r.created_at,
    })),
  });
});

router.get('/mail/:id', (req, res) => {
  const row = get('SELECT * FROM email_outbox WHERE id = ?', [asInt(req.params.id, { min: 1, name: 'mail id', required: true })]);
  if (!row) fail(404, 'not_found', 'Message not found.');
  res.json({ message: { id: row.id, to: row.to_email, kind: row.kind, subject: row.subject, status: row.status, provider: row.provider, error: row.error, link: row.link, html: row.html, text: row.text, createdAt: row.created_at } });
});

// ---------------------------------------------------------------- uploads monitor
router.get('/uploads', (req, res) => {
  res.json({
    usage: dirStats(UPLOAD_DIR),
    tracks: adminTrackList({ where: "t.source = 'upload'", limit: 100 }),
  });
});

export default router;
