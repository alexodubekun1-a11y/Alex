import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { get, run, all } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { fail, asInt, asStr, parseJson } from '../lib/validate.js';
import {
  getTrackById, listTracks, tracksByIds, getArtistById, mapArtist, getAlbumById, listAlbums, mapAlbum,
  decorateTracksWithUser, ensureAudiusTrack, getSetting, allSettings,
} from '../lib/repo.js';
import * as audius from '../lib/audius.js';
import { mailStatus } from '../lib/email.js';
import { UPLOAD_DIR } from '../config.js';

const router = express.Router();

// ---------------------------------------------------------------- meta
router.get('/meta', (req, res) => {
  const ms = mailStatus();
  res.json({
    appName: 'MOOD',
    theme: 'golden-hour',
    settings: {
      announcement: getSetting('announcement', null),
      signupEnabled: getSetting('signup_enabled', true) !== false,
      verificationRequestsEnabled: getSetting('verification_requests_enabled', true) !== false,
    },
    mail: { configured: ms.configured, provider: ms.provider },
    audius: audius.audiusStatus(),
  });
});

// ---------------------------------------------------------------- home discovery
router.get('/home', (req, res) => {
  const uid = req.user?.id || null;
  const base = "t.published = 1";
  const trending = listTracks({ where: base, order: 't.plays DESC', limit: 12 });
  const newReleases = listTracks({ where: base, order: 't.release_date DESC, t.id DESC', limit: 10 });
  const popular = listTracks({ where: base, order: 't.likes_count DESC, t.plays DESC', limit: 10 });
  const featured = listTracks({ where: `${base} AND t.featured = 1`, order: 't.plays DESC', limit: 8 });

  // Recommendations: derived from the user's likes/history genres, falling back to featured + popular
  let recommended = [];
  if (uid) {
    const genreRows = all(
      `SELECT t.genre AS genre, COUNT(*) AS c FROM (
         SELECT track_id FROM user_likes WHERE user_id = ? UNION ALL SELECT track_id FROM play_history WHERE user_id = ?
       ) src JOIN tracks t ON t.id = src.track_id WHERE t.genre <> '' GROUP BY t.genre ORDER BY c DESC LIMIT 4`, [uid, uid],
    );
    const genres = genreRows.map((g) => g.genre);
    if (genres.length) {
      const marks = genres.map(() => '?').join(',');
      const seen = new Set([...trending, ...featured].slice(0, 14).map((t) => t.id));
      recommended = listTracks({ where: `${base} AND t.genre IN (${marks})`, params: genres, order: 't.plays DESC', limit: 24 })
        .filter((t) => !seen.has(t.id)).slice(0, 10);
    }
  }
  if (recommended.length < 6) {
    const exclude = new Set([...recommended, ...featured].map((t) => t.id));
    const fill = listTracks({ where: base, order: 't.featured DESC, RANDOM()', limit: 20 }).filter((t) => !exclude.has(t.id));
    recommended = [...recommended, ...fill].slice(0, 10);
  }

  const popularArtists = all(
    `SELECT ar.*, (SELECT COUNT(*) FROM user_follows f WHERE f.artist_id = ar.id) AS followers,
            (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = ar.id AND t.published = 1) AS track_count
     FROM artists ar WHERE track_count > 0 ORDER BY followers DESC, track_count DESC, ar.id ASC LIMIT 10`,
  ).map((r) => mapArtist(r, { followers: r.followers, trackCount: r.track_count }));

  const featuredAlbums = listAlbums({ where: '1=1', order: '(SELECT COUNT(*) FROM tracks t WHERE t.album_id = al.id AND t.published = 1) DESC, al.id DESC', limit: 8 })
    .filter((a) => a.trackCount > 0);

  const categories = all("SELECT genre AS name, COUNT(*) AS count FROM tracks WHERE published = 1 AND genre <> '' GROUP BY genre ORDER BY count DESC, name ASC").map((r) => ({ name: r.name, count: r.count }));

  const recentlyPlayed = uid ? all(
    `SELECT t.id AS tid, MAX(h.played_at) AS at, SUM(h.listened_seconds) AS listened FROM play_history h JOIN tracks t ON t.id = h.track_id
     WHERE h.user_id = ? AND t.published = 1 GROUP BY t.id ORDER BY at DESC LIMIT 10`, [uid],
  ).map((r) => ({ tid: r.tid, at: r.at })) : [];
  const recentTracks = decorateTracksWithUser(uid, tracksByIds(recentlyPlayed.map((r) => r.tid)));

  res.json({
    trending: decorateTracksWithUser(uid, trending),
    popular: decorateTracksWithUser(uid, popular),
    newReleases: decorateTracksWithUser(uid, newReleases),
    recommended: decorateTracksWithUser(uid, recommended),
    featured: decorateTracksWithUser(uid, featured),
    popularArtists,
    featuredAlbums,
    categories,
    recentlyPlayed: recentTracks,
    audius: audius.audiusStatus(),
  });
});

