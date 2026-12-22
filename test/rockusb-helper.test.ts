// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, test/rockusb-helper.test.ts; compared by scripts/check-shared.mjs.
// The process that carries USB requests on Windows (main/rockusb-helper.ts),
// with a simulated one in its place: it ends in every case.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runHelper, type HelperPort } from '../src/main/rockusb-helper';
import type { PortAnswer } from '../src/rockusb/transport';
import { HelperGone, HelperTransport, portExchange } from '../src/rockusb/transport';
import { createRockusbRunner } from '../src/rockusb/runner';
import { bytesSource } from '../src/maskrom/rkfw';

const dir = mkdtempSync(join(tmpdir(), 'rockusb-helper-'));
const script = join(dir, 'fake.mjs');
beforeAll(async () => { await build({ entryPoints: ['test/fake-rockusb-process.ts'], bundle: true, platform: 'node', format: 'esm', outfile: script, logLevel: 'warning' }); });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function start(options: object, o: { limitMs?: number; killMs?: number } = {}) {
  let onMessage: (d: unknown) => void = () => {};
  let onClose: () => void = () => {};
  let gone = '';
  const near = { onmessage: null as ((e: MessageEvent) => void) | null, postMessage: (m: unknown) => queueMicrotask(() => onMessage(m)) };
  const far: HelperPort = {
    post: (m: PortAnswer) => { if ('gone' in m) gone = m.gone; near.onmessage?.({ data: m } as MessageEvent); },
    onMessage: (cb) => { onMessage = cb; }, onClose: (cb) => { onClose = cb; }, close: () => {},
  };
  const run = runHelper({ exec: process.execPath, args: [script], env: { ...process.env, FAKE_ROCKUSB: JSON.stringify({ loader: true, ...options }) } }, far, o);
  const log: string[] = [];
  const runner = createRockusbRunner(new HelperTransport(portExchange(near, (l) => log.push(l))), { log: (l) => log.push(l), sleep: async () => {}, pid: 0x350e });
  return { run, runner, log, closePort: () => onClose(), gone: () => gone, send: (m: unknown) => onMessage(m) };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const image = bytesSource(new Uint8Array(4 << 20).fill(7));

describe('the USB helper process', () => {
  it('carries a write and ends when the worker\'s port closes', async () => {
    const h = start({});
    await h.runner.run(['rfi']);
    expect((await h.runner.run(['wl', '0', h.runner.mountSource(image)])).code).toBe(0);
    h.closePort();
    expect(await h.run.ended).toEqual({ code: 0, signal: null });
    expect(alive(h.run.pid!)).toBe(false);
  });
  it('is stopped in the middle of a write (Cancel ends the worker)', async () => {
    const h = start({ stuckAtWrite: 3 });
    await h.runner.run(['rfi']);
    h.runner.run(['wl', '0', h.runner.mountSource(image)]).catch(() => {});
    await new Promise((r) => setTimeout(r, 300));
    h.closePort();
    await h.run.ended;
    expect(alive(h.run.pid!)).toBe(false);
  });
  it('is killed when it does not end by itself', async () => {
    const h = start({ stubborn: true }, { killMs: 200 });
    await h.runner.run(['rfi']);
    h.closePort();
    expect((await h.run.ended).signal).toBe('SIGKILL');
  });
  it('a crash fails the write, saying what it was busy with', async () => {
    const h = start({ crashAtWrite: 3 });
    await h.runner.run(['rfi']);
    await expect(h.runner.run(['wl', '64', h.runner.mountSource(image)])).rejects.toThrow(HelperGone);
    expect(h.gone()).toBe('The USB helper stopped (exit code 5). It was busy with: write at sector 320, 65536 bytes.');
    expect(h.log.join('\n')).toMatch(/stopped at sector 320 \(65536 bytes asked\), 131072 of 4194304 bytes done before it/);
    await h.run.ended;
  });
  it('a helper that hangs is killed, and the write fails', async () => {
    const h = start({ stuckAtWrite: 2 }, { limitMs: 1500 });
    await h.runner.run(['rfi']);
    await expect(h.runner.run(['wl', '0', h.runner.mountSource(image)])).rejects.toThrow(HelperGone);
    expect(h.gone()).toBe('The USB helper did not answer in 2 s and was stopped. It was busy with: write at sector 128, 65536 bytes.');
    await h.run.ended;
    expect(alive(h.run.pid!)).toBe(false);
  });
  it('lets nothing but one known request at a time through', async () => {
    const h = start({});
    h.send(Uint8Array.of(0x58, 1, 2));
    await h.run.ended;
    expect(h.gone()).toBe('A USB request was not understood.');
  });
  it('says when there is no helper', async () => {
    let gone = '';
    const run = runHelper({ exec: join(dir, 'missing.exe'), args: [] }, { post: (m) => { if ('gone' in m) gone = m.gone; }, onMessage: () => {}, onClose: () => {}, close: () => {} });
    await run.ended;
    expect(gone).toMatch(/could not be started \(.*ENOENT/);
  });
});
