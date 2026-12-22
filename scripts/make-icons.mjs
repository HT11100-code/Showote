// Generates the PWA / home-screen icons as PNG files with no external dependencies.
// Design: rounded purple square with a white page and three text lines.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
mkdirSync(outDir, { recursive: true });

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function png(size, { rounded }) {
  const bg = [91, 75, 183];
  const fg = [255, 255, 255];
  const line = [196, 188, 238];
  const s = size;
  const radius = rounded ? s * 0.22 : 0;
  // Page rectangle and folded corner
  const px0 = s * 0.28, px1 = s * 0.72, py0 = s * 0.2, py1 = s * 0.8, fold = s * 0.12;
  const lines = [0.42, 0.53, 0.64].map((y) => [s * y, s * (y + 0.045)]);

  const raw = Buffer.alloc((s * 4 + 1) * s);
  for (let y = 0; y < s; y++) {
    raw[y * (s * 4 + 1)] = 0;
    for (let x = 0; x < s; x++) {
      let a = 255;
      if (radius) {
        const cx = Math.min(Math.max(x + 0.5, radius), s - radius);
        const cy = Math.min(Math.max(y + 0.5, radius), s - radius);
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        a = d > radius ? 0 : d > radius - 1 ? Math.round((radius - d) * 255) : 255;
      }
      let c = bg;
      const inPage = x >= px0 && x < px1 && y >= py0 && y < py1 && !(x > px1 - fold && y < py0 + fold && x - (px1 - fold) > y - py0);
      if (inPage) {
        c = fg;
        if (x >= px0 + s * 0.08 && x < px1 - s * 0.08 && lines.some(([a0, a1]) => y >= a0 && y < a1)) c = line;
      }
      const o = y * (s * 4 + 1) + 1 + x * 4;
      raw[o] = c[0];
      raw[o + 1] = c[1];
      raw[o + 2] = c[2];
      raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(s, 0);
  ihdr.writeUInt32BE(s, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// iOS rounds home-screen icons itself, so the apple-touch-icon is a full square.
writeFileSync(join(outDir, 'apple-touch-icon.png'), png(180, { rounded: false }));
writeFileSync(join(outDir, 'icon-192.png'), png(192, { rounded: true }));
writeFileSync(join(outDir, 'icon-512.png'), png(512, { rounded: false }));
console.log('icons written to', outDir);