// ---------------------------------------------------------------- streaming (local uploads handled by express static; this enforces published state)
router.get('/tracks/:id/stream', (req, res, next) => {
  const id = asInt(req.params.id, { min: 1, name: 'track id', required: true });
  const row = get('SELECT * FROM tracks WHERE id = ?', [id]);
  if (!row) return next();
  if (!row.published && !(req.user && req.user.isOwner)) return res.status(403).json({ error: 'Track is not published.' });
  if (row.source === 'audius' && row.audius_id) return next(); // handled by /api/audius/stream
  // local file under /media — serve with Range via express.static fallback
  next('route');
});

// ---------------------------------------------------------------- track detail
router.get('/tracks/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'track id', required: true });
  const track = getTrackById(id);
  if (!track) fail(404, 'not_found', 'Track not found.');
  if (!track.published && !(req.user && req.user.isOwner)) fail(404, 'not_found', 'Track not found.');
  const [decorated] = decorateTracksWithUser(req.user?.id, [track]);
  const related = listTracks({ where: 't.published = 1 AND t.id <> ? AND (t.genre = ? OR t.artist_id = ?)', params: [id, track.genre, track.artist?.id || 0], limit: 8 });
  res.json({ track: decorated, related: decorateTracksWithUser(req.user?.id, related) });
});

// ---------------------------------------------------------------- artists
router.get('/artists/:key', async (req, res) => {
  const key = String(req.params.key || '');
  const uid = req.user?.id || null;
  if (key.startsWith('audius:')) {
    const aid = key.slice(7);
    const [artist, tracks] = await Promise.all([audius.getArtist(aid), audius.getArtistTracks(aid, 20)]);
    if (!artist) fail(404, 'not_found', 'Artist not found on Audius.');
    const localRow = get('SELECT id FROM artists WHERE audius_id = ?', [aid]);
    const following = localRow && uid ? !!get('SELECT 1 AS x FROM user_follows WHERE user_id = ? AND artist_id = ?', [uid, localRow.id]) : false;
    return res.json({ artist, tracks, albums: [], following, localArtistId: localRow?.id || null, source: 'audius' });
  }
  const id = asInt(key, { min: 1, name: 'artist id', required: true });
  const artist = getArtistById(id);
  if (!artist) fail(404, 'not_found', 'Artist not found.');
  const tracks = decorateTracksWithUser(uid, listTracks({ where: 't.artist_id = ? AND t.published = 1', params: [id], order: 't.plays DESC', limit: 40 }));
  const albums = listAlbums({ where: 'al.artist_id = ?', params: [id], limit: 20 }).filter((a) => a.trackCount > 0 || a.artworkUrl);
  const following = uid ? !!get('SELECT 1 AS x FROM user_follows WHERE user_id = ? AND artist_id = ?', [uid, id]) : false;
  res.json({ artist, tracks, albums, following, localArtistId: id, source: artist.source });
});

// ---------------------------------------------------------------- albums
router.get('/albums/:id', (req, res) => {
  const id = asInt(req.params.id, { min: 1, name: 'album id', required: true });
  const album = getAlbumById(id);
  if (!album) fail(404, 'not_found', 'Album not found.');
  const tracks = decorateTracksWithUser(req.user?.id, listTracks({ where: 't.album_id = ? AND t.published = 1', params: [id], order: 't.id ASC', limit: 60 }));
  const saved = req.user ? !!get('SELECT 1 AS x FROM user_saved_albums WHERE user_id = ? AND album_id = ?', [req.user.id, id]) : false;
  res.json({ album, tracks, saved });
});

// ---------------------------------------------------------------- search (local + Audius)
router.get('/search', async (req, res) => {
  const q = asStr(req.query.q ?? '', { max: 100, name: 'query' });
  const uid = req.user?.id || null;
  if (!q) return res.json({ query: '', local: { tracks: [], artists: [], albums: [] }, audius: { ...audius.audiusStatus(), tracks: [], artists: [], albums: [], error: null } });
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const localTracks = decorateTracksWithUser(uid, listTracks({ where: "t.published = 1 AND (t.title LIKE ? OR ar.name LIKE ? OR t.genre LIKE ? OR al.title LIKE ?)", params: [like, like, like, like], order: 't.plays DESC', limit: 20 }));
  const localArtists = all(
    `SELECT ar.*, (SELECT COUNT(*) FROM user_follows f WHERE f.artist_id = ar.id) AS followers,
            (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = ar.id AND t.published = 1) AS track_count
     FROM artists ar WHERE ar.name LIKE ? OR ar.genre LIKE ? LIMIT 12`, [like, like],
  ).map((r) => mapArtist(r, { followers: r.followers, trackCount: r.track_count }));
  const localAlbums = listAlbums({ where: 'al.title LIKE ? OR al.genre LIKE ? OR ar.name LIKE ?', params: [like, like, like], limit: 12 });

  const out = { query: q, local: { tracks: localTracks, artists: localArtists, albums: localAlbums }, audius: { ...audius.audiusStatus(), tracks: [], artists: [], albums: [], error: null } };
  try {
    const [tracks, artists, albums] = await Promise.all([
      audius.searchTracks(q, 20).catch((e) => { out.audius.error = e.message; return []; }),
      audius.searchArtists(q, 10).catch(() => []),
      audius.searchAlbums(q, 10).catch(() => []),
    ]);
    out.audius.tracks = tracks;
    out.audius.artists = artists;
    out.audius.albums = albums;
    out.audius.live = !out.audius.error;
  } catch (e) {
    out.audius.error = e.message;
  }
  res.json(out);
});

