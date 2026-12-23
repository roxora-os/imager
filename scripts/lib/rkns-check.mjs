// Would the boot ROM start this block? Written from the format alone ("struct
// header0_info_v2" and "struct image_entry" in U-Boot's tools/rkcommon.c) with
// Node's own SHA-256, so that it cannot share a mistake with
// src/maskrom/loader-block.ts. For the tests and scripts/check-loader.mjs.
import { createHash } from 'node:crypto';

const sha = (b) => createHash('sha256').update(b).digest();

/** Null when every checksum is right, else what is wrong. */
export function blockProblem(block) {
  const b = Buffer.from(block);
  if (b.length < 2048 || b.toString('latin1', 0, 4) !== 'RKNS') return 'no RKNS header';
  const hashAt = b.readUInt16LE(8) * 4;
  const images = b.readUInt16LE(10);
  if (b.readUInt32LE(12) !== 1) return 'not SHA-256';
  if (!sha(b.subarray(0, hashAt)).equals(b.subarray(hashAt, hashAt + 32))) return 'the header does not match';
  if (images < 1 || images > 4) return `${images} parts`;
  for (let i = 0; i < images; i++) {
    const e = b.subarray(120 + 88 * i, 120 + 88 * (i + 1));
    const offset = e.readUInt16LE(0) * 512;
    const data = b.subarray(offset, offset + e.readUInt16LE(2) * 512);
    if (data.length !== e.readUInt16LE(2) * 512 || !sha(data).equals(e.subarray(24, 56))) return `part ${i + 1} does not match`;
  }
  return null;
}

/** RC4 with Rockchip's fixed key, started again for every sector. */
function rc4(sector) {
  const key = [124, 78, 3, 4, 85, 5, 9, 7, 45, 44, 123, 56, 23, 13, 23, 17];
  const s = [...Array(256).keys()];
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % 16]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  const out = Buffer.from(sector);
  for (let x = 0, i = 0, j = 0; x < out.length; x++) {
    i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]];
    out[x] ^= s[(s[i] + s[j]) & 255];
  }
  return out;
}

/** The storage parts of an "LDR " loader file, decoded, by their names. */
export function storageParts(file) {
  const b = Buffer.from(file);
  const count = b[37];
  const table = b.readUInt32LE(38);
  return Array.from({ length: count }, (_x, i) => {
    const e = b.subarray(table + i * b[42], table + (i + 1) * b[42]);
    const stored = b.subarray(e.readUInt32LE(45), e.readUInt32LE(45) + e.readUInt32LE(49));
    const data = Buffer.concat(Array.from({ length: stored.length / 512 }, (_y, k) => rc4(stored.subarray(k * 512, (k + 1) * 512))));
    return { name: e.toString('utf16le', 5, 45).split('\0')[0], data };
  });
}
