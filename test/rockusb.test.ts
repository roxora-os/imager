// The way to a board on Windows (src/rockusb) against a simulated driver
// (test/fake-rockusb.ts): the bytes sent, the Runner's commands, and the
// app's unchanged write sequence over it. Nothing here ran on Windows. The
// parts about the protocol are Maskrom Studio's (its test/rockusb.test.ts).
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { FakeRockusb, type FakeRockusbOptions } from './fake-rockusb';
import { syntheticLoader } from './synthetic-loader';
import { synthSparse } from './update-fixture';
import { createRockusbRunner } from '../src/rockusb/runner';
import { commandBlock, crcCcitt, loaderEntries, vendorPieces } from '../src/rockusb/protocol';
import { HelperGone, HelperTransport, portExchange, type PortAnswer } from '../src/rockusb/transport';
import { FrameReader, frame, isRequest, MAX_FRAME } from '../src/rockusb/frames';
import { flash, flashRegions, parseFlashSize, parseList, type FlashPlan, type Hooks } from '../src/maskrom/sequence';
import { jobOutcome } from '../src/maskrom/checked-runner';
import { bytesSource } from '../src/maskrom/rkfw';
import type { ByteSource } from '../src/maskrom/rkcore';
import { isSparse, sparseSources } from '../src/rockusb/factory';
import { rockusbStatus } from '../src/shared/maskrom-detect';

const MiB = 1 << 20;
const GiB = 1024 * MiB;
const loader = syntheticLoader();
const setup = (o: FakeRockusbOptions & { want?: number } = {}, blockSectors?: number) => {
  const board = new FakeRockusb(o);
  const log: string[] = [];
  const runner = createRockusbRunner(new HelperTransport(board.exchange), { log: (l) => log.push(l), sleep: async () => {}, pid: o.want ?? o.pid ?? 0x350e, ...(blockSectors ? { blockSectors } : {}) });
  return { board, runner, log };
};
const fill = (n: number, v: number) => new Uint8Array(n).fill(v);

describe('the loader over vendor requests', () => {
  it('has the CRC of rkdeveloptool', () => {
    expect(crcCcitt(new Uint8Array(0))).toBe(0xffff);
    for (const text of ['1', '123456789', 'loader'.repeat(100)]) expect(crcCcitt(new TextEncoder().encode(text))).toBe(crcByHand([...new TextEncoder().encode(text)]));
  });
  it('cuts into 4096 bytes and always ends with a short piece', () => {
    for (const [size, pieces] of [[10, [12]], [4093, [4095]], [4094, [4096, 1]], [4095, [4096, 2]], [4096, [4096, 2]], [8190, [4096, 4096, 1]], [8191, [4096, 4096, 2]], [8192, [4096, 4096, 2]]] as Array<[number, number[]]>) {
      expect(vendorPieces(fill(size, 7)).map((p) => p.length), String(size)).toEqual(pieces);
    }
  });
  it('puts a zero between 4095 bytes and their CRC, and one after 4094', () => {
    const a = vendorPieces(fill(4095, 7));
    expect(a[0][4095]).toBe(0);
    expect((a[1][0] << 8) | a[1][1]).toBe(crcCcitt(a[0]));
    const b = vendorPieces(fill(4094, 7));
    expect((b[0][4094] << 8) | b[0][4095]).toBe(crcCcitt(fill(4094, 7)));
    expect([...b[1]]).toEqual([0]);
  });
  it('reads the entries of the loader the app builds, and refuses a damaged one', () => {
    const e = loaderEntries(loader);
    expect(e.map((x) => x.request)).toEqual([0x471, 0x471, 0x472]); // the head, the DDR code, the usbplug
    expect(e[1].delayMs).toBe(1);
    const bad = loader.slice();
    bad[5000] ^= 1;
    expect(() => loaderEntries(bad)).toThrow(/checksum/);
    expect(() => loaderEntries(new Uint8Array(200))).toThrow(/not a Rockchip loader/);
  });
  it('is taken by a board that checks the CRC', async () => {
    const { board, runner } = setup();
    runner.writeFile('loader.bin', loader);
    expect((await runner.run(['db', 'loader.bin'])).code).toBe(0);
    expect(board.received.map((x) => x[0])).toEqual([0x471, 0x471, 0x472]);
    expect(board.loader).toBe(true);
  });
});

