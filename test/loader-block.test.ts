// The boot loader block of a factory package (src/maskrom/loader-block.ts),
// checked against the format: the check below is written from "struct
// header0_info_v2" and "struct image_entry" of U-Boot's tools/rkcommon.c
// with Node's own SHA-256, not from the app's code and not from what
// rkdeveloptool writes. The pinned loaders of all chips go through the same
// check in scripts/check-loader.mjs, which has them from rkbin.
import { describe, expect, it } from 'vitest';
import { loaderBlock, loaderBlockProblem } from '../src/maskrom/loader-block';
import { blockProblem, storageParts } from '../scripts/lib/rkns-check.mjs';
import { rkcrc32 } from '../src/maskrom/loader-merge';
import { syntheticLoader } from './synthetic-loader';

const loader = syntheticLoader();
/** The loader with one of its bytes or names changed and its own checksum right again. */
const changed = (fn: (b: Uint8Array) => void) => {
  const b = loader.slice();
  fn(b);
  new DataView(b.buffer).setUint32(b.length - 4, rkcrc32(b.subarray(0, b.length - 4)), true);
  return b;
};

describe('the boot loader block', () => {
  it('is one the boot ROM accepts, with FlashBoost in it', () => {
    const parts = storageParts(loader);
    expect(parts.map((p: { name: string }) => p.name)).toEqual(['FlashHead', 'FlashBoost', 'FlashData', 'FlashBoot']);
    const block = loaderBlock(loader);
    expect(blockProblem(block)).toBeNull();
    expect(block.length).toBe(parts.reduce((n: number, p: { data: Uint8Array }) => n + p.data.length, 0));
  });
  it('without FlashBoost, as rkdeveloptool\'s ul writes it, is not', () => {
    const old = Buffer.concat(storageParts(loader).filter((p: { name: string }) => p.name !== 'FlashBoost').map((p: { data: Uint8Array }) => p.data));
    expect(blockProblem(old)).toMatch(/part 1/);
    expect(loaderBlockProblem(new Uint8Array(old))).toMatch(/part 1 does not match/);
  });
  it('finds every changed byte: in the header, in a part, and a part cut off', () => {
    const block = loaderBlock(loader);
    for (const at of [0x20, 0x78, 0x90, 0x600, 0x1000, block.length - 1]) {
      const b = block.slice();
      b[at] ^= 1;
      expect(loaderBlockProblem(b), at.toString(16)).not.toBeNull();
      expect(blockProblem(b), at.toString(16)).not.toBeNull();
    }
    expect(loaderBlockProblem(block.subarray(0, block.length - 4096))).toMatch(/is missing/);
  });
  it('refuses a damaged loader, one without a storage header, and a signed one', () => {
    const bad = loader.slice();
    bad[9000] ^= 1;
    expect(() => loaderBlock(bad)).toThrow(/its checksum is wrong/);
    const at = Buffer.from(loader).indexOf(Buffer.from('FlashHead', 'utf16le'));
    expect(() => loaderBlock(changed((b) => { b[at] = 0x58; }))).toThrow(/no header for the storage/);
    const data = Buffer.from(loader).readUInt32LE(at - 5 + 45);
    // The parts are stored under RC4: the same change there turns RKNS into RKSS.
    expect(() => loaderBlock(changed((b) => { b[data + 2] ^= 0x4e ^ 0x53; }))).toThrow(/signed for boards with secure boot/);
    expect(() => loaderBlock(new Uint8Array(200))).toThrow(/not a Rockchip loader/);
  });
});
