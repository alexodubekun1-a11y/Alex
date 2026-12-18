import express from 'express';
import { get, run, all, tx, nowISO } from '../db.js';
import { requireAuth } from '../lib/auth.js';
import { fail, asStr, asInt, limits } from '../lib/validate.js';
import { getTrackById, listTracks, mapArtist, mapAlbum, decorateTracksWithUser, ensureAudiusArtist } from '../lib/repo.js';

const router = express.Router();

function requirePublishedTrack(id) {
  const track = getTrackById(id);
  if (!track || (!track.published)) fail(404, 'not_found', 'Track not found.');
  return track;
}

function playlistSummary(row, uid) {
  const tracks = all(
    `SELECT t.id, t.title, t.artwork_url AS artworkUrl FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id WHERE pt.playlist_id = ? ORDER BY pt.position ASC, pt.id ASC`, [row.id],
  );
  return {
    id: row.id, title: row.title, description: row.description || '', createdAt: row.created_at, updatedAt: row.updated_at,
    trackCount: tracks.length, coverUrls: tracks.slice(0, 4).map((t) => t.artworkUrl), tracks: tracks.slice(0, 3).map((t) => t.title),
  };
}

function ownPlaylist(id, uid) {
  const row = get('SELECT * FROM playlists WHERE id = ?', [asInt(id, { min: 1, name: 'playlist id', required: true })]);
  if (!row || row.user_id !== uid) fail(404, 'not_found', 'Playlist not found.');
  return row;
}

// ---------------------------------------------------------------- library summary
router.get('/library', requireAuth, (req, res) => {
  const uid = req.user.id;
  const liked = decorateTracksWithUser(uid, listTracks({ where: 't.published = 1 AND t.id IN (SELECT track_id FROM user_likes WHERE user_id = ?)', params: [uid], order: 't.id DESC', limit: 200 }));
  const saved = decorateTracksWithUser(uid, listTracks({ where: 't.published = 1 AND t.id IN (SELECT track_id FROM user_saved_tracks WHERE user_id = ?)', params: [uid], order: 't.id DESC', limit: 200 }));
  const savedAlbums = listAlbumsByIds(all('SELECT album_id FROM user_saved_albums WHERE user_id = ? ORDER BY created_at DESC', [uid]).map((r) => r.album_id));
  const playlistRows = all('SELECT * FROM playlists WHERE user_id = ? ORDER BY updated_at DESC, id DESC', [uid]);
  const playlists = playlistRows.map((p) => playlistSummary(p, uid));
  const followedArtists = followedList(uid);
  const recent = recentTracks(uid, 30);
  res.json({ liked, saved, savedAlbums, playlists, followedArtists, recentlyPlayed: recent, counts: { liked: liked.length, saved: saved.length, playlists: playlists.length, following: followedArtists.length, albums: savedAlbums.length } });
});

