// MOOD catalogue generator: synthesises original royalty-free tracks (WAV -> MP3 via ffmpeg)
// and cover/artist artwork (SVG -> PNG via ImageMagick). Output: public/media/* + data/catalog.json
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mediaDir = path.join(root, 'public', 'media');
const audioDir = path.join(mediaDir, 'audio');
const coverDir = path.join(mediaDir, 'covers');
const artistDir = path.join(mediaDir, 'artists');
for (const d of [mediaDir, audioDir, coverDir, artistDir]) fs.mkdirSync(d, { recursive: true });

const SR = 44100;
const bursts = {};

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

class Track {
  constructor(bars, bpm) {
    this.bpm = bpm;
    this.beat = 60 / bpm;
    this.bars = bars;
    this.len = Math.ceil(bars * 4 * this.beat * SR) + SR;
    this.L = new Float32Array(this.len);
    this.R = new Float32Array(this.len);
  }
  add(i, l, r) {
    if (i >= 0 && i < this.len) { this.L[i] += l; this.R[i] += r; }
  }
  tone(startSec, durSec, freq, amp, wave, pan = 0.5, attack = 0.01, release = 0.15, detune = 0) {
    const start = Math.floor(startSec * SR);
    const n = Math.floor(durSec * SR);
    const attackN = Math.max(1, Math.floor(attack * SR));
    const releaseN = Math.max(1, Math.floor(release * SR));
    const gl = Math.cos(pan * Math.PI / 2), gr = Math.sin(pan * Math.PI / 2);
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      let env = 1;
      if (k < attackN) env = k / attackN;
      else if (k > n - releaseN) env = Math.max(0, (n - k) / releaseN);
      let phase = freq * t;
      let v;
      if (wave === 'sine') v = Math.sin(2 * Math.PI * phase);
      else if (wave === 'tri') v = 2 * Math.abs(2 * ((phase) % 1) - 1) - 1;
      else if (wave === 'saw') v = 2 * (phase % 1) - 1;
      else if (wave === 'soft') v = Math.sin(2 * Math.PI * phase) * 0.7 + Math.sin(4 * Math.PI * phase) * 0.2 + Math.sin(6 * Math.PI * phase) * 0.08;
      else v = Math.sin(2 * Math.PI * phase);
      if (detune) v = (v + Math.sin(2 * Math.PI * (freq * (1 + detune)) * t)) * 0.5;
      const s = v * amp * env;
      const idx = start + k;
      this.add(idx, s * gl, s * gr);
    }
  }
  pluck(startSec, freq, amp, pan, decay = 0.22) {
    const start = Math.floor(startSec * SR);
    const n = Math.floor(decay * 5 * SR);
    const gl = Math.cos(pan * Math.PI / 2), gr = Math.sin(pan * Math.PI / 2);
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      const env = Math.exp(-t / decay);
      const ph = freq * t;
      const v = (Math.sin(2 * Math.PI * ph) * 0.6 + Math.sin(4 * Math.PI * ph) * 0.25 * Math.exp(-t / (decay * 0.5)) + Math.sin(6 * Math.PI * ph) * 0.1) * amp * env;
      this.add(start + k, v * gl, v * gr);
    }
  }
  kick(startSec, amp = 0.9) {
    const start = Math.floor(startSec * SR), n = Math.floor(0.28 * SR);
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      const f = 46 + 110 * Math.exp(-t * 32);
      const env = Math.exp(-t * 13);
      const s = Math.sin(2 * Math.PI * f * t) * amp * env;
      this.add(start + k, s, s);
    }
  }
  snare(startSec, amp = 0.35, seed = 1) {
    const rnd = rng(seed);
    const start = Math.floor(startSec * SR), n = Math.floor(0.22 * SR);
    let lp = 0;
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      const env = Math.exp(-t * 26);
      const noise = rnd() * 2 - 1;
      lp = lp + 0.5 * (noise - lp);
      const hp = noise - lp;
      const body = Math.sin(2 * Math.PI * 185 * t) * 0.4 * Math.exp(-t * 30);
      const s = (hp * 0.7 + body) * amp * env;
      this.add(start + k, s * 0.9, s);
    }
  }
  hat(startSec, amp = 0.12, open = false, seed = 3) {
    const rnd = rng(seed);
    const start = Math.floor(startSec * SR), n = Math.floor((open ? 0.16 : 0.055) * SR);
    let hp = 0, prev = 0;
    for (let k = 0; k < n; k++) {
      const t = k / SR;
      const env = Math.exp(-t * (open ? 18 : 70));
      const noise = rnd() * 2 - 1;
      hp = 0.7 * (hp + noise - prev); prev = noise;
      const s = hp * amp * env;
      this.add(start + k, s * 0.8, s);
    }
  }
  // master: gentle soft-clip + echo on send buffer, writes stereo 16-bit WAV
  writeWav(file) {
    const peak = Math.max(0.001, ...samplePeaks(this.L, this.R));
    const gain = 0.82 / peak;
    const n = this.len;
    const buf = Buffer.alloc(44 + n * 4);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
    buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
    buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
    buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
    for (let i = 0; i < n; i++) {
      const l = Math.tanh(this.L[i] * gain * 1.05) * 0.92;
      const r = Math.tanh(this.R[i] * gain * 1.05) * 0.92;
      buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(l * 32767))), 44 + i * 4);
      buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(r * 32767))), 46 + i * 4);
    }
    fs.writeFileSync(file, buf);
  }
}
function samplePeaks(L, R) {
  const out = [0, 0, 0, 0, 0, 0, 0, 0];
  const step = Math.max(1, Math.floor(L.length / 40000));
  for (let i = 0, j = 0; i < L.length; i += step, j++) out[j % 8] = Math.max(out[j % 8], Math.abs(L[i]), Math.abs(R[i]));
  return out;
}

