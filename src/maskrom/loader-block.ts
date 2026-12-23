// The boot loader block at sector 64, made from the loader file of a factory
// package (MiniLoaderAll.bin): the header FlashHead and every part the file
// lists after it, each where the header says it is.
//
// The boot ROM reads the header (RKNS, "struct header0_info_v2" of U-Boot's
// tools/rkcommon.c), and starts nothing unless the SHA-256 of the header and
// of each part is right. rkdeveloptool's "ul" writes FlashHead, FlashData and
// FlashBoot only. An RK3576 loader has FlashBoost between them, so what
// follows is at the wrong place there and the board comes back in Maskrom.
// Here the finished block is checked the way the boot ROM does, before
// anything is written. From Maskrom Studio (src/woa/loader-block.ts).

import { sha256 } from '@noble/hashes/sha2.js';
import { rc4Sectors, rkcrc32 } from './loader-merge';

const SECTOR = 512;
/** Where the boot ROM looks for it on every board here. */
export const LOADER_LBA = 64;

const ENTRY_NAME_AT = 5;
const HASH_AT = 0x600;
const IMAGES_AT = 0x78;
const IMAGE_BYTES = 88;

const refuse = (why: string) => new Error(`The boot loader in this package cannot be used: ${why}.`);

/** The parts of a loader file for the storage, in the order of the file, as they go onto it. */
function flashParts(file: Uint8Array): Array<{ name: string; data: Uint8Array }> {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = file.length >= 106 ? v.getUint32(0, true) : 0;
  if (tag !== 0x2052444c && tag !== 0x544f4f42) throw refuse('it is not a Rockchip loader');
  if (rkcrc32(file.subarray(0, file.length - 4)) !== v.getUint32(file.length - 4, true)) throw refuse('its checksum is wrong');
  // Three tables: 0x471, 0x472, storage. The newer header has one byte more before them.
  for (const start of [25, 24]) {
    const at = start + 12;
    const count = file[at];
    const table = v.getUint32(at + 1, true);
    const each = file[at + 5];
    if (each < 57 || count === 0 || table < 0x40 || table + count * each > file.length) continue;
    const plain = file[start + 19] !== 0; // the chip takes no RC4: the storage gets the parts decoded
    return Array.from({ length: count }, (_x, i) => {
      const e = table + i * each;
      let name = '';
      for (let c = 0; c < 20; c++) {
        const code = v.getUint16(e + ENTRY_NAME_AT + 2 * c, true);
        if (code === 0) break;
        name += String.fromCharCode(code);
      }
      const offset = v.getUint32(e + 45, true);
      const size = v.getUint32(e + 49, true);
      if (offset + size > file.length) throw refuse(`its part ${name} lies outside the file`);
      const data = file.slice(offset, offset + size);
      if (plain) data.set(rc4Sectors(data.subarray(0, Math.floor(size / SECTOR) * SECTOR)));
      return { name, data };
    });
  }
  throw refuse('its tables cannot be read');
}

/** Why the boot ROM would not start this block, or null. */
export function loaderBlockProblem(block: Uint8Array): string | null {
  const v = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const magic = block.length >= 0x800 ? new TextDecoder('latin1').decode(block.subarray(0, 4)) : '';
  if (magic === 'RKSS') return 'it is signed for boards with secure boot, which this app does not write';
  if (magic !== 'RKNS') return 'it has no RKNS header';
  const sizeAndCount = v.getUint32(8, true);
  const count = sizeAndCount >>> 16;
  if ((sizeAndCount & 0xffff) * 4 !== HASH_AT || count < 1 || count > 4) return 'its header cannot be read';
  if ((v.getUint32(12, true) & 0xf) !== 1) return 'its header does not use SHA-256';
  const same = (data: Uint8Array, at: number) => sha256(data).every((x, i) => block[at + i] === x);
  if (!same(block.subarray(0, HASH_AT), HASH_AT)) return 'its header does not match its checksum';
  for (let i = 0; i < count; i++) {
    const at = IMAGES_AT + i * IMAGE_BYTES;
    const place = v.getUint32(at, true);
    const from = (place & 0xffff) * SECTOR;
    const to = from + (place >>> 16) * SECTOR;
    if (from < 0x800 || to <= from || to > block.length) return `its part ${i + 1} is missing`;
    if (!same(block.subarray(from, to), at + 24)) return `its part ${i + 1} does not match its checksum`;
  }
  return null;
}

/** The block for sector 64. Throws, with a sentence for the page, when the boot ROM would not start it. */
export function loaderBlock(file: Uint8Array): Uint8Array {
  const parts = flashParts(file);
  const head = parts.findIndex((p) => p.name.toLowerCase() === 'flashhead');
  if (head < 0) throw refuse('it has no header for the storage');
  const wanted = parts.slice(head).map((p) => {
    const out = new Uint8Array(Math.ceil(p.data.length / 2048) * 2048);
    out.set(p.data);
    return out;
  });
  const block = new Uint8Array(wanted.reduce((n, d) => n + d.length, 0));
  let at = 0;
  for (const d of wanted) { block.set(d, at); at += d.length; }
  const problem = loaderBlockProblem(block);
  if (problem) throw refuse(problem);
  return block;
}
