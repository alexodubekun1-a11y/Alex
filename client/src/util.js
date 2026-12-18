// Shared helpers: formatting, track normalisation, artwork-derived palettes.

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m} min${m === 1 ? '' : 's'} ${s} sec`;
}

export function formatCount(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 100_000 ? 0 : 1)}K`;
  return String(v);
}

export function timeAgo(iso) {
  if (!iso) return '';
  const t = new Date(iso.endsWith('Z') || iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z').getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Math.max(0, Date.now() - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDate(iso) {
  if (!iso) return '';
  const t = new Date(iso.includes('T') ? iso : `${iso}T00:00:00`);
  if (!Number.isFinite(t.getTime())) return '';
  return t.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function initials(name = '') {
  return String(name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || '?';
}

export function pluralize(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

export function cls(...parts) {
  return parts.filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- tracks
// Normalise a local catalogue track OR an Audius track into the single shape the UI + player use.
export function normalizeTrack(t, sourceHint) {
  if (!t) return null;
  const isAudius = t.source === 'audius' || (sourceHint === 'audius') || (t.audiusId && t.audiusId !== '' && !t.audioUrl && !t.id);
  const audiusId = t.audiusId ?? (isAudius ? t.id : null);
  const localId = isAudius ? (t.localId ?? null) : (t.id ?? null);
  const artist = t.artist || null;
  const artistName = t.artistName || artist?.name || (t.user?.name) || 'Unknown artist';
  const artistImage = t.artistImageUrl || artist?.imageUrl || t.user?.profile_picture || t.user?.profilePicture || null;
  const artistKey = t.artistKey || (artist?.audiusId ? `audius:${artist.audiusId}` : artist?.id ? String(artist.id) : t.artistSlug ? `slug:${t.artistSlug}` : null);
  const album = t.album || null;
  const albumTitle = t.albumTitle || album?.title || null;
  const artworkUrl = t.artworkUrl || album?.artworkUrl || t.artwork?.url || null;
  const audioUrl = t.audioUrl || t.streamUrl || null;
  let recordId = null;
  if (isAudius) {
    const token = audiusId != null ? String(audiusId) : `x${hashStr(t.title || 'track')}`;
    recordId = token;
  } else if (localId != null) {
    recordId = 'local:' + localId;
  } else {
    recordId = 'tmp:' + hashStr(`${t.title}|${artistName}`);
  }
  return {
    ...t,
    recordId,
    isAudius: !!isAudius,
    localId,
    audiusId,
    title: t.title || 'Untitled',
    artistName,
    artistImage,
    artistKey,
    artistVerified: !!(artist?.verified || t.artistVerified),
    album: albumTitle ? { ...(album || {}), id: album?.id ?? null, title: albumTitle, artworkUrl } : null,
    artworkUrl,
    audioUrl,
    duration: Number(t.duration) || 0,
    genre: t.genre || '',
    mood: t.mood || '',
    plays: Number(t.plays) || 0,
    likesCount: Number(t.likesCount) || 0,
    liked: !!t.liked,
    saved: !!t.saved,
    isFollowingArtist: !!t.isFollowingArtist,
    audiusPermalink: t.audiusPermalink || t.permalink || t.externalUrl || null,
  };
}

export function normalizeTracks(list = []) {
  return list.map((t) => normalizeTrack(t));
}

export function hashStr(str = '') {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------- colour utilities
export function hexToRgb(hex) {
  const h = String(hex || '').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16) };
}

export function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4;
    }
    h *= 60;
  }
  return { h, s, l };
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

// Shift a colour so it reads well as a background wash while keeping its hue identity.
export function tune(hex, { s = null, l = null } = {}) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const out = hslToRgb(hsl.h, s == null ? hsl.s : Math.max(0, Math.min(1, s)), l == null ? hsl.l : Math.max(0, Math.min(1, l)));
  return rgbToHex(out.r, out.g, out.b);
}

// Golden Hour fallback palette (also the default theme when nothing is playing).
export const GOLDEN_HOUR = ['#f7a24b', '#ffcf87', '#b4325f'];

// Deterministic, pleasant palette derived from a string (used when artwork cannot be sampled).
export function hashPalette(seed = '') {
  const h = parseInt(hashStr(seed).slice(0, 6), 36) || 1234;
  const base = h % 360;
  const hue1 = base;
  const hue2 = (base + 34) % 360;
  const hue3 = (base + 318) % 360;
  const c = (hue, s, l) => {
    const rgb = hslToRgb(hue, s, l);
    return rgbToHex(rgb.r, rgb.g, rgb.b);
  };
  return [c(hue1, 0.72, 0.58), c(hue2, 0.8, 0.72), c(hue3, 0.55, 0.34)];
}

export function paletteFromHexList(hexes, seed) {
  if (hexes && hexes.length >= 2) {
    const clean = hexes.map((x) => (String(x).startsWith('#') ? x : `#${x}`)).filter((x) => hexToRgb(x));
    if (clean.length >= 2) return clean.slice(0, 3);
  }
  return hashPalette(seed);
}

const paletteCache = new Map();

// Extract dominant colours from artwork using a small offscreen canvas.
// Resolves with 3 tuned hex colours; falls back to a deterministic palette on any failure.
export function extractPalette(url, seed = '') {
  if (!url) return Promise.resolve(hashPalette(seed));
  if (paletteCache.has(url)) return Promise.resolve(paletteCache.get(url));
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    let done = false;
    const finish = (pal) => {
      if (done) return;
      done = true;
      paletteCache.set(url, pal);
      resolve(pal);
    };
    const timer = setTimeout(() => finish(hashPalette(seed)), 4500);
    img.onload = () => {
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        const buckets = new Map();
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a < 180) continue;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const hsl = rgbToHsl(r, g, b);
          if (hsl.l < 0.06 || hsl.l > 0.96) continue; // skip near-black / blown-out highlights
          const key = `${Math.round(hsl.h / 18)}|${Math.round(hsl.s * 4)}|${Math.round(hsl.l * 4)}`;
          const prev = buckets.get(key);
          if (prev) { prev.n++; prev.r += r; prev.g += g; prev.b += b; }
          else buckets.set(key, { n: 1, r, g, b, s: hsl.s * (1 - Math.abs(hsl.l - 0.55)) });
        }
        const top = [...buckets.values()]
          .map((bk) => ({ ...bk, r: bk.r / bk.n, g: bk.g / bk.n, b: bk.b / bk.n, score: bk.n * (0.35 + bk.s) }))
          .sort((a, b2) => b2.score - a.score)
          .slice(0, 3)
          .map((bk) => rgbToHex(bk.r, bk.g, bk.b));
        if (top.length === 0) return finish(hashPalette(seed));
        const pal = [
          tune(top[0], { s: Math.min(0.85, Math.max(0.5, 0.65)), l: 0.56 }),
          tune(top[1] || top[0], { s: 0.72, l: 0.72 }),
          tune(top[2] || top[0], { s: 0.58, l: 0.3 }),
        ];
        clearTimeout(timer);
        finish(pal);
      } catch {
        clearTimeout(timer);
        finish(hashPalette(seed));
      }
    };
    img.onerror = () => { clearTimeout(timer); finish(hashPalette(seed)); };
    img.src = url;
  });
}
