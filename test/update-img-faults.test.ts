// Two faults this app had up to 0.2.3 with a vendor's update.img, found and
// fixed in Maskrom Studio 0.4.0 (4202fc8, b75888e):
//
//   1. the boot loader was written with rkdeveloptool's "ul", which leaves a
//      part out on the RK3576: the write reported success and the board came
//      back in Maskrom mode;
//   2. over 4 GiB the high halves of sizes and offsets were not read, so
//      other data than the right one went into a partition.
//   npx vitest run test/update-img-faults.test.ts
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MESSAGE_PATTERNS } from '../src/renderer/messages';
import { translateMessage } from '../src/shared/i18n';
import { planFactory, readUpdateImage, RK3576 } from '../src/maskrom/rkfw';
import { createRunner } from '../src/maskrom/runner';
import { blockProblem, storageParts } from '../scripts/lib/rkns-check.mjs';
import { FakeBoard } from './fake-rockchip';
import { syntheticLoader } from './synthetic-loader';

const WASM_DIR = new URL('../vendor/rkdeveloptool-wasm/', import.meta.url);
const haveWasm = existsSync(new URL('rkdeveloptool.wasm', WASM_DIR));

describe('the boot loader of a factory package', () => {
  it('is one the boot ROM starts when all its parts are written', () => {
    const parts = storageParts(syntheticLoader()) as Array<{ name: string; data: Buffer }>;
    expect(parts.map((p) => p.name)).toEqual(['FlashHead', 'FlashBoost', 'FlashData', 'FlashBoot']);
    expect(blockProblem(Buffer.concat(parts.map((p) => p.data)))).toBeNull();
  });

  // Why no job may use it: the real rkdeveloptool against a pretend RK3576.
  it.skipIf(!haveWasm)('written with "ul", which reports success, is one the boot ROM refuses', async () => {
    const board = new FakeBoard({ storages: { 1: 64 << 20 }, defaultStorage: 1, loaderLooksLikeMaskrom: true });
    Object.defineProperty(globalThis.navigator, 'usb', { value: board.usb(), configurable: true });
    const mod = await import(pathToFileURL(new URL('rkdeveloptool.js', WASM_DIR).pathname).href);
    const run = await createRunner(mod.default, { log: () => {}, wasmBinary: readFileSync(new URL('rkdeveloptool.wasm', WASM_DIR)) });
    const loader = syntheticLoader();
    expect((await run.run(['db', run.writeFile('loader.bin', loader)])).code).toBe(0);
    for (let i = 0; i < 40 && (await run.run(['rfi'])).code !== 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await run.run(['ul', run.writeFile('MiniLoaderAll.bin', loader)])).code).toBe(0);
    expect(blockProblem(board.contents(1, 1 << 20, 64 * 512))).toMatch(/does not match/);
  });

  it('is not written with "ul" by the Maskrom worker', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'maskrom', 'worker.ts'), 'utf8');
    expect(src).not.toMatch(/\[\s*'ul'/);
  });
});

/**
 * The headers of a package over 4 GiB as Rockchip's packer lays it out: a 5 GiB "system" and a small "vbmeta" behind
 * it. The high halves are behind marks: "HI" in the RKFW header, "H" in the file name field of a part.
 */
