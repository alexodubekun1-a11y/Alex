// Seeds the SQLite catalogue once from the generated local music catalogue (data/catalog.json).
import fs from 'node:fs';
import path from 'node:path';
import { get, run, tx, nowISO } from './db.js';
import { DATA_DIR } from './config.js';

export function seedCatalog() {
  if (get('SELECT COUNT(*) AS c FROM tracks').c > 0) return { seeded: 0 };
  const file = path.join(DATA_DIR, 'catalog.json');
  if (!fs.existsSync(file)) return { seeded: 0, reason: 'catalog.json missing' };
  const cat = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ts = nowISO();
  let tracks = 0;
  tx(() => {
    const artistIds = new Map();
    for (const a of cat.artists) {
      const { lastId } = run(
        "INSERT INTO artists (slug, name, bio, image_url, genre, source, accent, created_at, updated_at) VALUES (?,?,?,?,?, 'local', ?, ?, ?)",
        [a.slug, a.name, a.bio || '', a.imageUrl || null, a.genre || '', a.palette ? JSON.stringify(a.palette) : null, ts, ts],
      );
      artistIds.set(a.slug, lastId);
    }
    const albumIds = new Map();
    for (const al of cat.albums) {
      const { lastId } = run(
        "INSERT INTO albums (slug, title, artist_id, artwork_url, release_date, genre, description, source, created_at, updated_at) VALUES (?,?,?,?,?,?,?, 'local', ?, ?)",
        [al.slug, al.title, artistIds.get(al.artistSlug) || null, al.artworkUrl || null, al.releaseDate || null, al.genre || '', al.description || '', ts, ts],
      );
      albumIds.set(al.slug, lastId);
    }
    for (const t of cat.tracks) {
      run(
        `INSERT INTO tracks (slug, title, artist_id, album_id, duration, genre, mood, audio_url, artwork_url, source, accent, published, featured, plays, likes_count, release_date, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?, 'local', ?, 1, ?, ?, ?, ?, ?, ?)`,
        [
          t.slug, t.title, artistIds.get(t.artistSlug) || null, albumIds.get(t.albumSlug) || null, Math.round(t.duration || 0),
          t.genre || '', t.mood || '', t.audioUrl, t.artworkUrl || null,
          t.palette ? JSON.stringify(t.palette) : null, t.featured ? 1 : 0, t.plays || 0, t.likesCount || 0, t.releaseDate || null, ts, ts,
        ],
      );
      tracks += 1;
    }
  });
  return { seeded: tracks, artists: cat.artists.length, albums: cat.albums.length };
}
