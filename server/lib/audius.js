import { AUDIUS_API_KEY, AUDIUS_APP_NAME, AUDIUS_API_BASE } from '../config.js';
import { fail, ApiError } from './validate.js';

// Audius Open API client. The API key stays server-side and is sent as x-api-key.
export function audiusStatus() {
  const configured = !!AUDIUS_API_KEY;
  return {
    configured,
    mode: configured ? 'api_key' : 'public_app',
    appName: AUDIUS_APP_NAME,
    requiredEnv: configured ? [] : ['AUDIUS_API_KEY'],
    note: configured
      ? 'Authenticated with AUDIUS_API_KEY via the x-api-key header.'
      : 'AUDIUS_API_KEY is not configured: using Audius public app access (app_name=MOOD). Add AUDIUS_API_KEY in Settings → Environment variables to switch to API-key access.',
  };
}

let hostCache = { host: AUDIUS_API_BASE, at: 0 };
async function discoveryBase() {
  if (Date.now() - hostCache.at < 10 * 60_000) return hostCache.host;
  try {
    const res = await fetch(AUDIUS_API_BASE, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    if (res.ok) {
      const j = await res.json();
      const h = Array.isArray(j.data) && typeof j.data[0] === 'string' ? j.data[0] : AUDIUS_API_BASE;
      hostCache = { host: h.replace(/\/$/, ''), at: Date.now() };
    }
  } catch { hostCache.at = Date.now() - 9 * 60_000; }
  return hostCache.host;
}

function buildQuery(params) {
  const usp = new URLSearchParams();
  usp.set('app_name', AUDIUS_APP_NAME);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') usp.set(k, String(v));
  }
  return usp.toString();
}

async function audiusGet(pathname, params = {}) {
  const host = await discoveryBase();
  const url = `${host}/v1${pathname}?${buildQuery(params)}`;
  const headers = { Accept: 'application/json', 'User-Agent': 'MOOD/1.0' };
  if (AUDIUS_API_KEY) headers['x-api-key'] = AUDIUS_API_KEY;
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(9000) });
  } catch (e) {
    throw new ApiError(502, 'audius_unreachable', `Could not reach Audius: ${e.message}`);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new ApiError(res.status === 404 ? 404 : 502, 'audius_error', `Audius request failed (${res.status})${text ? ': ' + text.slice(0, 160) : ''}`);
  }
  return res.json();
}

const pickArt = (art) => art?.['640x480'] || art?.['1000x1000'] || art?.['480x480'] || art?.['150x150'] || null;

// Maps an Audius track into MOOD's catalogue shape (virtual until imported).
export function mapAudiusTrack(t) {
  if (!t) return null;
  return {
    id: `audius:${t.id}`,
    audiusId: String(t.id),
    title: t.title,
    artist: t.user ? {
      audiusId: String(t.user.id ?? t.user.handle ?? ''),
      name: t.user.name || t.user.handle || 'Unknown Artist',
      slug: null,
      imageUrl: pickArt(t.user.profile_picture),
      verified: !!t.user.is_verified,
    } : null,
    album: null,
    duration: Math.round(t.duration || 0),
    genre: t.genre || '',
    mood: t.mood || '',
    artworkUrl: pickArt(t.artwork),
    audioUrl: `/api/audius/stream/${t.id}`,
    source: 'audius',
    plays: Number(t.play_count) || 0,
    likesCount: Number(t.favorite_count) || 0,
    releaseDate: t.release_date || null,
    published: true,
    externalUrl: t.permalink ? `https://audius.co${t.permalink}` : null,
  };
}

export function mapAudiusArtist(u) {
  if (!u) return null;
  return {
    id: `audius:${u.id}`,
    audiusId: String(u.id),
    name: u.name || u.handle || 'Unknown Artist',
    slug: null,
    bio: u.bio || u.description || '',
    imageUrl: pickArt(u.profile_picture),
    headerUrl: pickArt(u.cover_photo),
    genre: u.genre || '',
    verified: !!u.is_verified,
    source: 'audius',
    followers: Number(u.follower_count) || 0,
    trackCount: Number(u.track_count) || 0,
  };
}