const CHORDS = {
  maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], add9: [0, 4, 7, 14], min9: [0, 3, 7, 10, 14],
  sus2: [0, 2, 7, 12], maj9: [0, 4, 7, 11, 14], min6: [0, 3, 7, 9], dom7: [0, 4, 7, 10],
};
const SCALES = { minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11], dorian: [0, 2, 3, 5, 7, 9, 10] };

function renderSong(def, outFile) {
  const t = new Track(def.bars, def.bpm);
  const rnd = rng(def.seed);
  const [outro] = [t];
  const scale = SCALES[def.scale] || SCALES.minor;
  const beat = t.beat;
  const chordLen = def.chordLen || 2; // bars per chord
  const prog = def.prog;

  const chordAt = (bar) => {
    const idx = Math.floor(bar / chordLen) % prog.length;
    const root = def.root + prog[idx];
    return { root, notes: (CHORDS[def.quality || 'min9'] || CHORDS.min9).map((n) => root + n) };
  };

  for (let bar = 0; bar < def.bars; bar++) {
    const c = chordAt(bar);
    const barStart = bar * 4 * beat;
    // Pad: slow swelling chord
    c.notes.forEach((m, k) => {
      const f = mtof(m);
      const panL = 0.38 + (k % 2) * 0.24;
      t.tone(barStart, 4 * beat + 0.35, f / 2, def.padGain ?? 0.1, 'soft', panL, 0.35, 0.7);
      t.tone(barStart, 4 * beat + 0.2, f, (def.padGain ?? 0.1) * 0.55, 'tri', 1 - panL, 0.5, 0.8);
    });
    // Bass: root on beat 1 and push on "and of 2"
    const bassF = mtof(c.root - 12);
    const bassPat = def.bassPat || [0, 1.5, 2.5, 3.5];
    bassPat.forEach((b, k) => {
      const f = bassF * (k === 2 ? 1.5 : 1);
      t.tone(barStart + b * beat, beat * (k === 0 ? 1.25 : 0.55), f, 0.24, 'sine', 0.5, 0.008, 0.12);
      t.tone(barStart + b * beat, beat * (k === 0 ? 1.0 : 0.4), f, 0.08, 'tri', 0.5, 0.01, 0.1);
    });
    // Arpeggio / melody using scale tones, seeded per bar
    const arpNotes = def.arpPattern || [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 4, 2, 3, 1, 2, 0];
    const step = def.arpStep || 0.25; // beats per arp note
    const count = Math.floor(4 / step);
    for (let s = 0; s < count; s++) {
      const pattern = arpNotes[(bar * count + s) % arpNotes.length];
      const oct = pattern >= 4 ? 1 : 0;
      const scaleIdx = (pattern % 4) * 2 + (bar % 2);
      const deg = scale[scaleIdx % scale.length] + (bar % 4 === 3 ? 12 : 0) + oct * 12;
      const note = def.root + 12 + deg + (def.arpShift || 0);
      const prob = def.arpDensity ?? 0.82;
      if (rnd() > prob && s % 2 === 1) continue;
      const pan = 0.25 + rnd() * 0.5;
      t.pluck(barStart + s * step * beat, mtof(note), (def.arpGain ?? 0.16) * (0.8 + rnd() * 0.4), pan, def.arpDecay ?? 0.2);
    }
    // Counter melody occasionally
    if (def.lead && bar >= 4 && bar % 2 === 0) {
      const n = def.lead[(bar / 2) % def.lead.length];
      const start = barStart;
      t.tone(start, 4 * beat, mtof(def.root + 12 + n), 0.085, 'tri', 0.42, 0.12, 0.5, 0.004);
      t.tone(start + 2 * beat, 2 * beat, mtof(def.root + 12 + n + (def.scale === 'major' ? 4 : 3)), 0.07, 'tri', 0.58, 0.15, 0.4, 0.004);
    }
    // Drums
    const style = def.drums || 'lo-fi';
    if (style === 'lo-fi') {
      t.kick(barStart, 0.85);
      t.kick(barStart + 2.5 * beat, 0.62);
      if (bar % 2 === 1) t.kick(barStart + 1.75 * beat, 0.35);
      t.snare(barStart + beat, 0.22, def.seed + bar);
      t.snare(barStart + 3 * beat, 0.26, def.seed + bar + 1);
      for (let h = 0; h < 8; h++) t.hat(barStart + h * 0.5 * beat, h % 2 ? 0.07 : 0.1, false, def.seed + bar + h);
    } else if (style === 'house') {
      for (let k = 0; k < 4; k++) t.kick(barStart + k * beat, 0.8);
      t.hat(barStart + 1.5 * beat, 0.11, true, bar + 4);
      t.hat(barStart + 3.5 * beat, 0.11, true, bar + 5);
      for (let h = 0; h < 4; h++) t.hat(barStart + h * 0.5 * beat, 0.055, false, bar + h);
      t.snare(barStart + beat, 0.1, bar + 2);
      t.snare(barStart + 3 * beat, 0.1, bar + 3);
    } else if (style === 'chill') {
      t.kick(barStart, 0.6);
      t.kick(barStart + 1.75 * beat, 0.4);
      t.snare(barStart + 3 * beat, 0.14, bar + 9);
      for (let h = 0; h < 8; h++) t.hat(barStart + h * 0.5 * beat, 0.06, false, bar + h);
    } else if (style === 'ambient') {
      if (bar % 4 === 0) t.kick(barStart, 0.45);
      for (let h = 0; h < 4; h++) t.hat(barStart + h * beat + 0.5 * beat, 0.035, false, bar + h);
    }
  }
  // Fade in/out + note tail: trim [fadeIn, bars*4*beat + 1.2s]
  const total = Math.floor((def.bars * 4 * beat + 1.2) * SR);
  const L = outro.L.slice(0, total), R = outro.R.slice(0, total);
  const fin = Math.floor(0.25 * SR), fout = Math.floor(2.0 * SR);
  for (let i = 0; i < total; i++) {
    const g = i < fin ? i / fin : i > total - fout ? (total - i) / fout : 1;
    L[i] *= g; R[i] *= g;
  }
  const trimmed = { bpm: t.bpm, len: total, L, R };
  trimmed.writeWav = Track.prototype.writeWav.bind(trimmed);
  const wavFile = outFile.replace(/\.mp3$/, '.wav');
  trimmed.writeWav(wavFile);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wavFile, '-codec:a', 'libmp3lame', '-b:a', '128k', '-metadata', `title=${def.title}`, '-metadata', `artist=${def.artistName}`, '-metadata', `album=${def.albumName}`, '-metadata', `genre=${def.genre}`, outFile]);
  fs.unlinkSync(wavFile);
  return +(total / SR).toFixed(1);
}