/** crc.cpp's CRC_Calculate, written out again on bits. */
function crcByHand(bytes: number[]): number {
  let crc = 0xffff;
  for (const bit of bytes.flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >> i) & 1))) {
    const top = crc >> 15;
    crc = (crc * 2) % 65536;
    if (top !== bit) crc ^= 0x1021;
  }
  return crc;
}

describe('commands', () => {
  it('has rkdeveloptool\'s command block', () => {
    const b = commandBlock({ code: 0x15, lba: 0x01020304, sectors: 128, length: 65536 }, 0x11223344);
    expect(Buffer.from(b).toString('hex')).toBe('5553424344332211000001000000' + '0a' + '1500' + '01020304' + '00' + '0080' + '00000000000000');
    expect(() => commandBlock({ code: 0x15, lba: 0x100000000, sectors: 1, length: 512 }, 1)).toThrow(/does not fit/);
    expect(() => commandBlock({ code: 0x15, lba: 0, sectors: 65536, length: 512 }, 1)).toThrow(/does not fit/);
  });
  it('answers in the words the write flow reads', async () => {
    const { runner, log } = setup({ loader: true });
    expect(parseList((await runner.run(['ld'])).lines)).toBe('maskrom');
    expect(parseFlashSize((await runner.run(['rfi'])).lines)).toBe(62008590336);
    expect(log.join('\n')).toMatch(/2207:350e with a serial number, driver Rockusb/);
  });
  it('writes and reads back, the last sector filled with zeros', async () => {
    const { board, runner } = setup({ loader: true });
    await runner.run(['rfi']);
    const data = Uint8Array.from({ length: 200_001 }, (_, i) => i * 7);
    expect((await runner.run(['wl', '64', runner.mountSource(bytesSource(data))])).code).toBe(0);
    expect(board.writes).toBe(4); // 391 sectors, 128 at a time
    const got: Uint8Array[] = [];
    expect((await runner.run(['rl', '64', '391', runner.mountSink({ write: (c) => got.push(c) })])).code).toBe(0);
    const all = Buffer.concat(got);
    expect(all.length).toBe(391 * 512);
    expect(all.subarray(0, data.length).equals(Buffer.from(data))).toBe(true);
    expect(all.subarray(data.length).every((x) => x === 0)).toBe(true);
  });
  it('logs the speed and the time per block, with the block size asked for', async () => {
    const { board, runner, log } = setup({ loader: true }, 256);
    await runner.run(['rfi']);
    await runner.run(['wl', '0', runner.mountSource(bytesSource(fill(2 * MiB, 1)))]);
    expect(board.writes).toBe(16);
    expect(log.find((l) => l.startsWith('Write: '))).toMatch(/^Write: 2\.1 MB in [\d.]+ s, [\d.]+ MB\/s; blocks of 128 KiB, [\d.]+ ms on average, [\d.]+ ms at most\.$/);
  });
  it('selects a storage and says when it is not there', async () => {
    const { board, runner } = setup({ loader: true, storages: { 1: 64 * MiB, 9: 16 * MiB }, current: 1 });
    await runner.run(['rfi']);
    expect((await runner.run(['cs', '9'])).code).toBe(0);
    expect(board.current).toBe(9);
    const r = await runner.run(['cs', '2']);
    expect(r).toMatchObject({ code: 1, lines: ['cs failed: storage 2 is not available'] });
  });
  it('refuses what it cannot do right', async () => {
    const { board, runner } = setup({ loader: true });
    await runner.run(['rfi']);
    const ubi = new Uint8Array(1024);
    new DataView(ubi.buffer).setUint32(0, 0x23494255, true);
    expect((await runner.run(['wl', '0', runner.mountSource(bytesSource(ubi))])).lines[0]).toMatch(/UBI/);
    expect((await runner.run(['wl', '0', runner.mountSource(bytesSource(new Uint8Array(0)))])).lines[0]).toMatch(/has 0 bytes/);
    expect((await runner.run(['wl', '-1', runner.mountSource(bytesSource(fill(512, 1)))])).lines[0]).toMatch(/not a number/);
    expect((await runner.run(['wl', '4294967295', runner.mountSource(bytesSource(fill(1024, 1)))])).lines[0]).toMatch(/32-bit sector/);
    expect((await runner.run(['constructor'])).lines[0]).toMatch(/not available/);
    expect(board.writes).toBe(0);
  });
});