function large(marks: { header?: boolean; offsets?: boolean; sizes?: boolean } = {}): { size: number; vbmetaAt: number; systemSize: number; read(p: number, n: number): Uint8Array } {
  const text = (s: string) => new TextEncoder().encode(s);
  const loader = new Uint8Array(4096);
  loader.set(text('LDR '));
  new DataView(loader.buffer).setUint32(0x15, RK3576, true);
  const fw = 0x66 + loader.length;
  const parameter = 'CMDLINE: mtdparts=:0x00c00000@0x00008000(system),0x00001000@0x00c08000(vbmeta)\n';
  const parm = new Uint8Array(8 + parameter.length + 4);
  parm.set(text('PARM'));
  new DataView(parm.buffer).setUint32(4, parameter.length, true);
  parm.set(text(parameter), 8);
  const systemSize = 5 * 2 ** 30 + 4096;
  const parts: Array<[string, string, number]> = [['parameter', 'parameter.txt', parm.length], ['system', 'Image/system.img', systemSize], ['vbmeta', 'Image/vbmeta.img', 4096]];
  const rkaf = new Uint8Array(2048);
  const v = new DataView(rkaf.buffer);
  rkaf.set(text('RKAF'));
  rkaf.set(text('Board'), 8);
  v.setUint32(136, parts.length, true);
  let pos = 2048;
  let vbmetaAt = 0;
  parts.forEach(([name, file, size], i) => {
    const e = 140 + 112 * i;
    if (name === 'vbmeta') vbmetaAt = fw + pos;
    rkaf.set(text(name), e);
    rkaf.set(text(file), e + 32);
    v.setUint32(e + 96, pos % 2 ** 32, true);
    v.setUint32(e + 108, size % 2 ** 32, true);
    if (marks.offsets !== false && pos >= 2 ** 32) { rkaf[e + 82] = 0x48; v.setUint32(e + 83, Math.floor(pos / 2 ** 32), true); }
    if (marks.sizes !== false && size >= 2 ** 32) { rkaf[e + 87] = 0x48; v.setUint32(e + 88, Math.floor(size / 2 ** 32), true); }
    pos += Math.ceil(size / 2048) * 2048;
  });
  v.setUint32(4, pos % 2 ** 32, true);
  const head = new Uint8Array(0x66);
  const h = new DataView(head.buffer);
  head.set(text('RKFW'));
  h.setUint16(4, 0x66, true);
  h.setUint16(0x0e, 2026, true); head[0x10] = 11; head[0x11] = 2;
  h.setUint32(0x15, RK3576, true);
  h.setUint32(0x19, 0x66, true); h.setUint32(0x1d, loader.length, true);
  h.setUint32(0x21, fw, true); h.setUint32(0x25, pos % 2 ** 32, true);
  if (marks.header !== false) { head.set(text('HI'), 55); h.setUint32(57, Math.floor(pos / 2 ** 32), true); }
  const pieces: Array<[number, Uint8Array]> = [[0, head], [0x66, loader], [fw, rkaf], [fw + 2048, parm], [fw + pos, text('0123456789abcdef'.repeat(2))]];
  return { size: fw + pos + 32, vbmetaAt, systemSize, read(p, n) {
    const out = new Uint8Array(n);
    for (const [at, d] of pieces) {
      const from = Math.max(p, at);
      const to = Math.min(p + n, at + d.length);
      if (from < to) out.set(d.subarray(from - at, to - at), from - p);
    }
    return out;
  } };
}

describe('a factory package over 4 GiB', () => {
  it('is read with its high halves: every part where it is, the MD5 at the end', () => {
    const file = large();
    const img = readUpdateImage(file);
    const part = (n: string) => img.parts.find((p) => p.name === n)!;
    expect({ system: part('system').size, vbmeta: part('vbmeta').offset }).toEqual({ system: file.systemSize, vbmeta: file.vbmetaAt });
    expect(img.md5).toBe('0123456789abcdef'.repeat(2));
    expect(planFactory(img, 32e9)).toMatchObject({ writes: [{ name: 'system', size: file.systemSize }, { name: 'vbmeta', offset: file.vbmetaAt }] });
  });
  // The range check alone lets these through: the places are inside the file, but hold other data.
  it.each([
    ["the header's", { header: false }, /larger than 4 GiB, but its header does not say how large/],
    ["the offsets'", { offsets: false }, /where its part \w+ lies is not certain/],
    ["the sizes'", { sizes: false }, /where its part system lies is not certain/],
  ])('is refused without %s high half, in both languages', (_n, marks, why) => {
    let said = '';
    try { readUpdateImage(large(marks)); } catch (e) { said = (e as Error).message; }
    expect(said).toMatch(why);
    expect(translateMessage(said, MESSAGE_PATTERNS, 'zh-CN')).toMatch(/大于 4 GiB/);
  });
});
