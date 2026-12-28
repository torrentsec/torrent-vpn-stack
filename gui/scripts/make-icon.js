'use strict';

/*
 * Draw the app icon (Calm Harbour): three stacked ivory chevron layers
 * forming a shield point on deep teal, with an amber signal dot.
 * Vector source: build/icon.svg — keep the geometry in step.
 * Uses only what comes with Node.
 *
 *   node scripts/make-icon.js        writes build/icon.png (512 x 512)
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const SIZE = 512;
const SAMPLES = 4; // per axis in each pixel, for smooth edges
const TEAL = [0x0b, 0x5c, 0x56]; // --primary
const IVORY = [0xf7, 0xf3, 0xea]; // --bg
const AMBER = [0xe8, 0xb3, 0x4b]; // --accent, signal dot only
const TARGET = path.resolve(__dirname, '../build/icon.png');

function inSquare(x, y) {
  const [half, radius] = [232, 104];
  const dx = Math.max(Math.abs(x - 256) - (half - radius), 0);
  const dy = Math.max(Math.abs(y - 256) - (half - radius), 0);
  return dx * dx + dy * dy <= radius * radius;
}

// Chevron layer: a downward band, top edge dipping to the centre.
function inChevron(x, y, left, right, top, depth, thick) {
  if (x < left || x > right) return false;
  const t = Math.abs(x - 256) / ((right - left) / 2);
  const edge = top + depth * (1 - t);
  return y >= edge && y <= edge + thick;
}

function blend(base, over, alpha) {
  return base.map((value, i) => Math.round(value * (1 - alpha) + over[i] * alpha));
}

/** The colour at a point, or null where the icon is transparent. */
/** The colour at a point, or null where the icon is transparent. */
function colourAt(x, y) {
  if (!inSquare(x, y)) return null;
  if ((x - 388) ** 2 + (y - 388) ** 2 <= 34 ** 2) return AMBER;
  if (inChevron(x, y, 116, 396, 132, 92, 64)) return IVORY;
  if (inChevron(x, y, 116, 396, 228, 92, 64)) return blend(TEAL, IVORY, 0.72);
  if (inChevron(x, y, 164, 348, 324, 60, 48)) return blend(TEAL, IVORY, 0.45);
  return TEAL;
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