describe('large images', () => {
  /** A source of any size whose every sector holds its own number. */
  const numbered = (size: number, endsAt = Infinity): ByteSource => ({
    size,
    read(pos, length) {
      const d = new Uint8Array(Math.max(0, Math.min(length, endsAt - pos)));
      const v = new DataView(d.buffer);
      for (let o = 0; o + 8 <= d.length; o += 512) v.setFloat64(o, (pos + o) / 512, true);
      return d;
    },
  });
  // Writes of 1 MiB so the test is quick; the numbers are the same with 64 KiB.
  const run = async (size: number, lba: number, endsAt?: number) => {
    let next = lba;
    let wrong = 0;
    const s = setup({ loader: true, storages: { 1: 64 * GiB }, onWrite: (at, d) => {
      const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
      if (at !== next) wrong++;
      for (let o = 0; o < d.length; o += 512 * 256) if (v.getFloat64(o, true) !== at - lba + o / 512) wrong++;
      next = at + d.length / 512;
    } }, 2048);
    await s.runner.run(['rfi']);
    const r = await s.runner.run(['wl', String(lba), s.runner.mountSource(numbered(size, endsAt))]);
    return { ...s, r, sectors: next - lba, wrong };
  };
  it('writes 2 GiB and 4 GiB and more, every sector where it belongs', async () => {
    for (const size of [2 * GiB + 512, 4 * GiB + 3 * 512]) {
      const { r, sectors, wrong } = await run(size, 0);
      expect(r.code).toBe(0);
      expect(sectors * 512).toBe(size);
      expect(wrong).toBe(0);
    }
  });
  it('writes at an offset past 2 GiB, and past 2^31 sectors', async () => {
    const { r, sectors, wrong } = await run(5 * MiB, (3 * GiB) / 512);
    expect([r.code, sectors * 512, wrong]).toEqual([0, 5 * MiB, 0]);
    expect(commandBlock({ code: 0x15, lba: 0xfffffff0, sectors: 16, length: 8192 }, 1)[17]).toBe(0xff);
  });
  it('fails when the source ends early, never "done"', async () => {
    const { r, sectors, log } = await run(2 * GiB + 8 * MiB, 0, 2 * GiB + 512);
    expect(r.code).toBe(1);
    expect(r.lines.join()).toMatch(/the image gave 512 of 1048576 bytes at 2147483648/);
    expect(sectors * 512).toBe(2 * GiB);
    expect(log.join('\n')).toMatch(/2147483648 of 2155872256 bytes done before it/);
  });
});

const hooks = (log: string[], stages: string[] = []): Hooks => ({
  stage: (s) => stages.push(s), progress: () => {}, log: (l) => log.push(l), sleep: async () => {}, cancelled: () => false,
});
const IMAGE = Uint8Array.from({ length: 3 * MiB + 512 }, (_, i) => (i * 13) ^ (i >> 9));
const plan = (more: Partial<FlashPlan> = {}): FlashPlan => ({
  loader, storageCode: 1, storageLabel: 'eMMC', source: bytesSource(IMAGE), expectedSha256: createHash('sha256').update(IMAGE).digest('hex'),
  verify: true, resetAfter: true, reconnectTimeout: 5000, ...more,
});
type Setup = ReturnType<typeof setup>;
/** As the worker does it (maskrom/worker.ts). */
const job = async (s: Setup, more: Partial<FlashPlan> = {}, stages: string[] = []) => {
  const p = plan(more);
  return jobOutcome(await flash(s.runner, p, hooks(s.log, stages)), s.runner, { size: p.source.size, strict: true });
};

