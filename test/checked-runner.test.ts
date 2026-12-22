// The checks around a write over Maskrom (maskrom/checked-runner.ts): with a
// scripted rkdeveloptool, and through the real WASM one against a pretend
// board (skipped without vendor/rkdeveloptool-wasm/).
import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { checkedRunner, jobOutcome, listedPids } from '../src/maskrom/checked-runner';
import { BOARD_GONE, flash, flashRegions, type FlashPlan, type Hooks, type Runner } from '../src/maskrom/sequence';
import { createRunner } from '../src/maskrom/runner';
import { MESSAGE_PATTERNS, MESSAGES } from '../src/renderer/messages';
import { translateMessage } from '../src/shared/i18n';
import { FakeBoard } from './fake-rockchip';
import { syntheticLoader } from './synthetic-loader';

const MiB = 1 << 20;
const PID = 0x350e;
const image = new Uint8Array(randomBytes(3 * MiB));
const source = (d: Uint8Array) => ({ size: d.length, read: (p: number, n: number) => d.subarray(p, p + n) });
const hooks: Hooks = { stage: () => {}, progress: () => {}, log: () => {}, sleep: async () => {}, cancelled: () => false };
const plan = (p: Partial<FlashPlan> = {}): FlashPlan => ({
  loader: syntheticLoader(), storageCode: 1, storageLabel: 'eMMC', source: source(image),
  expectedSha256: createHash('sha256').update(image).digest('hex'), verify: false, resetAfter: false, reconnectTimeout: 5000, ...p,
});
const DEV = (pid: number, type = 'Maskrom') => `DevNo=1\tVid=0x2207,Pid=0x${pid.toString(16)},LocationID=101\t${type}`;
const SIZE = (sectors: number) => ['Flash Info:', `\tFlash Size: ${sectors} Sectors`];

/** A board that answers everything; `on` changes the answer to one command, by how often it was asked. */
function scripted(on: (cmd: string, nth: number) => { code: number; lines: string[] } | undefined = () => undefined) {
  const asked: string[] = [];
  const r: Runner = {
    async run(args) {
      asked.push(args[0]);
      const own = on(args[0], asked.filter((x) => x === args[0]).length);
      return own ?? { code: 0, lines: args[0] === 'ld' ? [DEV(PID)] : args[0] === 'rfi' ? SIZE(131072) : [] };
    },
    mountSource: () => 'src', mountSink: () => 'sink', writeFile: (n) => n,
  };
  return { asked, run: checkedRunner(r, PID) };
}
const job = async (s: ReturnType<typeof scripted>, p: Partial<FlashPlan> = {}) => jobOutcome(await flash(s.run, plan(p), hooks), s.run, { size: image.length });

describe('the chosen board only', () => {
  it('reads the USB IDs from ld', () => {
    expect(listedPids([DEV(0x350b), 'DevNo=2\tVid=0x2207,Pid=0x350e,LocationID=102\tLoader'])).toEqual([0x350b, 0x350e]);
    expect(listedPids(['not found any devices!'])).toEqual([]);
  });

  it('refuses another chip, in Maskrom mode or with its loader running, before anything is sent to it', async () => {
    for (const type of ['Maskrom', 'Loader']) {
      const s = scripted((c) => (c === 'ld' ? { code: 0, lines: [DEV(0x350b, type)] } : undefined));
      expect(await job(s)).toEqual({ ok: false, reason: 'The connected board has the USB ID 2207:350b, the chosen one 2207:350e. Connect the board you chose. Nothing was written.' });
      expect(s.asked).toEqual(['ld']);
    }
  });

  it('refuses a board that was changed before the first write', async () => {
    const other = scripted((c, n) => (c === 'rfi' && n === 3 ? { code: 0, lines: SIZE(262144) } : undefined));
    expect(await job(other)).toEqual({ ok: false, reason: 'The connected board is not the one that was read before. Start again. Nothing was written.' });
    expect(other.asked).not.toContain('wl');
    const chip = scripted((c, n) => (c === 'ld' && n === 2 ? { code: 0, lines: [DEV(0x350a)] } : undefined));
    expect(await job(chip)).toMatchObject({ ok: false, reason: expect.stringMatching(/2207:350a.*Nothing was written\.$/) });
    const second = scripted((c, n) => (c === 'ld' && n === 2 ? { code: 0, lines: [DEV(PID), DEV(PID)] } : undefined));
    expect(await job(second)).toMatchObject({ ok: false, reason: expect.stringMatching(/^More than one Rockchip device.*Nothing was written\.$/) });
    expect([...chip.asked, ...second.asked]).not.toContain('wl');
  });

  it('writes nothing when the storage size is not known', async () => {
    const s = scripted((c, n) => (c === 'rfi' && n === 2 ? { code: 1, lines: [] } : undefined));
    expect(await job(s)).toEqual({ ok: false, reason: 'The board did not report the size of its storage. Nothing was written.' });
    expect(s.asked).not.toContain('wl');
  });

  it('asks once per job, not before every write', async () => {
    const s = scripted();
    const res = await flashRegions(s.run, {
      loader: syntheticLoader(), storageCode: 1, storageLabel: 'eMMC', checkHeadBytes: 0, resetAfter: false,
      plan: () => ({ regions: [], before: [{ what: 'Writing the partition table', files: [], args: () => ['gpt', 'x'] }, { what: 'Writing the boot loader', files: [], args: () => ['ul', 'x'] }] }),
    }, hooks);
    expect(res.ok).toBe(true);
    expect(s.asked).toEqual(['ld', 'rfi', 'cs', 'rfi', 'ld', 'rfi', 'gpt', 'ul']);
  });
});

