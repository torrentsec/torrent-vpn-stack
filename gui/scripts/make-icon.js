'use strict';

/*
 * Draw the app icon: a white shield holding a download arrow, on a rounded
 * square. Uses only what comes with Node.
 *
 *   node scripts/make-icon.js        writes build/icon.png (512 x 512)
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 512;
const SAMPLES = 4; // per axis in each pixel, for smooth edges
const TEAL = [0x0b, 0x5c, 0x56]; // --primary in src/renderer/styles.css
const WHITE = [0xff, 0xff, 0xff];
const TARGET = path.resolve(__dirname, '../build/icon.png');

function inSquare(x, y) {
  const [half, radius] = [232, 104];
  const dx = Math.max(Math.abs(x - 256) - (half - radius), 0);
  const dy = Math.max(Math.abs(y - 256) - (half - radius), 0);
  return dx * dx + dy * dy <= radius * radius;
}

function inShield(x, y) {
  const [top, shoulder, tip, half] = [108, 256, 416, 128];
  if (y < top || y > tip) return false;
  const t = Math.max(0, (y - shoulder) / (tip - shoulder));
  return Math.abs(x - 256) <= half * (1 - t ** 2.2);
}

function inArrow(x, y) {
  const dx = Math.abs(x - 256);
  const stem = dx <= 22 && y >= 164 && y <= 256;
  const head = y >= 246 && y <= 326 && dx <= 326 - y;
  return stem || head;
}

/** The colour at a point, or null where the icon is transparent. */
function colourAt(x, y) {
  if (!inSquare(x, y)) return null;
  return inShield(x, y) && !inArrow(x, y) ? WHITE : TEAL;
}

/** RGBA rows, each starting with PNG filter type 0 (none). */
function draw() {
  const stride = 1 + SIZE * 4;
  const rows = Buffer.alloc(stride * SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const sum = [0, 0, 0];
      let hits = 0;
      for (let i = 0; i < SAMPLES * SAMPLES; i += 1) {
        const colour = colourAt(x + ((i % SAMPLES) + 0.5) / SAMPLES, y + (Math.floor(i / SAMPLES) + 0.5) / SAMPLES);
        if (colour) {
          hits += 1;
          colour.forEach((value, channel) => { sum[channel] += value; });
        }
      }
      if (hits) {
        const alpha = Math.round((hits / (SAMPLES * SAMPLES)) * 255);
        rows.set([...sum.map((value) => Math.round(value / hits)), alpha], y * stride + 1 + x * 4);
      }
    }
  }
  return rows;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(rows) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits per channel, RGBA, no interlacing
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(path.dirname(TARGET), { recursive: true });
fs.writeFileSync(TARGET, png(draw()));
console.log(`Wrote ${path.relative(process.cwd(), TARGET)} (${SIZE} x ${SIZE})`);