// ------------------------------------------------------------------ artwork
function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
function svgCover({ palette, seed, title, sub, style = 0 }) {
  const rnd = rng(seed);
  const [a, b, c] = palette;
  let shapes = '';
  const count = 7 + Math.floor(rnd() * 5);
  for (let i = 0; i < count; i++) {
    const cx = rnd() * 640, cy = rnd() * 640;
    const r = 60 + rnd() * 260;
    const fill = [a, b, c, '#ffffff'][Math.floor(rnd() * 4)];
    const op = (0.10 + rnd() * 0.38).toFixed(2);
    if (style % 3 === 0) shapes += `<circle cx="${cx.toFixed(0)}" cy="${cy.toFixed(0)}" r="${r.toFixed(0)}" fill="${fill}" opacity="${op}"/>`;
    else if (style % 3 === 1) shapes += `<rect x="${(cx - r / 2).toFixed(0)}" y="${(cy - r / 2).toFixed(0)}" width="${r.toFixed(0)}" height="${r.toFixed(0)}" rx="${(r * 0.28).toFixed(0)}" fill="${fill}" opacity="${op}" transform="rotate(${(rnd() * 45).toFixed(0)} ${cx.toFixed(0)} ${cy.toFixed(0)})"/>`;
    else shapes += `<path d="M ${cx.toFixed(0)} ${(cy - r).toFixed(0)} Q ${(cx + r).toFixed(0)} ${cy.toFixed(0)} ${cx.toFixed(0)} ${(cy + r).toFixed(0)} Q ${(cx - r).toFixed(0)} ${cy.toFixed(0)} ${cx.toFixed(0)} ${(cy - r).toFixed(0)} Z" fill="${fill}" opacity="${op}"/>`;
  }
  const bars = Array.from({ length: 24 }, (_, i) => {
    const h = 20 + Math.abs(Math.sin(i * 1.7 + seed)) * 90;
    return `<rect x="${60 + i * 22}" y="${560 - h}" width="10" height="${h}" rx="5" fill="#fff" opacity="0.55"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640" viewBox="0 0 640 640">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="0.55" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></linearGradient>
<radialGradient id="r" cx="0.25" cy="0.2" r="0.9"><stop offset="0" stop-color="#fff" stop-opacity="0.42"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<filter id="blur"><feGaussianBlur stdDeviation="26"/></filter>
</defs>
<rect width="640" height="640" fill="url(#g)"/>
<g filter="url(#blur)">${shapes}</g>
<rect width="640" height="640" fill="url(#r)"/>
<rect x="40" y="40" width="560" height="560" rx="32" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="2"/>
<g opacity="0.85">${bars}</g>
<rect x="0" y="440" width="640" height="200" fill="url(#shade)"/>
<linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.45"/></linearGradient>
<text x="64" y="440" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="44" fill="#ffffff">${esc(title)}</text>
<text x="64" y="484" font-family="DejaVu Sans, Arial, sans-serif" font-size="24" fill="#ffffff" fill-opacity="0.86">${esc(sub)}</text>
<text x="600" y="104" text-anchor="end" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="26" fill="#ffffff" fill-opacity="0.9">MOOD</text>
</svg>`;
}
function svgArtist({ palette, seed, name }) {
  const rnd = rng(seed);
  const [a, b, c] = palette;
  const shapes = Array.from({ length: 9 }, (_, i) => {
    const cx = rnd() * 512, cy = rnd() * 512, r = 50 + rnd() * 210;
    const fill = [a, b, c, '#fff'][i % 4];
    return `<circle cx="${cx.toFixed(0)}" cy="${cy.toFixed(0)}" r="${r.toFixed(0)}" fill="${fill}" opacity="${(0.14 + rnd() * 0.35).toFixed(2)}"/>`;
  }).join('');
  const initials = name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${c}"/></linearGradient>
<filter id="b"><feGaussianBlur stdDeviation="22"/></filter></defs>
<rect width="512" height="512" fill="url(#g)"/><g filter="url(#b)">${shapes}</g>
<circle cx="256" cy="256" r="196" fill="none" stroke="#fff" stroke-opacity="0.35" stroke-width="3"/>
<text x="256" y="300" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="140" fill="#fff" fill-opacity="0.95">${initials}</text>
</svg>`;
}
function rasterize(svg, png, size) {
  const tmp = png.replace(/\.png$/, '.svg');
  fs.writeFileSync(tmp, svg);
  try {
    execFileSync('convert', ['-background', 'none', '-density', '96', tmp, '-resize', `${size}x${size}`, png]);
  } catch (e) {
    execFileSync('convert', ['-size', `${size}x${size}`, `gradient:#ffb347-#5a2d0c`, png]);
  }
  fs.unlinkSync(tmp);
  return png;
}

// ------------------------------------------------------------------ catalogue
const paletteDefs = {
  sunrise: ['#ffb347', '#ff7a3d', '#6d2f12'],
  dusk: ['#ff8f6b', '#c2416b', '#2a1638'],
  amber: ['#ffd56b', '#e0812f', '#3d1c0c'],
  honey: ['#ffe08a', '#d98b3a', '#59320f'],
  rose: ['#ffb0a3', '#d3587a', '#2f1740'],
  ocean: ['#7fd1c8', '#2a7d8c', '#12223a'],
  velvet: ['#b691ff', '#6a3fd1', '#1d1038'],
  ember: ['#ff9d5c', '#b3392e', '#2a100e'],
  mint: ['#a6e3c8', '#3c9478', '#123028'],
  sand: ['#f6d7a7', '#b9814f', '#3d2412'],
  coral: ['#ffb7a0', '#ff6b7a', '#401a2c'],
  night: ['#8fb4ff', '#3d5ac9', '#0f1633'],
};

const artists = [
  { slug: 'luna-vale', name: 'Luna Vale', genre: 'Dream Pop', palette: 'rose', bio: 'Warm sunlit dream-pop from the coast — hazy guitars, soft-focus synths and songs built for the last hour of daylight.' },
  { slug: 'kairo-moss', name: 'Kairo Moss', genre: 'Lo-fi House', palette: 'amber', bio: 'Producer crafting dusty house grooves, tape-soaked keys and late-night windows-down rhythms.' },
  { slug: 'sofia-mira', name: 'Sofia Mira', genre: 'Neo Soul', palette: 'ember', bio: 'Neo-soul songwriter with velvet vocals, honest lyrics and a band that grooves like sunset traffic.' },
  { slug: 'north-tides', name: 'North Tides', genre: 'Electronic', palette: 'ocean', bio: 'Cinematic electronic duo blending analog arps with big-room warmth and slow-burning crescendos.' },
  { slug: 'the-slow-hours', name: 'The Slow Hours', genre: 'Indie Chill', palette: 'honey', bio: 'Indie quartet making unhurried, golden-hour records about long drives and quiet towns.' },
];

const albums = [
  { slug: 'golden-static', title: 'Golden Static', artist: 'luna-vale', palette: 'rose', year: '2026', genre: 'Dream Pop', description: 'A sun-drenched EP about letting the evening take over.' },
  { slug: 'tape-sunrise', title: 'Tape Sunrise', artist: 'kairo-moss', palette: 'amber', year: '2026', genre: 'Lo-fi House', description: 'Dusty drum machines and warm tape loops recorded at dawn.' },
  { slug: 'velvet-morning', title: 'Velvet Morning', artist: 'sofia-mira', palette: 'ember', year: '2025', genre: 'Neo Soul', description: 'Soulful grooves for slow mornings and second coffees.' },
  { slug: 'tidal-lights', title: 'Tidal Lights', artist: 'north-tides', palette: 'ocean', year: '2026', genre: 'Electronic', description: 'Shimmering electronics that move like the tide.' },
  { slug: 'slow-gold', title: 'Slow Gold', artist: 'the-slow-hours', palette: 'honey', year: '2025', genre: 'Indie Chill', description: 'Six songs recorded in a cabin during the longest evening of the year.' },
];

const trackDefs = [
  { slug: 'sunset-saturation', title: 'Sunset Saturation', album: 'golden-static', genre: 'Dream Pop', mood: 'Warm', bpm: 96, root: 57, scale: 'major', quality: 'maj9', prog: [0, 4, -3, -5], bars: 18, chordLen: 2, seed: 11, drums: 'chill', arpDecay: 0.28, arpGain: 0.14, lead: [7, 9, 7, 4], padGain: 0.12 },
  { slug: 'honey-haze', title: 'Honey Haze', album: 'golden-static', genre: 'Dream Pop', mood: 'Romantic', bpm: 90, root: 55, scale: 'major', quality: 'add9', prog: [0, -3, 4, -5], bars: 16, chordLen: 2, seed: 23, drums: 'ambient', arpDecay: 0.32, arpGain: 0.12, lead: [12, 9, 7, 11], padGain: 0.15 },
  { slug: 'daylight-drift', title: 'Daylight Drift', album: 'golden-static', genre: 'Dream Pop', mood: 'Sunny', bpm: 108, root: 59, scale: 'major', quality: 'maj7', prog: [0, 5, -2, 3], bars: 16, chordLen: 2, seed: 37, drums: 'chill', arpDecay: 0.2, arpGain: 0.15, lead: [4, 7, 9, 12], padGain: 0.1 },
  { slug: 'tape-sunrise', title: 'Tape Sunrise', album: 'tape-sunrise', genre: 'Lo-fi House', mood: 'Dance', bpm: 114, root: 52, scale: 'dorian', quality: 'min9', prog: [0, 5, -2, 3], bars: 20, chordLen: 2, seed: 41, drums: 'house', arpDecay: 0.18, arpGain: 0.13, padGain: 0.11, bassPat: [0, 1, 2, 3, 3.5] },
  { slug: 'dusty-keys', title: 'Dusty Keys', album: 'tape-sunrise', genre: 'Lo-fi House', mood: 'Chill', bpm: 110, root: 50, scale: 'minor', quality: 'min7', prog: [0, 3, -4, -1], bars: 18, chordLen: 2, seed: 53, drums: 'house', arpDecay: 0.22, arpGain: 0.14, padGain: 0.1 },
  { slug: 'velvet-morning', title: 'Velvet Morning', album: 'velvet-morning', genre: 'Neo Soul', mood: 'Smooth', bpm: 84, root: 54, scale: 'dorian', quality: 'min9', prog: [0, 5, 2, -3], bars: 16, chordLen: 2, seed: 61, drums: 'lo-fi', arpDecay: 0.25, arpGain: 0.12, lead: [10, 7, 12, 10], padGain: 0.13, bassPat: [0, 2.5, 3.25] },
  { slug: 'sunday-soul', title: 'Sunday Soul', album: 'velvet-morning', genre: 'Neo Soul', mood: 'Smooth', bpm: 88, root: 56, scale: 'minor', quality: 'min6', prog: [0, -4, 1, 5], bars: 16, chordLen: 2, seed: 71, drums: 'lo-fi', arpDecay: 0.26, arpGain: 0.12, padGain: 0.12, lead: [7, 12, 10, 7] },
  { slug: 'tidal-lights', title: 'Tidal Lights', album: 'tidal-lights', genre: 'Electronic', mood: 'Energetic', bpm: 118, root: 53, scale: 'minor', quality: 'min7', prog: [0, -2, 3, 5], bars: 20, chordLen: 1, seed: 83, drums: 'house', arpDecay: 0.16, arpGain: 0.15, padGain: 0.1, arpStep: 0.25 },
  { slug: 'afterglow', title: 'Afterglow', album: 'tidal-lights', genre: 'Electronic', mood: 'Dreamy', bpm: 100, root: 57, scale: 'minor', quality: 'min9', prog: [0, 4, -3, -5], bars: 18, chordLen: 2, seed: 97, drums: 'ambient', arpDecay: 0.3, arpGain: 0.13, padGain: 0.15, lead: [12, 15, 14, 12] },
  { slug: 'slow-gold', title: 'Slow Gold', album: 'slow-gold', genre: 'Indie Chill', mood: 'Warm', bpm: 92, root: 55, scale: 'major', quality: 'maj7', prog: [0, -5, 4, 2], bars: 16, chordLen: 2, seed: 101, drums: 'chill', arpDecay: 0.24, arpGain: 0.14, lead: [7, 4, 9, 7], padGain: 0.12 },
  { slug: 'porch-light', title: 'Porch Light', album: 'slow-gold', genre: 'Indie Chill', mood: 'Chill', bpm: 86, root: 53, scale: 'major', quality: 'sus2', prog: [0, 4, -3, 2], bars: 16, chordLen: 2, seed: 113, drums: 'lo-fi', arpDecay: 0.26, arpGain: 0.13, padGain: 0.13 },
  { slug: 'last-rerun', title: 'Last Rerun', album: 'slow-gold', genre: 'Indie Chill', mood: 'Nostalgic', bpm: 98, root: 57, scale: 'dorian', quality: 'min9', prog: [0, 3, -4, -2], bars: 16, chordLen: 2, seed: 127, drums: 'chill', arpDecay: 0.22, arpGain: 0.14, padGain: 0.11, lead: [9, 7, 12, 9] },
];

console.log('Rendering covers and artist images...');
for (const ar of artists) {
  const pal = paletteDefs[ar.palette];
  rasterize(svgArtist({ palette: pal, seed: ar.name.length * 97, name: ar.name }), path.join(artistDir, `${ar.slug}.png`), 512);
  ar.imageUrl = `/media/artists/${ar.slug}.png`;
  ar.palette = pal;
}
for (const al of albums) {
  const pal = paletteDefs[al.palette];
  const artistName = artists.find((a) => a.slug === al.artist).name;
  rasterize(svgCover({ palette: pal, seed: al.slug.length * 211, title: al.title, sub: artistName, style: al.title.length }), path.join(coverDir, `${al.slug}.png`), 640);
  al.artworkUrl = `/media/covers/${al.slug}.png`;
  al.palette = pal;
}

console.log('Synthesising tracks (this takes a moment)...');
const tracks = [];
let i = 0;
for (const td of trackDefs) {
  const al = albums.find((x) => x.slug === td.album);
  const ar = artists.find((a) => a.slug === al.artist);
  const out = path.join(audioDir, `${td.slug}.mp3`);
  const duration = renderSong({ ...td, artistName: ar.name, albumName: al.title }, out);
  tracks.push({
    slug: td.slug, title: td.title, artistSlug: ar.slug, albumSlug: al.slug, genre: td.genre, mood: td.mood,
    duration, audioUrl: `/media/audio/${td.slug}.mp3`, artworkUrl: al.artworkUrl,
    plays: 12000 + ((i * 7919) % 88000), isFeatured: i < 5 ? 1 : 0, releaseDate: `${al.year}-0${(i % 9) + 1}-12`,
    palette: al.palette,
  });
  console.log(`  ${++i}/${trackDefs.length} ${td.title} (${duration}s)`);
}

// Preview artwork JSON file for the default "MOOD Radio" visual
const catalog = {
  generatedAt: new Date().toISOString(),
  artists: artists.map(({ slug, name, genre, bio, imageUrl, palette }) => ({ slug, name, genre, bio, imageUrl, palette })),
  albums: albums.map(({ slug, title, artist, year, genre, description, artworkUrl, palette }) => ({ slug, title, artistSlug: artist, releaseDate: `${year}-05-20`, genre, description, artworkUrl, palette })),
  tracks,
};
fs.mkdirSync(path.join(root, 'data'), { recursive: true });
fs.writeFileSync(path.join(root, 'data', 'catalog.json'), JSON.stringify(catalog, null, 2));
console.log(`Catalogue written: ${artists.length} artists, ${albums.length} albums, ${tracks.length} tracks, total ${(tracks.reduce((a, b) => a + b.duration, 0) / 60).toFixed(1)} min.`);
