import { all, get, run, nowISO } from '../db.js';
import { slugify, parseJson } from './validate.js';

// ------------------------------------------------------------------ tracks
const TRACK_SELECT = `
  SELECT t.*, ar.name AS artist_name, ar.slug AS artist_slug, ar.image_url AS artist_image,
         ar.audius_id AS artist_audius_id, ar.verified AS artist_verified,
         al.title AS album_title, al.slug AS album_slug, al.artwork_url AS album_artwork
  FROM tracks t
  LEFT JOIN artists ar ON ar.id = t.artist_id
  LEFT JOIN albums al ON al.id = t.album_id`;

export function mapTrack(r) {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    artist: r.artist_id ? {
      id: r.artist_id, name: r.artist_name, slug: r.artist_slug, imageUrl: r.artist_image || null,
      audiusId: r.artist_audius_id || null, verified: !!r.artist_verified,
    } : null,
    album: r.album_id ? { id: r.album_id, title: r.album_title, slug: r.album_slug, artworkUrl: r.album_artwork || null } : null,
    duration: Number(r.duration) || 0,
    genre: r.genre || '',
    mood: r.mood || '',
    artworkUrl: r.artwork_url || r.album_artwork || null,
    audioUrl: r.audio_url,
    source: r.source,
    audiusId: r.audius_id || null,
    published: !!r.published,
    featured: !!r.featured,
    plays: Number(r.plays) || 0,
    likesCount: Number(r.likes_count) || 0,
    releaseDate: r.release_date || null,
    accent: parseJson(r.accent, null),
    externalUrl: r.external_url || null,
    uploadedBy: r.uploaded_by || null,
    createdAt: r.created_at,
  };
}

export function getTrackById(id) {
  const r = get(`${TRACK_SELECT} WHERE t.id = ?`, [id]);
  return r ? mapTrack(r) : null;
}