function listAlbumsByIds(ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const rows = all(`SELECT al.*, ar.name AS artist_name, ar.image_url AS artist_image, (SELECT COUNT(*) FROM tracks t WHERE t.album_id = al.id AND t.published = 1) AS track_count FROM albums al LEFT JOIN artists ar ON ar.id = al.artist_id WHERE al.id IN (${marks})`, ids);
  const byId = new Map(rows.map((r) => [r.id, mapAlbum(r, { trackCount: r.track_count })]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

function followedList(uid) {
  return all(
    `SELECT ar.*, f.created_at AS followed_at, (SELECT COUNT(*) FROM tracks t WHERE t.artist_id = ar.id AND t.published = 1) AS track_count,
            (SELECT COUNT(*) FROM user_follows f2 WHERE f2.artist_id = ar.id) AS followers
     FROM user_follows f JOIN artists ar ON ar.id = f.artist_id WHERE f.user_id = ? ORDER BY f.created_at DESC`, [uid],
  ).map((r) => ({ ...mapArtist(r, { followers: r.followers, trackCount: r.track_count }), followedAt: r.followed_at }));
}

function recentTracks(uid, limit) {
  const rows = all(
    `SELECT track_id, MAX(played_at) AS at FROM play_history WHERE user_id = ? GROUP BY track_id ORDER BY at DESC LIMIT ?`, [uid, limit],
  );
  const tracks = decorateTracksWithUser(uid, all(
    `SELECT t.*, ar.name AS artist_name, ar.slug AS artist_slug, ar.image_url AS artist_image, ar.audius_id AS artist_audius_id, ar.verified AS artist_verified, al.title AS album_title, al.artwork_url AS album_artwork, (SELECT COUNT(*) FROM user_follows f WHERE f.user_id = ? AND f.artist_id = t.artist_id) AS is_following_artist FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id WHERE t.id IN (${rows.map(() => '?').join(',') || 'NULL'})`, [uid, ...rows.map((r) => r.track_id)]),
  );
  const at = new Map(rows.map((r) => [r.track_id, r.at]));
  return tracks.filter((t) => t.published || t.owned).map((t) => ({ ...t, lastPlayedAt: at.get(t.id) })).sort((a, b) => String(b.lastPlayedAt).localeCompare(String(a.lastPlayedAt)));
}

// ---------------------------------------------------------------- likes / saves / albums
router.put('/library/likes/:trackId', requireAuth, (req, res) => {
  const track = requirePublishedTrack(req.params.trackId);
  run('INSERT OR IGNORE INTO user_likes (user_id, track_id, created_at) VALUES (?,?,?)', [req.user.id, track.id, nowISO()]);
  const likesCount = get('SELECT COUNT(*) AS c FROM user_likes WHERE track_id = ?', [track.id]).c;
  run('UPDATE tracks SET likes_count = ? WHERE id = ?', [likesCount, track.id]);
  res.json({ liked: true, likesCount });
});

router.delete('/library/likes/:trackId', requireAuth, (req, res) => {
  const id = asInt(req.params.trackId, { min: 1, name: 'track id', required: true });
  run('DELETE FROM user_likes WHERE user_id = ? AND track_id = ?', [req.user.id, id]);
  const likesCount = get('SELECT COUNT(*) AS c FROM user_likes WHERE track_id = ?', [id]).c;
  run('UPDATE tracks SET likes_count = ? WHERE id = ?', [likesCount, id]);
  res.json({ liked: false, likesCount });
});

router.put('/library/saved/:trackId', requireAuth, (req, res) => {
  const track = requirePublishedTrack(req.params.trackId);
  run('INSERT OR IGNORE INTO user_saved_tracks (user_id, track_id, created_at) VALUES (?,?,?)', [req.user.id, track.id, nowISO()]);
  res.json({ saved: true });
});

router.delete('/library/saved/:trackId', requireAuth, (req, res) => {
  run('DELETE FROM user_saved_tracks WHERE user_id = ? AND track_id = ?', [req.user.id, asInt(req.params.trackId, { min: 1, name: 'track id', required: true })]);
  res.json({ saved: false });
});

router.put('/library/albums/:albumId', requireAuth, (req, res) => {
  const id = asInt(req.params.albumId, { min: 1, name: 'album id', required: true });
  if (!get('SELECT id FROM albums WHERE id = ?', [id])) fail(404, 'not_found', 'Album not found.');
  run('INSERT OR IGNORE INTO user_saved_albums (user_id, album_id, created_at) VALUES (?,?,?)', [req.user.id, id, nowISO()]);
  res.json({ saved: true });
});

router.delete('/library/albums/:albumId', requireAuth, (req, res) => {
  run('DELETE FROM user_saved_albums WHERE user_id = ? AND album_id = ?', [req.user.id, asInt(req.params.albumId, { min: 1, name: 'album id', required: true })]);
  res.json({ saved: false });
});

// ---------------------------------------------------------------- playback history
// The client reports history only after real playback progress, so clicking a track never counts.
router.post('/library/history', requireAuth, (req, res) => {
  const trackId = asInt(req.body?.trackId, { min: 1, name: 'trackId', required: true });
  const listened = asInt(req.body?.listenedSeconds, { min: 0, max: 3600 * 6, name: 'listenedSeconds' });
  if (listened < 3) fail(422, 'too_short', 'Playback must last at least 3 seconds to count.');
  const track = requirePublishedTrack(trackId);
  const completed = req.body?.completed ? 1 : 0;
  const ts = nowISO();
  run('INSERT INTO play_history (user_id, track_id, played_at, listened_seconds, completed) VALUES (?,?,?,?,?)', [req.user.id, trackId, ts, listened, completed]);
  run('UPDATE tracks SET plays = plays + 1 WHERE id = ?', [trackId]);
  // keep history bounded per user
  run('DELETE FROM play_history WHERE user_id = ? AND id NOT IN (SELECT id FROM play_history WHERE user_id = ? ORDER BY played_at DESC, id DESC LIMIT 500)', [req.user.id, req.user.id]);
  res.json({ recorded: true, plays: get('SELECT plays FROM tracks WHERE id = ?', [trackId]).plays });
});

router.delete('/library/history', requireAuth, (req, res) => {
  run('DELETE FROM play_history WHERE user_id = ?', [req.user.id]);
  res.json({ ok: true, message: 'Playback history cleared.' });
});

router.get('/library/history', requireAuth, (req, res) => {
  const rows = all('SELECT h.id, h.track_id AS trackId, h.played_at AS playedAt, h.listened_seconds AS listenedSeconds, h.completed FROM play_history h WHERE h.user_id = ? ORDER BY h.played_at DESC LIMIT 100', [req.user.id]);
  res.json({ history: rows });
});

// ---------------------------------------------------------------- playlists
router.get('/playlists/:id', requireAuth, (req, res) => {
  const row = ownPlaylist(req.params.id, req.user.id);
  const tracks = decorateTracksWithUser(req.user.id, all(
    `SELECT t.*, ar.name AS artist_name, ar.slug AS artist_slug, ar.image_url AS artist_image, ar.audius_id AS artist_audius_id, ar.verified AS artist_verified, al.title AS album_title, al.artwork_url AS album_artwork, (SELECT COUNT(*) FROM user_follows f WHERE f.user_id = ? AND f.artist_id = t.artist_id) AS is_following_artist
     FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
     WHERE pt.playlist_id = ? AND t.published = 1 ORDER BY pt.position ASC, pt.id ASC`, [req.user.id, row.id],
  ).map(trackRowToDto));
  res.json({ playlist: { id: row.id, title: row.title, description: row.description || '', createdAt: row.created_at, updatedAt: row.updated_at }, tracks });
});

function trackRowToDto(r) {
  return {
    id: r.id, title: r.title, genre: r.genre, mood: r.mood, duration: r.duration_seconds ?? r.duration, source: r.source,
    audioUrl: r.audio_url, artworkUrl: r.artwork_url, plays: r.plays ?? 0, likesCount: r.likes_count ?? 0, published: !!r.published, featured: !!r.featured,
    releaseDate: r.release_date ?? r.releaseDate, audiusId: r.audius_id ?? r.audiusId ?? null, albumId: r.album_id ?? r.albumId ?? null, albumTitle: r.album_title ?? r.albumTitle ?? null,
    artist: { id: r.artist_id ?? r.artistId ?? null, name: r.artist_name ?? r.artistName ?? 'Unknown artist', slug: r.artist_slug ?? r.artistSlug ?? null, imageUrl: r.artist_image ?? r.artistImage ?? null, audiusId: r.artist_audius_id ?? r.artistAudiusId ?? null, verified: !!(r.artist_verified ?? r.artistVerified) },
    liked: !!r.liked, saved: !!r.saved, isFollowingArtist: !!(r.is_following_artist ?? r.isFollowingArtist),
  };
}

router.post('/playlists', requireAuth, (req, res) => {
  const title = asStr(req.body?.title, { min: 1, max: limits.playlistTitle[1], name: 'playlist title', required: true });
  const description = asStr(req.body?.description ?? '', { max: 300, name: 'description' });
  const count = get('SELECT COUNT(*) AS c FROM playlists WHERE user_id = ?', [req.user.id]).c;
  if (count >= 200) fail(409, 'limit', 'You have reached the maximum number of playlists.');
  const ts = nowISO();
  const { lastId } = run('INSERT INTO playlists (user_id, title, description, created_at, updated_at) VALUES (?,?,?,?,?)', [req.user.id, title, description, ts, ts]);
  res.status(201).json({ playlist: { id: lastId, title, description, createdAt: ts, updatedAt: ts, trackCount: 0, coverUrls: [] } });
});

router.patch('/playlists/:id', requireAuth, (req, res) => {
  const row = ownPlaylist(req.params.id, req.user.id);
  const title = req.body?.title !== undefined ? asStr(req.body.title, { min: 1, max: limits.playlistTitle[1], name: 'playlist title', required: true }) : row.title;
  const description = req.body?.description !== undefined ? asStr(req.body.description, { max: 300, name: 'description' }) : row.description;
  const ts = nowISO();
  run('UPDATE playlists SET title = ?, description = ?, updated_at = ? WHERE id = ?', [title, description, ts, row.id]);
  res.json({ playlist: { id: row.id, title, description, createdAt: row.created_at, updatedAt: ts }, message: 'Playlist updated.' });
});

router.delete('/playlists/:id', requireAuth, (req, res) => {
  const row = ownPlaylist(req.params.id, req.user.id);
  tx(() => {
    run('DELETE FROM playlist_tracks WHERE playlist_id = ?', [row.id]);
    run('DELETE FROM playlists WHERE id = ?', [row.id]);
  });
  res.json({ ok: true, message: 'Playlist deleted.' });
});

router.post('/playlists/:id/tracks', requireAuth, (req, res) => {
  const row = ownPlaylist(req.params.id, req.user.id);
  const track = requirePublishedTrack(req.body?.trackId);
  const exists = get('SELECT id FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?', [row.id, track.id]);
  if (exists) fail(409, 'duplicate', 'That song is already in this playlist.');
  const count = get('SELECT COUNT(*) AS c FROM playlist_tracks WHERE playlist_id = ?', [row.id]).c;
  if (count >= 1000) fail(409, 'limit', 'This playlist is full.');
  const next = get('SELECT COALESCE(MAX(position), 0) AS m FROM playlist_tracks WHERE playlist_id = ?', [row.id]).m + 1;
  run('INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES (?,?,?,?)', [row.id, track.id, next, nowISO()]);
  run('UPDATE playlists SET updated_at = ? WHERE id = ?', [nowISO(), row.id]);
  res.status(201).json({ message: `Added “${track.title}” to ${row.title}.`, trackId: track.id });
});

router.delete('/playlists/:id/tracks/:trackId', requireAuth, (req, res) => {
  const row = ownPlaylist(req.params.id, req.user.id);
  const tid = asInt(req.params.trackId, { min: 1, name: 'track id', required: true });
  run('DELETE FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?', [row.id, tid]);
  run('UPDATE playlists SET updated_at = ? WHERE id = ?', [nowISO(), row.id]);
  res.json({ ok: true, message: 'Removed from playlist.' });
});

router.put('/playlists/:id/order', requireAuth, (req, res) => {
  const row = ownPlaylist(req.params.id, req.user.id);
  const ids = Array.isArray(req.body?.trackIds) ? req.body.trackIds.map((x) => asInt(x, { min: 1, name: 'track id', required: true })) : null;
  if (!ids) fail(422, 'invalid_order', 'trackIds must be an array.');
  const current = all('SELECT track_id FROM playlist_tracks WHERE playlist_id = ?', [row.id]).map((r) => r.track_id);
  if (ids.length !== current.length || new Set(ids).size !== ids.length || ids.some((i) => !current.includes(i))) {
    fail(409, 'order_mismatch', 'Track list changed. Reload the playlist and try again.');
  }
  tx(() => {
    ids.forEach((tid, i) => run('UPDATE playlist_tracks SET position = ? WHERE playlist_id = ? AND track_id = ?', [i + 1, row.id, tid]));
    run('UPDATE playlists SET updated_at = ? WHERE id = ?', [nowISO(), row.id]);
  });
  res.json({ ok: true, message: 'Playlist reordered.' });
});

// ---------------------------------------------------------------- following artists
router.put('/follows/:key', requireAuth, async (req, res) => {
  const key = String(req.params.key || '');
  let artist;
  if (key.startsWith('audius:')) {
    const aid = key.slice(7);
    const row = get('SELECT * FROM artists WHERE audius_id = ?', [aid]);
    if (row) artist = mapArtist(row);
    else if (req.body?.artist) artist = ensureAudiusArtist(req.body.artist);
    else fail(404, 'not_found', 'Artist not found. Follow from the artist profile instead.');
  } else {
    const row = get('SELECT * FROM artists WHERE id = ?', [asInt(key, { min: 1, name: 'artist id', required: true })]);
    if (!row) fail(404, 'not_found', 'Artist not found.');
    artist = mapArtist(row);
  }
  if (!artist) fail(404, 'not_found', 'Artist not found.');
  run('INSERT OR IGNORE INTO user_follows (user_id, artist_id, created_at) VALUES (?,?,?)', [req.user.id, artist.id, nowISO()]);
  const followers = get('SELECT COUNT(*) AS c FROM user_follows WHERE artist_id = ?', [artist.id]).c;
  res.json({ following: true, artistId: artist.id, artistKey: artist.audiusId ? `audius:${artist.audiusId}` : String(artist.id), followers });
});

router.delete('/follows/:key', requireAuth, (req, res) => {
  const key = String(req.params.key || '');
  let artistId = null;
  if (key.startsWith('audius:')) {
    const row = get('SELECT id FROM artists WHERE audius_id = ?', [key.slice(7)]);
    artistId = row?.id || null;
  } else artistId = asInt(key, { min: 1, name: 'artist id', required: true });
  if (artistId) run('DELETE FROM user_follows WHERE user_id = ? AND artist_id = ?', [req.user.id, artistId]);
  const followers = artistId ? get('SELECT COUNT(*) AS c FROM user_follows WHERE artist_id = ?', [artistId]).c : 0;
  res.json({ following: false, artistId, followers });
});

router.get('/library/following', requireAuth, (req, res) => res.json({ artists: followedList(req.user.id) }));

export default router;
