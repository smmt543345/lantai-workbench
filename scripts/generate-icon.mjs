import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * t;
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function sdRoundBox(x, y, bx, by, r) {
  const qx = Math.abs(x) - bx + r;
  const qy = Math.abs(y) - by + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegTaper(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const t = clamp((wx * vx + wy * vy) / (vx * vx + vy * vy), 0, 1);
  return { d: Math.hypot(px - (ax + t * vx), py - (ay + t * vy)), t };
}

function qCurve(p0, p1, p2, steps = 28) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    pts.push([u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]]);
  }
  return pts;
}

const curveL = qCurve([23.2, 17.8], [25.8, 21.3], [28.7, 24.3]);
const curveR = qCurve([40.8, 17.8], [38.2, 21.3], [35.3, 24.3]);

const segments = [];
for (let i = 1; i < curveL.length; i++) {
  const r0 = mix(0.95, 1.9, (i - 1) / (curveL.length - 1));
  const r1 = mix(0.95, 1.9, i / (curveL.length - 1));
  segments.push({ a: curveL[i - 1], b: curveL[i], r0, r1, taper: true });
  segments.push({ a: curveR[i - 1], b: curveR[i], r0, r1, taper: true });
}
segments.push({ a: [22.4, 30.8], b: [41.6, 30.8], r: 2.0, taper: false });
segments.push({ a: [20.8, 37.5], b: [43.2, 37.5], r: 2.1, taper: false });
segments.push({ a: [18.8, 44.2], b: [45.2, 44.2], r: 2.15, taper: false });

function monoCoverage(px, py) {
  let best = 0;
  for (const s of segments) {
    const { d, t } = sdSegTaper(px, py, s.a[0], s.a[1], s.b[0], s.b[1]);
    const r = s.taper ? mix(s.r0, s.r1, t) : s.r;
    const cov = clamp((r - d) / 0.3 + 0.5, 0, 1);
    if (cov > best) best = cov;
    if (best >= 0.999) break;
  }
  return best;
}

const C1 = hex('#c86b43'), C2 = hex('#a64728'), C3 = hex('#7a2b18'), WHITE = hex('#fff5e8');

function renderPng(size) {
  const subs = size <= 32 ? 4 : 3;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < subs; sy++) {
        for (let sx = 0; sx < subs; sx++) {
          const px = ((x + (sx + 0.5) / subs) / size) * 64;
          const py = ((y + (sy + 0.5) / subs) / size) * 64;
          const d = sdRoundBox(px - 32, py - 32, 29, 29, 15.5);
          const cov = clamp((0.7 - d) / 1.1, 0, 1);
          if (cov <= 0) continue;

          const t = clamp((px * 0.5 + py * 0.5 - 6) / 56, 0, 1);
          let cr = t < 0.5 ? mix(C1[0], C2[0], t * 2) : mix(C2[0], C3[0], (t - 0.5) * 2);
          let cg = t < 0.5 ? mix(C1[1], C2[1], t * 2) : mix(C2[1], C3[1], (t - 0.5) * 2);
          let cb = t < 0.5 ? mix(C1[2], C2[2], t * 2) : mix(C2[2], C3[2], (t - 0.5) * 2);

          // 左上釉面高光
          const glow = Math.exp(-((px - 22) ** 2 + (py - 13) ** 2) / 640) * 0.27;
          cr = mix(cr, 255, glow); cg = mix(cg, 240, glow); cb = mix(cb, 220, glow);

          // 外圈釉面高光细边
          const rim = clamp(1 - Math.abs(d + 1.2) / 0.85, 0, 1) * 0.28;
          cr = mix(cr, 255, rim); cg = mix(cg, 255, rim); cb = mix(cb, 255, rim);

          // 内框细线与玻璃底
          const di = sdRoundBox(px - 32, py - 32, 21, 21, 10.5);
          if (di < 0) { cr = mix(cr, 255, 0.045); cg = mix(cg, 255, 0.045); cb = mix(cb, 255, 0.045); }
          const ring = clamp((0.75 - Math.abs(di)) / 0.55 + 0.5, 0, 1) * 0.36;
          if (ring > 0) { cr = mix(cr, 246, ring); cg = mix(cg, 249, ring); cb = mix(cb, 255, ring); }

          // 字形投影与主笔画
          const shadow = monoCoverage(px, py - 1.4) * 0.32;
          if (shadow > 0) {
            cr = mix(cr, 7, shadow); cg = mix(cg, 22, shadow); cb = mix(cb, 54, shadow);
          }
          const m = monoCoverage(px, py);
          if (m > 0) { cr = mix(cr, WHITE[0], m); cg = mix(cg, WHITE[1], m); cb = mix(cb, WHITE[2], m); }

          r += cr * cov; g += cg * cov; b += cb * cov; a += cov;
        }
      }
      const total = subs * subs;
      const idx = (y * size + x) * 4;
      out[idx] = Math.round(r / total);
      out[idx + 1] = Math.round(g / total);
      out[idx + 2] = Math.round(b / total);
      out[idx + 3] = Math.round((a / total) * 255);
    }
  }

  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    out.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map(renderPng);
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(pngs.length, 4);
let offset = 6 + sizes.length * 16;
const entries = [];
sizes.forEach((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s;
  e[2] = 0; e[3] = 0;
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(pngs[i].length, 8);
  e.writeUInt32LE(offset, 12);
  offset += pngs[i].length;
  entries.push(e);
});
const ico = Buffer.concat([header, ...entries, ...pngs]);

fs.mkdirSync('assets', { recursive: true });
fs.mkdirSync('public', { recursive: true });
fs.writeFileSync('assets/lantai.ico', ico);
fs.writeFileSync('assets/lantai-warm.ico', ico);
fs.writeFileSync('public/lantai-icon.ico', ico);
fs.writeFileSync('public/lantai-icon.png', pngs[pngs.length - 1]);
console.log('Generated ICO sizes:', sizes.join(','), 'bytes:', ico.length, 'PNG256:', pngs[pngs.length - 1].length);
