// What a factory image needs on Windows (src/rockusb/factory.ts), compared
// with the rkdeveloptool the app uses on Linux and macOS: both write to a
// pretend board, and the storages must be the same. After Maskrom Studio's
// test of the same name.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { FakeBoard } from './fake-rockchip';
import { FakeRockusb } from './fake-rockusb';
import { syntheticLoader } from './synthetic-loader';
import { createRunner } from '../src/maskrom/runner';
import type { Runner } from '../src/maskrom/sequence';
import { createRockusbRunner } from '../src/rockusb/runner';
import { HelperTransport } from '../src/rockusb/transport';
import { factoryGpt, loaderBlock, sparsePieces } from '../src/rockusb/factory';
import { crc32 } from '../src/rockusb/crc32';
import { bytesSource } from '../src/maskrom/rkfw';

const WASM_DIR = new URL('../vendor/rkdeveloptool-wasm/', import.meta.url);
const haveWasm = existsSync(new URL('rkdeveloptool.wasm', WASM_DIR));
const MiB = 1 << 20;
const SIZE = 256 * MiB;
const loader = syntheticLoader();
const PARAMETER = `FIRMWARE_VER: 1.0
TYPE: GPT
CMDLINE: mtdparts=rk29xxnand:0x00002000@0x00004000(uboot),0x00020000@0x00008000(boot:bootable),0x00010000@0x00030000(rootfs),-@0x00050000(userdata:grow)
uuid:rootfs=614e0000-0000-4b53-8000-1d28000054a9
`;

async function wasmBoard(): Promise<{ board: FakeBoard; runner: Runner }> {
  const board = new FakeBoard({ storages: { 1: SIZE }, defaultStorage: 1, loaderAlreadyRunning: true });
  Object.defineProperty(globalThis.navigator, 'usb', { value: board.usb(), configurable: true });
  const mod = await import(pathToFileURL(new URL('rkdeveloptool.js', WASM_DIR).pathname).href);
  return { board, runner: await createRunner(mod.default, { log: () => {}, wasmBinary: readFileSync(new URL('rkdeveloptool.wasm', WASM_DIR)) }) };
}
async function windowsBoard() {
  const board = new FakeRockusb({ loader: true, storages: { 1: SIZE } });
  const runner = createRockusbRunner(new HelperTransport(board.exchange), { log: () => {}, sleep: async () => {}, pid: 0x350e });
  await runner.run(['rfi']);
  return { board, runner };
}
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

describe.skipIf(!haveWasm)('as rkdeveloptool writes it', () => {
  it('the partition table, but for the random GUIDs', async () => {
    const a = await wasmBoard();
    const b = await windowsBoard();
    for (const x of [a, b]) expect((await x.runner.run(['gpt', x.runner.writeFile('parameter.txt', new TextEncoder().encode(PARAMETER))])).code).toBe(0);
    // The type and partition GUIDs, the disk GUID and the checksums over them differ.
    const mask = (d: Uint8Array, entries: number, header: number) => {
      const m = d.slice();
      for (let i = 0; i < 4; i++) m.fill(0, entries + i * 128, entries + i * 128 + (i === 2 ? 16 : 32)); // rootfs has a fixed GUID
      m.fill(0, header + 16, header + 20);
      m.fill(0, header + 56, header + 72);
      m.fill(0, header + 88, header + 92);
      return m;
    };
    const head = 34 * 512;
    const tail = 33 * 512;
    const wa = a.board.storages.get(1)!;
    expect(same(mask(wa.read(0, head), 1024, 512), mask(b.board.store.read(0, head), 1024, 512))).toBe(true);
    expect(same(mask(wa.read(SIZE - tail, tail), 0, 32 * 512), mask(b.board.store.read(SIZE - tail, tail), 0, 32 * 512))).toBe(true);
    // And ours is a sound table: both checksums.
    const d = Buffer.from(b.board.store.read(0, head));
    const header = Buffer.from(d.subarray(512, 512 + 92));
    header.writeUInt32LE(0, 16);
    expect(crc32(header)).toBe(d.readUInt32LE(512 + 16));
    expect(crc32(d.subarray(1024, 1024 + 128 * 128))).toBe(d.readUInt32LE(512 + 88));
  });
  it('the boot loader at sector 64', async () => {
    const a = await wasmBoard();
    const b = await windowsBoard();
    for (const x of [a, b]) expect((await x.runner.run(['ul', x.runner.writeFile('MiniLoaderAll.bin', loader)])).code).toBe(0);
    const n = loaderBlock(loader).length;
    expect(n).toBeGreaterThan(300_000);
    expect(same(a.board.storages.get(1)!.read(0, 2 * MiB), b.board.store.read(0, 2 * MiB))).toBe(true);
    expect(same(b.board.store.read(64 * 512, n), loaderBlock(loader))).toBe(true);
  });
  it('a sparse image, unpacked', async () => {
    const block = 4096;
    const raw = Uint8Array.from({ length: 40 * block }, (_, i) => (i * 31) ^ (i >> 8));
    const chunk = (type: number, count: number, data: Uint8Array) => {
      const h = Buffer.alloc(12);
      h.writeUInt16LE(type, 0); h.writeUInt32LE(count, 4); h.writeUInt32LE(12 + data.length, 8);
      return Buffer.concat([h, data]);
    };
    const head = Buffer.alloc(28);
    head.writeUInt32LE(0xed26ff3a, 0); head.writeUInt16LE(1, 4); head.writeUInt16LE(28, 8); head.writeUInt16LE(12, 10);
    head.writeUInt32LE(block, 12); head.writeUInt32LE(40 + 300 + 7 + 1, 16); head.writeUInt32LE(5, 20);
    const image = new Uint8Array(Buffer.concat([head, chunk(0xcac1, 40, raw), chunk(0xcac3, 300, new Uint8Array(0)), chunk(0xcac2, 7, Uint8Array.of(1, 2, 3, 4)), chunk(0xcac1, 1, raw.subarray(0, block)), chunk(0xcac4, 0, new Uint8Array(4))]));
    const a = await wasmBoard();
    const b = await windowsBoard();
    for (const x of [a, b]) expect((await x.runner.run(['wl', '2048', x.runner.mountSource(bytesSource(image))])).code).toBe(0);
    expect(same(a.board.storages.get(1)!.read(MiB, 2 * MiB), b.board.store.read(MiB, 2 * MiB))).toBe(true);
    expect(same(b.board.store.read(MiB, raw.length), raw)).toBe(true);
    expect([...b.board.store.read(MiB + 340 * block, 5)]).toEqual([1, 2, 3, 4, 1]);
    expect(() => sparsePieces(bytesSource(image.subarray(0, image.length - 5000)))).toThrow(/ends early/);
  });
});

describe('what it refuses', () => {
  const rnd = (n: number) => new Uint8Array(n).fill(9);
  it('a partition past the end, one it cannot read, a table without partitions', () => {
    expect(() => factoryGpt('CMDLINE: mtdparts=x:0x100000@0x4000(big)', 0x80000, rnd)).toThrow(/big does not fit/);
    expect(() => factoryGpt('CMDLINE: mtdparts=x:0x10@0x4000(a),what', 0x80000, rnd)).toThrow(/cannot read: what/);
    expect(() => factoryGpt('TYPE: GPT', 0x80000, rnd)).toThrow(/no mtdparts/);
  });
  it('a damaged loader', () => {
    const bad = loader.slice();
    bad[9000] ^= 1;
    expect(() => loaderBlock(bad)).toThrow(/checksum/);
  });
});
