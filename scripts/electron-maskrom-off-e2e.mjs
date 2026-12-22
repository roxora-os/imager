// Writes over Maskrom are off on Windows (src/shared/maskrom-host.ts). The
// real app shown as a Windows, Linux and macOS computer, and the web build in
// a browser that says it runs on Windows or Linux, with the sample catalog
// and made-up drives:
//   Windows: Maskrom cannot be chosen and says why, no word about WinUSB, no
//   worker, the main process gives out no loader and prepares no image; an
//   SD card and an image file can still be chosen up to the review.
//   Linux and macOS: the Maskrom steps with the live line, as before.
// Only the name of the system is changed; this is not a test on Windows.
//   npm run build && node scripts/build-web.mjs && node scripts/electron-maskrom-off-e2e.mjs
import { _electron as electron } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'maskrom-off-'));
const EN = 'Writing over Maskrom is not supported on Windows for now. Use Linux or macOS.';
const ZH = 'Windows 上暂不支持通过 MaskROM 写入，请用 Linux 或 macOS';
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`); if (!ok) failures++; };
const NEXT = '.pf-v6-c-wizard__footer button:has-text("Next"), .pf-v6-c-wizard__footer button:has-text("下一步")';
const REVIEW = '.pf-v6-c-wizard__footer button.pf-m-primary';
const body = (page) => page.evaluate(() => document.body.innerText);
const base = { ...process.env };
delete base.ELECTRON_RUN_AS_NODE;

/** From the board to the Destination step for the ROCK 4D. */
async function toDestination(page) {
  await page.waitForSelector('.board-search input');
  await page.fill('.board-search input', 'rock4d');
  await page.press('.board-search input', 'Enter');
  await page.click(NEXT);
  await page.click(NEXT);
}

async function desktop(platform, lang, fn) {
  const app = await electron.launch({ args: ['.', '--dev-sample'], env: { ...base, ROXORA_IMAGER_HIDDEN: '1', ROXORA_IMAGER_SAMPLE: '1',
    ROXORA_IMAGER_FAKE_DRIVES: '1', ROXORA_IMAGER_FAKE_UPDATE: 'current', ROXORA_IMAGER_USB_NONE: '1', ROXORA_IMAGER_SHOW_PLATFORM: platform,
    XDG_CONFIG_HOME: join(tmp, `config-${platform}`) } });
  try {
    const page = await app.firstWindow();
    await page.addInitScript(() => { window.workers = 0; const W = window.Worker; window.Worker = class extends W { constructor(...a) { super(...a); window.workers++; } }; });
    await page.evaluate((l) => localStorage.setItem('lang', l), lang);
    await page.reload();
    await toDestination(page);
    await page.waitForSelector('#method-maskrom');
    await fn(page);
  } finally { await app.close(); }
}

try {
  for (const [lang, words] of [['en', EN], ['zh-CN', ZH]]) {
    await desktop('win32', lang, async (page) => {
      const text = await body(page);
      check(await page.isDisabled('#method-maskrom') && text.includes(words), `Windows, ${lang}: Maskrom cannot be chosen, and the page says why`);
      check(await page.locator('#maskrom-live').count() === 0 && !/zadig|winusb/i.test(text), `Windows, ${lang}: no live line, nothing about WinUSB`);
      const refused = await page.evaluate(async () => [
        (await window.imager.getLoader('rk3576_spl_loader.bin')).error, (await window.imager.prepareMaskrom('any', 'image')).error]);
      check(refused.every((x) => x === EN), `Windows, ${lang}: the main process gives out no loader and prepares no image`);
      await page.click('text=SanDisk');
      check(!(await page.isDisabled(REVIEW)), `Windows, ${lang}: a USB drive can be chosen`);
      await page.click(REVIEW);
      check((await body(page)).includes('SanDisk'), `Windows, ${lang}: and gets to the review`);
      check(await page.evaluate(() => window.workers) === 0, `Windows, ${lang}: no Maskrom worker was started`);
    });
  }
  for (const platform of ['linux', 'darwin']) {
    await desktop(platform, 'en', async (page) => {
      check(!(await page.isDisabled('#method-maskrom')) && !(await body(page)).includes(EN), `${platform}: Maskrom can be chosen`);
      await page.click('label[for=method-maskrom]');
      await page.waitForSelector('#maskrom-live');
      check(await page.locator('#connect').count() > 0, `${platform}: the Maskrom steps and the live line`);
    });
  }

  // The web build, served under /imager/ as on GitHub Pages (scripts/web-shots.mjs).
  const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = normalize(join('web-dist', url.pathname.replace(/^\/imager\//, '') || 'index.html'));
    try { const d = readFileSync(p); res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream' }).end(d); } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  writeFileSync(join(tmp, 'main.cjs'), "const { app } = require('electron'); app.whenReady(); app.on('window-all-closed', () => {});\n");
  for (const [system, off] of [['Windows', true], ['Linux', false]]) {
    const app = await electron.launch({ args: [join(tmp, 'main.cjs')], env: { ...base, XDG_CONFIG_HOME: join(tmp, `web-${system}`) } });
    try {
      await app.evaluate(async ({ app: a, BrowserWindow }) => {
        await a.whenReady();
        const win = new BrowserWindow({ width: 1100, height: 760, show: false, webPreferences: { offscreen: true } });
        await win.loadURL('about:blank');
      });
      const page = await app.firstWindow();
      await page.addInitScript((s) => { Object.defineProperty(navigator, 'userAgentData', { value: { platform: s }, configurable: true }); }, system);
      await page.goto(`http://127.0.0.1:${server.address().port}/imager/?sample=1`);
      // The first visit registers coi-serviceworker.js and reloads once.
      for (let i = 0; i < 10; i++) {
        try { await page.waitForFunction(() => self.crossOriginIsolated, null, { timeout: 3000 }); break; } catch { /* reloading */ }
      }
      await page.evaluate(() => localStorage.setItem('lang', 'en'));
      await page.reload();
      await page.waitForSelector('h2:has-text("Board")');
      check((await body(page)).includes(EN) === off, `web, a browser on ${system}: ${off ? 'the first step says it' : 'nothing about it'}`);
      await toDestination(page);
      await page.waitForSelector('h2:has-text("Destination")');
      const text = await body(page);
      check(text.includes(EN) === off && (await page.locator('#connect').count() === 0) === off, `web, ${system}: ${off ? 'the Destination step says it, without the Maskrom steps' : 'the Maskrom steps'}`);
      check(!/zadig|winusb/i.test(text), `web, ${system}: nothing about WinUSB`);
      if (off) {
        check(await page.isDisabled(REVIEW), 'web, Windows: no way on to the review');
        check(await page.evaluate(async () => (await window.imager.getLoader('rk3576_spl_loader.bin')).error) === EN, 'web, Windows: no loader');
      }
    } finally { await app.close(); }
  }
  server.close();
} catch (e) {
  console.log(`FAIL: ${e.stack ?? e}`);
  failures++;
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
