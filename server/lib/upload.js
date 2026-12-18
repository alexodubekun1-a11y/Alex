import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { UPLOAD_DIR, limits } from '../config.js';
import { fail } from './validate.js';

// ---------------------------------------------------------------- file sniffing
export function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'gif';
  return null; // SVG and anything else rejected (SVG can carry scripts)
}

export function sniffAudio(buf) {
  if (buf.length < 12) return null;
  const head4 = buf.subarray(0, 4).toString('ascii');
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
  if (head4 === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xfe) === 0xe2)) return 'mp3';
  if (head4 === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE') return 'wav';
  if (head4 === 'OggS') return 'ogg';
  if (head4 === 'fLaC') return 'flac';
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'm4a';
  return null;
}

// Estimated duration (seconds) without native tooling. MP3 CBR estimate + WAV header exact.
export function probeDuration(buf, ext) {
  try {
    if (ext === 'wav') {
      let off = 12;
      let byteRate = 0;
      while (off + 8 <= buf.length) {
        const id = buf.subarray(off, off + 4).toString('ascii');
        const size = buf.readUInt32LE(off + 4);
        if (id === 'fmt ' && off + 16 <= buf.length) byteRate = buf.readUInt32LE(off + 16);
        if (id === 'data') return byteRate ? Math.round(size / byteRate) : 0;
        off += 8 + size + (size % 2);
      }
      return 0;
    }
    if (ext === 'mp3') {
      let off = 0;
      if (buf.subarray(0, 3).toString('ascii') === 'ID3') {
        const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
        off = 10 + size;
      }
      // scan for first valid frame sync
      const V1_BITRATES = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
      const V2_BITRATES = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
      const SR = [44100, 48000, 32000];
      for (let i = off; i + 4 < Math.min(buf.length, off + 200000); i++) {
        if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
          const ver = (buf[i + 1] >> 3) & 3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
          const layer = (buf[i + 1] >> 1) & 3; // 1 = Layer III
          const bitrateIdx = (buf[i + 2] >> 4) & 15;
          const srIdx = (buf[i + 2] >> 2) & 3;
          if (layer !== 1 || bitrateIdx === 0 || bitrateIdx === 15 || srIdx === 3) continue;
          const table = ver === 3 ? V1_BITRATES : V2_BITRATES;
          const kbps = table[bitrateIdx];
          let sampleRate = SR[srIdx];
          if (ver === 2) sampleRate /= 2;
          if (ver === 0) sampleRate /= 4;
          const audioBytes = buf.length - i;
          // account for ID3v1 trailer
          const trailer = buf.subarray(buf.length - 128, buf.length - 125).toString('ascii') === 'TAG' ? 128 : 0;
          return Math.max(1, Math.round(((audioBytes - trailer) * 8) / (kbps * 1000)));
        }
      }
    }
  } catch { /* ignore */ }
  return 0;
}

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }

export function saveImageBuffer(buf) {
  if (!buf || buf.length > limits.imageMaxBytes) fail(413, 'image_too_large', 'Image must be under 6 MB.');
  const kind = sniffImage(buf);
  if (!kind) fail(415, 'invalid_image', 'Upload a PNG, JPEG, WEBP or GIF image.');
  const dir = ensureDir(path.join(UPLOAD_DIR, 'images'));
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}.${kind}`;
  fs.writeFileSync(path.join(dir, name), buf);
  return { url: `/media/uploads/images/${name}`, file: path.join(dir, name), kind };
}

export function saveAudioBuffer(buf, fallbackExt = '') {
  if (!buf || buf.length > limits.audioMaxBytes) fail(413, 'audio_too_large', 'Audio file must be under 150 MB.');
  let kind = sniffAudio(buf);
  if (!kind && /^(mp3|wav|ogg|flac|m4a)$/i.test(fallbackExt)) kind = fallbackExt.toLowerCase();
  if (!kind) fail(415, 'invalid_audio', 'Upload an MP3, WAV, OGG, FLAC or M4A audio file.');
  const dir = ensureDir(path.join(UPLOAD_DIR, 'audio'));
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(8).toString('hex')}.${kind}`;
  fs.writeFileSync(path.join(dir, name), buf);
  const duration = probeDuration(buf, kind);
  return { url: `/media/uploads/audio/${name}`, file: path.join(dir, name), kind, duration, bytes: buf.length };
}

export function removeUploadByUrl(url) {
  if (!url || !url.startsWith('/media/uploads/')) return;
  const rel = url.replace('/media/uploads/', '');
  const file = path.join(UPLOAD_DIR, rel);
  if (!file.startsWith(UPLOAD_DIR)) return;
  fs.promises.unlink(file).catch(() => {});
}
