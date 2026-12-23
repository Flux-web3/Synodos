// Generates the PWA icons (PNG) deterministically with no dependencies: two overlapping orbits — a
// "synodos" (meeting) — on the app's dark background. Run: node scripts/make-icons.mjs
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x += 1) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const BG = [15, 23, 42];
const A = [96, 165, 250];
const B = [52, 211, 153];
/** Coverage of a pixel by a shape, 4×4 supersampled for anti-aliasing. */
function icon(size, { maskable }) {
  const pad = maskable ? 0 : 0.06; // maskable icons fill the canvas; the safe zone is the inner 80%
  const scale = maskable ? 0.8 : 1;
  const radius = maskable ? 0 : 0.2;
  return png(size, (px, py) => {
    let bg = 0;
    let a = 0;
    let b = 0;
    for (let sy = 0; sy < 4; sy += 1)
      for (let sx = 0; sx < 4; sx += 1) {
        const x = (px + (sx + 0.5) / 4) / size;
        const y = (py + (sy + 0.5) / 4) / size;
        // Rounded-square background.
        const qx = Math.max(Math.abs(x - 0.5) - (0.5 - pad - radius), 0);
        const qy = Math.max(Math.abs(y - 0.5) - (0.5 - pad - radius), 0);
        if (
          Math.hypot(qx, qy) <= radius ||
          (radius === 0 && Math.abs(x - 0.5) <= 0.5 - pad && Math.abs(y - 0.5) <= 0.5 - pad)
        )
          bg += 1;
        const u = (x - 0.5) / scale;
        const v = (y - 0.5) / scale;
        const ring = (cx, r, w) => Math.abs(Math.hypot(u - cx, v) - r) <= w;
        if (ring(-0.1, 0.22, 0.035)) a += 1;
        if (ring(0.1, 0.22, 0.035)) b += 1;
      }
    const f = (n) => n / 16;
    const mix = (c1, c2, t) => c1.map((c, i) => Math.round(c * (1 - t) + c2[i] * t));
    let col = BG;
    col = mix(col, A, f(a));
    col = mix(col, B, f(b) * 0.85);
    return [...col, Math.round(255 * f(bg))];
  });
}

const out = new URL('../public/icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), icon(192, { maskable: false }));
writeFileSync(new URL('icon-512.png', out), icon(512, { maskable: false }));
writeFileSync(new URL('icon-maskable-512.png', out), icon(512, { maskable: true }));
writeFileSync(new URL('apple-touch-icon.png', out), icon(180, { maskable: true }));
process.stdout.write('icons written\n');