describe('the write sequence over it', () => {
  it('sends the loader, waits for the board, writes, compares everything and resets', async () => {
    const s = setup({ awayFor: 3, slowLoader: 2 });
    const stages: string[] = [];
    expect(await job(s, {}, stages)).toMatchObject({ ok: true, verified: 'match', capacity: 62008590336 });
    expect(stages).toEqual(['detect', 'loader', 'reconnect', 'storage', 'write', 'verify', 'reset']);
    expect(Buffer.from(s.board.store.read(0, IMAGE.length)).equals(Buffer.from(IMAGE))).toBe(true);
    expect([s.board.received.length, s.board.resets]).toEqual([3, 1]);
  });
  it('goes on with a loader that answers, without sending it again', async () => {
    const s = setup({ loader: true });
    expect(await job(s)).toMatchObject({ ok: true });
    expect(s.board.received).toEqual([]);
  });
  it('without an answer to rfi nothing is written', async () => {
    const s = setup({ dead: true });
    expect((await job(s)).ok).toBe(false);
    expect([s.board.received.length, s.board.writes]).toEqual([3, 0]);
  });
  it('keeps the SPI NOR flash first, and writes only that', async () => {
    const s = setup({ storages: { 1: 64 * MiB, 9: 16 * MiB }, current: 1 });
    s.board.stores.get(9)!.write(0, fill(16 * MiB, 0x33));
    const kept: Uint8Array[] = [];
    const res = await job(s, { storageCode: 9, storageLabel: 'SPI NOR flash', spiNor: { keep: async (c) => { kept.push(c.slice()); return { path: '/kept' }; } } });
    expect(res).toMatchObject({ ok: true, verified: 'match', capacity: 16 * MiB });
    expect(kept.map((c) => [c.length, c.every((x) => x === 0x33)])).toEqual([[16 * MiB, true]]);
    expect(s.board.stores.get(1)!.pages.size).toBe(0);
  });
  it('stops when the partition table changed since the copy was made', async () => {
    const s = setup({ storages: { 9: 16 * MiB } });
    const res = await job(s, { storageCode: 9, storageLabel: 'SPI NOR flash', spiNor: { keep: async () => { s.board.store.write(0, fill(512, 9)); return { path: '/kept' }; } } });
    expect(res).toEqual({ ok: false, reason: 'The connected board is not the one that was read before (another partition table). Start again. Nothing was written.' });
    expect(s.board.writes).toBe(0);
  });
  it('a board swapped while the copy is saved is not written, though it has the same size', async () => {
    const s = setup({ storages: { 9: 16 * MiB } });
    const res = await job(s, { storageCode: 9, storageLabel: 'SPI NOR flash', spiNor: { keep: async () => { s.board.replug(); return { path: '/kept' }; } } });
    expect(res).toMatchObject({ ok: false, reason: expect.stringMatching(/^Writing failed .*Nothing was written\.$/) });
    expect(res).not.toHaveProperty('partly');
    expect(s.board.writes).toBe(0);
  });
  it('refuses a board with another chip before anything is sent to it', async () => {
    const s = setup({ pid: 0x350b, want: 0x350e });
    expect(await job(s)).toEqual({ ok: false, reason: 'The connected board has the USB ID 2207:350b, the chosen one 2207:350e. Connect the board you chose. Nothing was written.' });
    expect([s.board.received.length, s.board.writes, s.board.requests.includes('open')]).toEqual([0, 0, false]);
  });
  it('names an unplugged board, with the Windows error in the log, and what is left behind', async () => {
    const s = setup({ unplugAfter: 5 });
    expect(await job(s)).toMatchObject({ ok: false, reason: 'The board was disconnected.', partly: true });
    expect(s.log.join('\n')).toMatch(/wl failed: send the data: Windows error 433 \(no such device\), 4096 bytes transferred/);
  });
  it('fails on a short write and on a write that times out, and writes nothing more', async () => {
    for (const o of [{ shortWrite: 3 }, { hangWrite: 3 }]) {
      const s = setup(o);
      expect(await job(s)).toMatchObject({ ok: false, reason: expect.stringMatching(/^Writing failed/), partly: true });
      expect(s.board.writes).toBe(3);
    }
  });
  it('a board on another driver is not found, and the log has the driver', async () => {
    const s = setup({ service: 'WinUSB' });
    expect(await job(s)).toMatchObject({ ok: false, reason: 'No board in Maskrom mode was found.' });
    expect(s.log.join('\n')).toMatch(/driver WinUSB/);
  });
  it('a helper that is gone is an error of its own, not "no board"', async () => {
    const runner = createRockusbRunner(new HelperTransport(async () => { throw new HelperGone('The USB helper stopped (exit code 5).'); }), { log: () => {}, pid: 0x350e });
    expect(jobOutcome(await flash(runner, plan(), hooks([])), runner, { size: 1, strict: true })).toEqual({ ok: false, reason: 'The USB helper stopped (exit code 5). Nothing was written.' });
  });
  it('wrong data read back anywhere fails a whole image; 0xCC past 32 MiB is a partial check', async () => {
    const big = Uint8Array.from({ length: 34 * MiB }, (_, i) => (i * 7) ^ (i >> 10));
    const whole = { source: bytesSource(big), expectedSha256: createHash('sha256').update(big).digest('hex') };
    expect(await job(setup({ wrongFrom: 33 * MiB }, 2048), whole)).toMatchObject({ ok: false, reason: expect.stringMatching(/^Read-back does not match/), partly: true });
    expect(await job(setup({ fillerFrom: 33 * MiB }, 2048), whole)).toMatchObject({ ok: true, verified: 'partial', verifiedBytes: 33 * MiB });
  });
});