// ---------------------------------------------------------------- Audius endpoints
router.get('/audius/status', (req, res) => res.json(audius.audiusStatus()));

router.get('/audius/trending', async (req, res) => {
  const time = ['week', 'month', 'allTime'].includes(String(req.query.time)) ? String(req.query.time) : 'week';
  const tracks = await audius.trendingTracks({ time, genre: String(req.query.genre || ''), limit: 25 });
  res.json({ tracks, status: audius.audiusStatus() });
});

router.get('/audius/search', async (req, res) => {
  const q = asStr(req.query.q ?? '', { max: 100, name: 'query' });
  const [tracks, artists, albums] = await Promise.all([audius.searchTracks(q, 25), audius.searchArtists(q, 12), audius.searchAlbums(q, 12)]);
  res.json({ tracks, artists, albums, status: audius.audiusStatus() });
});

router.post('/audius/import', requireAuth, async (req, res) => {
  const audiusId = asStr(req.body?.audiusId, { min: 1, max: 64, name: 'audiusId', required: true });
  let at = req.body?.track && typeof req.body.track === 'object' ? req.body.track : null;
  if (!at) at = await audius.getTrack(audiusId);
  if (!at) fail(404, 'not_found', 'Track not found on Audius.');
  const track = { ...at, audiusId: at.audiusId || audiusId, audioUrl: `/api/audius/stream/${at.audiusId || audiusId}` };
  const id = ensureAudiusTrack(track);
  res.status(201).json({ track: getTrackById(id) });
});

router.get('/audius/stream/:audiusId', async (req, res) => {
  const id = String(req.params.audiusId || '').trim();
  if (!id) fail(422, 'invalid_track', 'Missing Audius track id.');
  const upstream = await audius.resolveStream(id, req.headers.range);
  if (!upstream.ok && upstream.status !== 206) {
    return res.status(upstream.status === 404 ? 404 : 502).json({ error: `Audius stream unavailable (${upstream.status}).` });
  }
  res.status(upstream.status);
  const pass = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];
  for (const h of pass) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  if (!upstream.headers.get('accept-ranges')) res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  if (!upstream.body) return res.end();
  const buf = Buffer.from(await upstream.arrayBuffer());
  res.end(buf);
});

// ---------------------------------------------------------------- artwork proxy (keeps canvas untainted + protects Audius credentials)
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|0\.0\.0\.0)/i;
router.get('/media/image', async (req, res) => {
  const raw = String(req.query.url || '');
  let u;
  try { u = new URL(raw); } catch { fail(422, 'invalid_url', 'Invalid image URL.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') fail(422, 'invalid_url', 'Unsupported image URL.');
  if (PRIVATE_HOST.test(u.hostname) || PRIVATE_HOST.test(u.host)) fail(400, 'blocked_host', 'Image host is not allowed.');
  let upstream;
  try {
    upstream = await fetch(u.toString(), { headers: { 'User-Agent': 'MOOD/1.0', Accept: 'image/*' }, redirect: 'follow', signal: AbortSignal.timeout(9000) });
  } catch (e) { fail(502, 'image_fetch_failed', `Could not load artwork: ${e.message}`); }
  if (!upstream.ok) fail(502, 'image_fetch_failed', `Artwork host responded ${upstream.status}.`);
  const type = upstream.headers.get('content-type') || '';
  if (!/^image\/(png|jpe?g|webp|gif|avif)/i.test(type)) fail(415, 'invalid_image', 'URL did not return an image.');
  const ab = await upstream.arrayBuffer();
  if (ab.byteLength > 6 * 1024 * 1024) fail(413, 'image_too_large', 'Artwork is too large.');
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.end(Buffer.from(ab));
});

// ---------------------------------------------------------------- categories / genre browse
router.get('/categories', (req, res) => {
  const rows = all("SELECT genre AS name, COUNT(*) AS count FROM tracks WHERE published = 1 AND genre <> '' GROUP BY genre ORDER BY count DESC, name ASC");
  res.json({ categories: rows });
});

router.get('/browse', (req, res) => {
  const genre = asStr(req.query.genre ?? '', { max: 60, name: 'genre' });
  const tracks = decorateTracksWithUser(req.user?.id, listTracks({ where: 't.published = 1 AND t.genre = ?', params: [genre], order: 't.plays DESC', limit: 40 }));
  res.json({ genre, tracks });
});

export default router;
