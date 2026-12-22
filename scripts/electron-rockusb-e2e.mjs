// The Windows way to a board (src/rockusb) in the real app, on any system:
// the app shown as Windows in its test mode, with a simulated USB helper
// process (test/fake-rockusb-process.ts) in place of the real one. Page,
// worker, message port, main process and helper pipe are the real ones.
//   1. the pages: the test note, the driver line (Rockusb, WinUSB, none);
//   2. a bootloader to the SPI NOR flash from the page, its copy kept first;
//   3. an image of 300 MB through the worker, read back whole;
//   4. an update.img, checked on the storage;
//   5. a worker stopped in the middle of a write, and a helper that crashes;
//   6. without the test mode it stays off.
// This is not a test on Windows: no driver and no board take part.
//   npm run build && node scripts/electron-rockusb-e2e.mjs
import { _electron as electron } from 'playwright-core';
import { build } from 'esbuild';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'rockusb-e2e-'));
const helper = join(tmp, 'helper.mjs');
await build({ entryPoints: ['test/fake-rockusb-process.ts'], bundle: true, platform: 'node', format: 'esm', outfile: helper, logLevel: 'warning' });
await build({ stdin: { contents: "export * from './test/update-fixture'; export { syntheticLoader } from './test/synthetic-loader';", resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', outfile: join(tmp, 'more.mjs'), logLevel: 'warning' });
const { synthUpdateImg, synthSparse, syntheticLoader } = await import(join(tmp, 'more.mjs'));
const factory = join(tmp, 'update.img');
writeFileSync(factory, synthUpdateImg({ loader: syntheticLoader(), sparse: synthSparse(0xdd) }));
const big = join(tmp, 'big.img');
const BIG = 300 * 1000 * 1024;
writeFileSync(big, Buffer.concat(Array(300).fill(randomBytes(BIG / 300))));
const bigSha = createHash('sha256').update(readFileSync(big)).digest('hex');
const boot = join(tmp, 'bootloader.img');
writeFileSync(boot, randomBytes(1 << 20));
const pids = join(tmp, 'pids');

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`); if (!ok) failures++; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const helpers = () => { try { return readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number); } catch { return []; } };
const allEnded = async () => {
  for (let i = 0; i < 40; i++) { if (helpers().length > 0 && !helpers().some(alive)) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
};
const body = (page) => page.evaluate(() => document.body.innerText);
const footer = (words) => `.pf-v6-c-wizard__footer button:has-text("${words}")`;

async function app(fake, pnp, fn, more = {}, args = []) {
  rmSync(pids, { force: true });
  const env = { ...process.env, ROXORA_IMAGER_HIDDEN: '1', ROXORA_IMAGER_FAKE_DRIVES: '1', ROXORA_IMAGER_FAKE_UPDATE: 'current', ROXORA_IMAGER_USB_NONE: '1',
    ROXORA_IMAGER_SHOW_PLATFORM: 'win32', ROXORA_IMAGER_ROCKUSB_TEST: '1', ROXORA_IMAGER_ROCKUSB_HELPER: JSON.stringify([process.execPath, helper]),
    FAKE_ROCKUSB: JSON.stringify(fake), PID_FILE: pids, ROXORA_IMAGER_FAKE_PNP: JSON.stringify(pnp), ROXORA_IMAGER_TEST_SERVE: big,
    ROXORA_IMAGER_TEST_PICK: boot, XDG_CONFIG_HOME: join(tmp, 'config'), ...more };
  delete env.ELECTRON_RUN_AS_NODE;
  const a = await electron.launch({ args: ['.', ...args], env });
  try {
    const page = await a.firstWindow();
    await page.evaluate(() => localStorage.setItem('lang', 'en'));
    await page.reload();
    await page.waitForSelector('h2');
    await fn(page, a);
  } catch (e) { console.log(await a.firstWindow().then(body).catch(() => '')); throw e; } finally { await a.close(); }
}
async function toMaskrom(page) {
  await page.fill('.board-search input', 'rock4d');
  await page.press('.board-search input', 'Enter');
  await page.click(footer('Next'));
  await page.click(footer('Next'));
  await page.waitForSelector('#method-maskrom');
}
/** One job in the real worker, port, main process and helper, without the pages in front of it. */
const direct = (page, job, stopAfter) => page.evaluate(async ([wanted, stop]) => {
  const { url } = await window.imager.getLoader('rk3576_spl_loader.bin');
  const w = new Worker('maskrom-worker.js', { type: 'module' });
  const { port1, port2 } = new MessageChannel();
  window.postMessage({ type: 'maskrom-rockusb' }, location.origin, [port2]);
  const lines = [];
  const file = 'app://local/file/test';
  const size = Number((await fetch(file, { headers: { Range: 'bytes=0-0' } })).headers.get('content-range').split('/')[1]);
  const result = await new Promise((resolve) => {
    w.onmessage = (e) => {
      if (e.data.type === 'log') lines.push(e.data.line);
      else if (e.data.type === 'result') resolve(e.data.result);
    };
    w.postMessage({ type: 'start', loaderUrl: url, moduleUrl: 'none', wasmUrl: 'none', pid: 0x350e, rockusb: { port: port1, blockSectors: 128 },
      fileUrl: file, size, sha256: null, storageCode: 1, storageLabel: 'eMMC', verify: true, resetAfter: true, ...wanted }, [port1]);
    if (stop) setTimeout(() => resolve('stopped'), stop);
  });
  w.terminate();
  return { result, lines, size };
}, [job, stopAfter ?? 0]);
const ROCKUSB = [{ productId: 0x350e, service: 'Rockusb' }];
const board = { awayFor: 2, slowLoader: 1 };

try {
  for (const [pnp, words] of [[ROCKUSB, /An RK3576 board in Maskrom mode is connected/], [[{ productId: 0x350e, service: 'WinUSB' }], /on the WinUSB driver, not on Rockchip's Rockusb driver/],
    [[{ productId: 0x350e, service: '' }], /Windows has no driver for it/], [[], /No board in Maskrom mode yet/]]) {
    await app(board, pnp, async (page, a) => {
      await toMaskrom(page);
      await page.click('label[for=method-maskrom]');
      await page.waitForSelector('#maskrom-live');
      check(words.test(await page.evaluate(() => document.querySelector('#maskrom-live').textContent)), `the driver line with ${JSON.stringify(pnp)}`);
      if (pnp !== ROCKUSB) return;
      check(await (await a.browserWindow(page)).evaluate((w) => w.getTitle()) === 'Roxora Imager TEST', 'the window title says TEST');
      const t = await body(page);
      check(/Test: Maskrom through Rockchip's Rockusb driver/.test(t) && !/zadig/i.test(t), 'the page says that this is a test');
    }, {}, ['--dev-sample']);
  }

  // From the page: sample data cannot be written, so this needs the list of releases from GitHub.
  const saved = join(tmp, 'after.bin');
  const spi = { ...board, storages: { 1: 62008590336, 9: 16 << 20 }, current: 1 };
  await app({ ...spi, saveTo: saved }, ROCKUSB, async (page) => {
    if (!(await page.waitForSelector('.board-search input', { timeout: 60000 }).catch(() => null))) { console.log('skipped: the write from the page, the releases did not load'); return; }
    await toMaskrom(page);
    await page.click('label[for=method-maskrom]');
    await page.click('label[for=storage-spinor]');
    await page.click('label[for=src-file]');
    await page.click('button:has-text("Choose file")');
    await page.waitForSelector('text=bootloader.img');
    await page.click(footer('Review'));
    await page.click(footer('Erase and write'));
    await page.click('.pf-v6-c-modal-box__footer button:has-text("Erase and write")');
    await page.waitForSelector('h2:has-text("Done"), h2:has-text("Stopped")', { timeout: 120000 });
    const t = await body(page);
    check(/Written and verified/.test(t), 'a bootloader to the SPI NOR flash, from the page, read back');
    const kept = await page.locator('#spi-backup').innerText().catch(() => '');
    const dir = /was copied to (.+?) \(/.exec(kept)?.[1] ?? '';
    check(!!dir && existsSync(join(dir, 'spi-nor-before.bin')) && statSync(join(dir, 'spi-nor-before.bin')).size === 16 << 20, 'the flash as it was is kept first');
    check(await allEnded(), 'the helper ended with the job');
    check(readFileSync(saved).subarray(0, 1 << 20).equals(readFileSync(boot)), 'and the storage holds it');
  });

  await app(board, ROCKUSB, async (page) => {
    const r = await direct(page, { sha256: bigSha });
    if (!r.result.ok) console.log(r.lines.slice(-30).join('\n'), r.result);
    check(r.result.ok && r.result.verified === 'match' && r.size === BIG, '300 MB through worker, port, main process and helper, read back whole');
    console.log(`  ${r.lines.find((l) => l.startsWith('Write: '))}`);
    check(await allEnded(), 'the helper ended with the worker');
  });

  await app({ ...board, saveTo: saved }, ROCKUSB, async (page) => {
    const r = await direct(page, { updateImage: true });
    if (!r.result.ok) console.log(r.lines.join('\n'), r.result);
    check(r.result.ok && r.result.checks.unsure === 0, 'an update.img: partition table, boot loader and partitions');
    check(await allEnded(), 'the helper ended');
    const disk = readFileSync(saved);
    const at = (lba, n) => disk.subarray(lba * 512, lba * 512 + n);
    check(at(1, 8).toString() === 'EFI PART' && at(64, 4).toString() === 'RKNS' && at(0x4000, 4096).every((x) => x === 0x55) && at(0x6800, 6000).every((x) => x === 0xbb), 'each at its place');
    check(at(0x26800, 16384).every((x) => x === 0xdd) && at(0x26800 + 96, 4).equals(Buffer.from([1, 2, 3, 4])), 'the sparse partition is unpacked');
  }, { ROXORA_IMAGER_TEST_SERVE: factory });

  await app({ ...board, stuckAtWrite: 20 }, ROCKUSB, async (page) => {
    const r = await direct(page, {}, 8000);
    check(r.result === 'stopped' && helpers().length > 0, 'a write that hangs keeps its helper until the worker is stopped');
    check(await allEnded(), 'and then the helper ends');
  });

  await app({ ...board, crashAtWrite: 20 }, ROCKUSB, async (page) => {
    const r = await direct(page, {});
    check(r.result.ok === false && r.result.partly === true && /^The USB helper stopped \(exit code 5\)\. It was busy with: write at sector \d+, 65536 bytes\.$/.test(r.result.reason),
      `a helper that crashes is named, with what it did (${r.result.reason})`);
    check(await allEnded(), 'and no helper is left');
  });

  await app(board, ROCKUSB, async (page) => {
    await toMaskrom(page);
    check(await page.isDisabled('#method-maskrom'), 'without the test mode it stays off');
    await page.evaluate(() => { const { port2 } = new MessageChannel(); window.postMessage({ type: 'maskrom-rockusb' }, location.origin, [port2]); });
    await page.waitForTimeout(1000);
    check(helpers().length === 0, 'and the main process starts no helper');
  }, { ROXORA_IMAGER_ROCKUSB_TEST: '' }, ['--dev-sample']);
} catch (e) {
  console.log(`FAIL: ${e.stack ?? e}`);
  failures++;
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