describe('an update.img over it', () => {
  const regions = async (o: FakeRockusbOptions, list: Array<{ lba: number; source: ByteSource; label: string }>) => {
    const s = setup(o, 2048);
    const r = await flashRegions(s.runner, { loader, storageCode: 1, storageLabel: 'eMMC', checkHeadBytes: 32 * MiB, resetAfter: true, plan: () => ({ regions: list }) }, hooks(s.log));
    return { out: jobOutcome(r, s.runner, { size: 0, strict: true }), plain: jobOutcome(r, s.runner, { size: 0 }) };
  };
  it('wrong or unreadable samples past 32 MiB fail the job, 0xCC does not', async () => {
    const big = [{ lba: 0, source: bytesSource(fill(40 * MiB, 0x5a)), label: 'the rootfs partition' }];
    const wrong = await regions({ wrongFrom: 33 * MiB }, big);
    expect(wrong.out).toMatchObject({ ok: false, partly: true, reason: '2 of 3 samples do not read back as written.' });
    expect(wrong.plain).toMatchObject({ ok: true, checks: { unsure: 2 } }); // Linux and macOS: a warning, as before
    expect((await regions({ badRead: { lba: 40 * 2048 - 128, times: 9 } }, big)).out).toMatchObject({ ok: false, partly: true });
    expect((await regions({ fillerFrom: 33 * MiB }, big)).out).toMatchObject({ ok: true, checks: { filler: 2, unsure: 0 } });
  });
  it('a sparse partition is written and compared unpacked', async () => {
    const image = bytesSource(synthSparse(0xdd));
    expect(isSparse(image)).toBe(true);
    const runs = sparseSources(image);
    expect(runs.map((x) => [x.sector, x.source.size])).toEqual([[0, 16384], [96, 16384]]);
    for (const at of [0x26800, 40 * 2048]) {
      const r = await regions({}, runs.map((x) => ({ lba: at + x.sector, source: x.source, label: 'the userdata partition' })));
      expect(r.out).toMatchObject({ ok: true, checks: { unsure: 0, filler: 0 } });
    }
  });
});