export function mapAudiusAlbum(p) {
  if (!p) return null;
  const artwork = pickArt(p.artwork);
  return {
    id: `audius:${p.id}`,
    audiusId: String(p.id),
    title: p.playlist_name || p.title || 'Untitled',
    artworkUrl: artwork,
    artist: p.user ? { audiusId: String(p.user.id ?? ''), name: p.user.name || p.user.handle || 'Unknown Artist', slug: null, imageUrl: pickArt(p.user.profile_picture) } : null,
    releaseDate: p.release_date || null,
    genre: p.genre || '',
    description: p.description || '',
    source: 'audius',
    trackCount: Array.isArray(p.playlist_contents) ? p.playlist_contents.length : (Number(p.total_play_count) >= 0 ? undefined : undefined),
    isAlbum: !!p.is_album,
  };
}

// ------------------------------------------------------------------ endpoints
export async function searchTracks(q, limit = 20) {
  const j = await audiusGet('/tracks/search', { query: q, limit, offset: 0 });
  return (j.data || []).map(mapAudiusTrack).filter(Boolean);
}
export async function searchArtists(q, limit = 12) {
  const j = await audiusGet('/users/search', { query: q, limit });
  return (j.data || []).map(mapAudiusArtist).filter(Boolean);
}
export async function searchAlbums(q, limit = 12) {
  try {
    const j = await audiusGet('/playlists/search', { query: q, limit });
    return (j.data || []).filter((p) => p.is_album).map(mapAudiusAlbum).filter(Boolean);
  } catch {
    return [];
  }
}
export async function trendingTracks({ time = 'week', genre = '', limit = 20 } = {}) {
  const j = await audiusGet('/tracks/trending', { time, genre, limit });
  return (j.data || []).map(mapAudiusTrack).filter(Boolean);
}
export async function trendingAlbums(limit = 10) {
  try {
    const j = await audiusGet('/playlists/trending', { time: 'week', limit });
    return (j.data || []).filter((p) => p.is_album).map(mapAudiusAlbum).filter(Boolean);
  } catch {
    return [];
  }
}
export async function newReleases(limit = 16) {
  try {
    const j = await audiusGet('/tracks/search', { query: '', sort_method: 'timestamp', sort_direction: 'desc', limit });
    const list = (j.data || []).map(mapAudiusTrack).filter(Boolean);
    if (list.length) return list;
  } catch { /* fall through */ }
  return trendingTracks({ time: 'month', limit });
}
export async function getArtist(artistId) {
  const j = await audiusGet(`/users/${encodeURIComponent(artistId)}`);
  return mapAudiusArtist(j.data);
}
export async function getArtistTracks(artistId, limit = 15) {
  const j = await audiusGet(`/users/${encodeURIComponent(artistId)}/tracks`, { limit, offset: 0 });
  return (j.data || []).map(mapAudiusTrack).filter(Boolean);
}
export async function getAlbumTracks(albumId) {
  const j = await audiusGet(`/playlists/${encodeURIComponent(albumId)}/tracks`);
  return (j.data || []).map((row) => mapAudiusTrack(row));
}
export async function getTrack(trackId) {
  const j = await audiusGet(`/tracks/${encodeURIComponent(trackId)}`);
  return mapAudiusTrack(j.data);
}

// Resolves the redirect target of the Audius stream endpoint; caller proxies the audio bytes.
export async function resolveStream(trackId, rangeHeader) {
  const host = await discoveryBase();
  const url = `${host}/v1/tracks/${encodeURIComponent(trackId)}/stream?${buildQuery({})}`;
  const headers = { 'User-Agent': 'MOOD/1.0' };
  if (AUDIUS_API_KEY) headers['x-api-key'] = AUDIUS_API_KEY;
  if (rangeHeader) headers.Range = rangeHeader;
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let res;
    try {
      res = await fetch(current, { headers, redirect: 'manual', signal: AbortSignal.timeout(12000) });
    } catch (e) {
      fail(502, 'audius_stream_unreachable', `Audius stream failed: ${e.message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current).toString();
      continue;
    }
    if (res.ok && res.headers.get('content-type')?.includes('json')) {
      // Some nodes return { data: "<cdn url>" }
      const j = await res.json().catch(() => null);
      if (j?.data && typeof j.data === 'string' && j.data.startsWith('http')) { current = j.data; continue; }
    }
    return res;
  }
  fail(502, 'audius_stream_loop', 'Audius stream redirected too many times.');
}