describe('what a failed job leaves behind', () => {
  it('is said once a write was sent, and only then', async () => {
    const failed = scripted((c) => (c === 'wl' ? { code: 1, lines: [] } : undefined));
    expect(await job(failed)).toEqual({ ok: false, reason: 'Writing failed (rkdeveloptool exit 1).', partly: true });
    const pulled = scripted((c, n) => (c === 'ld' && n >= 2 ? { code: 1, lines: ['not found any devices!'] } : undefined));
    expect(await job(pulled)).toEqual({ ok: false, reason: `${BOARD_GONE} Nothing was written.`, detail: 'Writing failed (rkdeveloptool exit 1).' });
    expect(pulled.asked).not.toContain('wl');
    const good = scripted();
    expect(await job(good)).not.toHaveProperty('partly');
  });

  it('also for the partition table of an update.img, before any partition', async () => {
    const s = scripted((c) => (c === 'gpt' ? { code: 1, lines: [] } : undefined));
    const res = await flashRegions(s.run, {
      loader: syntheticLoader(), storageCode: 1, storageLabel: 'eMMC', checkHeadBytes: 0, resetAfter: false,
      plan: () => ({ regions: [], before: [{ what: 'Writing the partition table', files: [], args: () => ['gpt', 'x'] }] }),
    }, hooks);
    expect(jobOutcome(res, s.run, { size: 0 })).toMatchObject({ ok: false, partly: true });
  });

  it('loader filler within the first 32 MiB is a failed write, past it a partial check', async () => {
    const s = scripted();
    await job(s);
    const partial = (verifiedBytes: number) => ({ ok: true as const, verified: 'partial' as const, verifiedBytes, sha256: 'x', capacity: 64 * MiB });
    expect(jobOutcome(partial(4 * MiB), s.run, { size: 64 * MiB })).toEqual({ ok: false, reason: `Only the first ${4 * MiB} bytes read back as written.`, partly: true });
    expect(jobOutcome(partial(32 * MiB), s.run, { size: 64 * MiB })).toEqual(partial(32 * MiB));
  });

  it('is said in Chinese too', () => {
    const zh = (x: string) => MESSAGES[x]?.['zh-CN'] ?? translateMessage(x, MESSAGE_PATTERNS, 'zh-CN');
    for (const x of ['The connected board has the USB ID 2207:350b, the chosen one 2207:350e.', 'Connect the board you chose.', 'The connected board is not the one that was read before.',
      'Start again.', 'The board did not report the size of its storage.', 'More than one Rockchip device is connected.', 'Leave only the board you want to write.',
      'Only the first 512 bytes read back as written.', 'Writing failed (rkdeveloptool exit -255).']) expect(zh(x), x).toMatch(/[\u4e00-\u9fff]/);
  });
});

const WASM_DIR = new URL('../vendor/rkdeveloptool-wasm/', import.meta.url);
describe.skipIf(!existsSync(new URL('rkdeveloptool.wasm', WASM_DIR)))('through the WASM rkdeveloptool', () => {
  const setup = async (board: FakeBoard) => {
    Object.defineProperty(globalThis.navigator, 'usb', { value: board.usb(), configurable: true });
    const mod = await import(pathToFileURL(new URL('rkdeveloptool.js', WASM_DIR).pathname).href);
    return checkedRunner(await createRunner(mod.default, { log: () => {}, wasmBinary: readFileSync(new URL('rkdeveloptool.wasm', WASM_DIR)) }), PID);
  };
  const real: Hooks = { ...hooks, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

  it('writes and verifies the chosen board', async () => {
    const board = new FakeBoard({ storages: { 1: 64 * MiB }, defaultStorage: 1, loaderLooksLikeMaskrom: true });
    const run = await setup(board);
    expect(jobOutcome(await flash(run, plan({ verify: true }), real), run, { size: image.length })).toMatchObject({ ok: true, verified: 'match' });
    expect(Buffer.from(board.contents(1, image.length)).equals(Buffer.from(image))).toBe(true);
  });

  it('sends another chip nothing, not even with its loader running', async () => {
    for (const loaderAlreadyRunning of [false, true]) {
      const board = new FakeBoard({ storages: { 1: 64 * MiB }, defaultStorage: 1, productId: 0x350b, loaderAlreadyRunning });
      const run = await setup(board);
      expect(jobOutcome(await flash(run, plan(), real), run, { size: image.length })).toMatchObject({ ok: false, reason: expect.stringMatching(/2207:350b/) });
      expect(board.loaderBytes).toBe(0);
      expect(board.log).toEqual([]);
    }
  });
});