describe('what counts as success', () => {
  it('is status 0 alone, for writes and for reads', async () => {
    for (const status of [1, 2, 7]) {
      const { runner, log } = setup({ loader: true, writeStatus: status });
      await runner.run(['rfi']);
      expect((await runner.run(['wl', '0', runner.mountSource(bytesSource(fill(512, 1)))])).code, `write ${status}`).toBe(1);
      expect(log.join('\n')).toMatch(status === 2 ? /a phase error/ : status === 1 ? /a failure/ : /status 7/);
      const b = setup({ loader: true, readStatus: status });
      await b.runner.run(['rfi']);
      expect((await b.runner.run(['rl', '100', '1', b.runner.mountSink({ write: () => {} })])).code, `read ${status}`).toBe(1);
    }
  });
  it('a residue is named in the log, once per command', async () => {
    const { runner, log } = setup({ loader: true, residue: 5 });
    await runner.run(['rfi']);
    expect((await runner.run(['wl', '0', runner.mountSource(bytesSource(fill(MiB, 1)))])).code).toBe(0);
    expect(log.filter((l) => /write: the board's status has a residue of 5 bytes/.test(l)).length).toBe(1);
  });
  it('an answer that comes too late is not taken for the next one', async () => {
    const { runner, log } = setup({ loader: true, lateInfo: true });
    expect((await runner.run(['rfi'])).code).toBe(1);
    expect((await runner.run(['rfi'])).code).toBe(1); // it received the first one's answer
    expect(log.join('\n')).toMatch(/status does not belong to this command/);
    expect(parseFlashSize((await runner.run(['rfi'])).lines)).toBe(62008590336);
  });
});

describe('the messages', () => {
  it('survive any cut of the stream', () => {
    const list = [Uint8Array.of(1), fill(70000, 3), Uint8Array.of(9, 9, 9)];
    const stream = Buffer.concat(list.map(frame));
    for (const step of [1, 3, 4096, 65536, stream.length]) {
      const got: Uint8Array[] = [];
      const r = new FrameReader((f) => got.push(f));
      for (let i = 0; i < stream.length; i += step) r.push(new Uint8Array(stream.subarray(i, i + step)));
      expect(got.map((g) => Buffer.from(g).toString('hex'))).toEqual(list.map((g) => Buffer.from(g).toString('hex')));
    }
    expect(() => new FrameReader(() => {}).push(Uint8Array.of(255, 255, 255, 255))).toThrow(/a message of/);
  });
  it('lets only known operations through', () => {
    expect(isRequest(Uint8Array.of(0x4c))).toBe(true);
    expect(isRequest(Uint8Array.of(0x58))).toBe(false);
    expect(isRequest(new Uint8Array(0))).toBe(false);
    expect(isRequest(new Uint8Array(MAX_FRAME + 1))).toBe(false);
    expect(isRequest('L')).toBe(false);
  });
  it('one at a time over the port, and all fail once the helper is gone', async () => {
    const port = { sent: [] as unknown[], onmessage: null as ((e: MessageEvent) => void) | null, postMessage(m: unknown) { this.sent.push(m); } };
    const say = (m: PortAnswer) => port.onmessage!({ data: m } as MessageEvent);
    const log: string[] = [];
    const ask = portExchange(port, (l) => log.push(l));
    const a = ask(Uint8Array.of(0x4c));
    await expect(ask(Uint8Array.of(0x4c))).rejects.toThrow(/still running/);
    say({ log: 'words' });
    say({ answer: Uint8Array.of(0) });
    expect(await a).toEqual(Uint8Array.of(0));
    const b = ask(Uint8Array.of(0x4c));
    say({ gone: 'stopped' });
    await expect(b).rejects.toThrow(HelperGone);
    await expect(ask(Uint8Array.of(0x4c))).rejects.toThrow('stopped');
    expect(log).toEqual(['words']);
  });
});

describe('the driver of the board, on Windows', () => {
  it('is ready on Rockusb only', () => {
    const one = (service: string, productId = 0x350e) => rockusbStatus([{ productId, service }], 'rk3576');
    expect(one('Rockusb')).toEqual({ kind: 'ready' });
    expect(one('WinUSB')).toEqual({ kind: 'wrong-driver', service: 'WinUSB' });
    expect(one('')).toEqual({ kind: 'no-driver' });
    expect(one('rockusb', 0x350b)).toEqual({ kind: 'other-soc', pid: '2207:350b' });
    expect(rockusbStatus([], 'rk3576')).toEqual({ kind: 'none' });
    expect(rockusbStatus([{ productId: 0x350e, service: 'rockusb' }, { productId: 0x350e, service: 'rockusb' }], 'rk3576')).toEqual({ kind: 'several', count: 2 });
  });
});