export function listTracks({ where = '1=1', params = [], order = 't.featured DESC, t.plays DESC', limit = 50, offset = 0 } = {}) {
  return all(`${TRACK_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, limit, offset]).map(mapTrack);
}

// Artist/album creator used by the Admin Studio (owner-only routes).
export function createArtistRow({ name, bio = '', imageUrl = null, genre = '' }) {
  const ts = nowISO();
  const { lastId } = run(
    "INSERT INTO artists (slug, name, bio, image_url, genre, source, created_at, updated_at) VALUES (?,?,?,?,?, 'local', ?, ?)",
    [uniqueSlug('artists', name), String(name).slice(0, 100), String(bio || '').slice(0, 600), imageUrl, String(genre || '').slice(0, 60), ts, ts],
  );
  return get('SELECT * FROM artists WHERE id = ?', [lastId]);
}

export function tracksByIds(ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const rows = all(`${TRACK_SELECT} WHERE t.id IN (${marks})`, ids);
  const map = new Map(rows.map((r) => [r.id, mapTrack(r)]));
  return ids.map((id) => map.get(id)).filter(Boolean);
}

// ------------------------------------------------------------------ artists
export function mapArtist(r, extra = {}) {
  return {
    id: r.id, slug: r.slug, name: r.name, bio: r.bio || '', imageUrl: r.image_url || null,
    headerUrl: r.header_url || null, genre: r.genre || '', source: r.source, audiusId: r.audius_id || null,
    verified: !!r.verified, accent: parseJson(r.accent, null), createdAt: r.created_at,
    ...extra,
  };
}

export function getArtistById(id) {
  const row = get('SELECT * FROM artists WHERE id = ?', [id]);
  if (!row) return null;
  const followers = get('SELECT COUNT(*) AS c FROM user_follows WHERE artist_id = ?', [id]).c;
  const tracks = get("SELECT COUNT(*) AS c FROM tracks WHERE artist_id = ? AND published = 1", [id]).c;
  return mapArtist(row, { followers, trackCount: tracks });
}

export function uniqueSlug(table, base) {
  let slug = slugify(base);
  let n = 2;
  while (get(`SELECT id FROM ${table} WHERE slug = ?`, [slug])) slug = `${slugify(base)}-${n++}`;
  return slug;
}

// ------------------------------------------------------------------ albums
export function mapAlbum(r, extra = {}) {
  return {
    id: r.id, slug: r.slug, title: r.title, artworkUrl: r.artwork_url || null,
    artist: r.artist_id ? { id: r.artist_id, name: r.artist_name, slug: r.artist_slug, imageUrl: r.artist_image || null } : null,
    releaseDate: r.release_date || null, genre: r.genre || '', description: r.description || '',
    source: r.source, audiusId: r.audius_id || null, trackCount: r.track_count ?? undefined, createdAt: r.created_at,
  };
}

const ALBUM_SELECT = `SELECT al.*, ar.name AS artist_name, ar.slug AS artist_slug, ar.image_url AS artist_image,
  (SELECT COUNT(*) FROM tracks t WHERE t.album_id = al.id AND t.published = 1) AS track_count
  FROM albums al LEFT JOIN artists ar ON ar.id = al.artist_id`;

export function getAlbumById(id) {
  const row = get(`${ALBUM_SELECT} WHERE al.id = ?`, [id]);
  return row ? mapAlbum(row) : null;
}
export function listAlbums({ where = '1=1', params = [], limit = 24, order = 'al.id DESC' } = {}) {
  return all(`${ALBUM_SELECT} WHERE ${where} ORDER BY ${order} LIMIT ?`, [...params, limit]).map((r) => mapAlbum(r));
}

// ------------------------------------------------------------------ uploads from Audius
export function upsertAudiusArtist({ audiusId, name, imageUrl, bio = '', genre = '' }) {
  const ts = nowISO();
  const existing = get('SELECT * FROM artists WHERE audius_id = ?', [String(audiusId)]);
  if (existing) {
    run('UPDATE artists SET name = ?, image_url = COALESCE(?, image_url), updated_at = ? WHERE id = ?', [name || existing.name, imageUrl || null, ts, existing.id]);
    return get('SELECT * FROM artists WHERE id = ?', [existing.id]);
  }
  const slug = uniqueSlug('artists', `${name || 'artist'}-audius`);
  const { lastId } = run(
    "INSERT INTO artists (slug, name, bio, image_url, genre, source, audius_id, created_at, updated_at) VALUES (?,?,?,?,?, 'audius', ?, ?, ?)",
    [slug, name || 'Unknown Artist', String(bio || '').slice(0, 600), imageUrl || null, genre || '', String(audiusId), ts, ts],
  );
  return get('SELECT * FROM artists WHERE id = ?', [lastId]);
}

export function upsertAudiusAlbum({ audiusId, title, artworkUrl, artistId, genre = '', releaseDate = null }) {
  const ts = nowISO();
  const existing = get('SELECT * FROM albums WHERE audius_id = ?', [String(audiusId)]);
  if (existing) {
    run('UPDATE albums SET title = ?, artwork_url = COALESCE(?, artwork_url), updated_at = ? WHERE id = ?', [title || existing.title, artworkUrl || null, ts, existing.id]);
    return existing.id;
  }
  const slug = uniqueSlug('albums', `${title || 'album'}-audius`);
  const { lastId } = run(
    "INSERT INTO albums (slug, title, artist_id, artwork_url, release_date, genre, source, audius_id, created_at, updated_at) VALUES (?,?,?,?,?,?, 'audius', ?, ?, ?)",
    [slug, title || 'Untitled', artistId || null, artworkUrl || null, releaseDate, genre, String(audiusId), ts, ts],
  );
  return lastId;
}

// Imports an Audius track result into the local catalogue so it can be liked, playlisted and counted.
export function ensureAudiusTrack(at) {
  const existing = get('SELECT id FROM tracks WHERE audius_id = ?', [String(at.audiusId)]);
  if (existing) return existing.id;
  const ts = nowISO();
  const artist = upsertAudiusArtist({
    audiusId: at.artist?.audiusId || `unknown-${at.audiusId}`,
    name: at.artist?.name || 'Unknown Artist',
    imageUrl: at.artist?.imageUrl || null,
    genre: at.genre || '',
  });
  const albumId = at.album?.audiusId ? upsertAudiusAlbum({
    audiusId: at.album.audiusId, title: at.album.title, artworkUrl: at.album.artworkUrl || at.artworkUrl,
    artistId: artist.id, genre: at.genre || '', releaseDate: at.releaseDate || null,
  }) : null;
  const slug = uniqueSlug('tracks', `${at.title}-audius`);
  const { lastId } = run(
    `INSERT INTO tracks (slug, title, artist_id, album_id, duration, genre, mood, audio_url, artwork_url, source, audius_id, external_url, release_date, plays, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?, 'audius', ?, ?, ?, ?, ?, ?)`,
    [slug, String(at.title || 'Untitled').slice(0, 160), artist.id, albumId, Math.round(at.duration || 0), at.genre || '', at.mood || '',
      at.audioUrl || `/api/audius/stream/${at.audiusId}`, at.artworkUrl || null, String(at.audiusId), at.externalUrl || null,
      at.releaseDate || null, at.plays || 0, ts, ts],
  );
  return lastId;
}

// ------------------------------------------------------------------ misc helpers
export function notify(userId, type, title, body = '', link = '', meta = null) {
  if (!userId) return 0;
  const { lastId } = run('INSERT INTO notifications (user_id, type, title, body, link, meta, created_at) VALUES (?,?,?,?,?,?,?)', [
    userId, type, String(title).slice(0, 160), String(body).slice(0, 600), link || '', meta ? JSON.stringify(meta) : null, nowISO(),
  ]);
  return lastId;
}

export function audit(actor, action, detail = '') {
  run('INSERT INTO audit_log (actor_id, actor_email, action, detail, created_at) VALUES (?,?,?,?,?)', [
    actor?.id || null, actor?.email || null, action, typeof detail === 'string' ? detail.slice(0, 400) : JSON.stringify(detail).slice(0, 400), nowISO(),
  ]);
}

export function getSetting(key, fallback = null) {
  const row = get('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? parseJson(row.value, fallback) : fallback;
}
export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
}
export function allSettings() {
  const out = {};
  for (const row of all('SELECT key, value FROM settings')) out[row.key] = parseJson(row.value, null);
  return out;
}

export function paginationFrom(query, { defaultLimit = 24, maxLimit = 60 } = {}) {
  const limit = Math.min(maxLimit, Math.max(1, Number(query.limit) || defaultLimit));
  const offset = Math.max(0, Number(query.offset) || 0);
  return { limit, offset };
}

export function likeSetFor(userId, trackIds) {
  if (!userId || !trackIds.length) return new Set();
  const marks = trackIds.map(() => '?').join(',');
  return new Set(all(`SELECT track_id FROM user_likes WHERE user_id = ? AND track_id IN (${marks})`, [userId, ...trackIds]).map((r) => r.track_id));
}

export function decorateTracksWithUser(userId, tracks) {
  const liked = likeSetFor(userId, tracks.map((t) => t.id));
  const saved = userId && tracks.length
    ? new Set(all(`SELECT track_id FROM user_saved_tracks WHERE user_id = ? AND track_id IN (${tracks.map(() => '?').join(',')})`, [userId, ...tracks.map((t) => t.id)]).map((r) => r.track_id))
    : new Set();
  const followedArtists = userId ? new Set(all('SELECT artist_id FROM user_follows WHERE user_id = ?', [userId]).map((r) => r.artist_id)) : new Set();
  return tracks.map((t) => ({
    ...t, liked: liked.has(t.id), saved: saved.has(t.id),
    isFollowingArtist: !!(t.artist && followedArtists.has(t.artist.id)),
  }));
}
