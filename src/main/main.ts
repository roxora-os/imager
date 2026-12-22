// The Electron main process: the window, the app:// protocol, WebUSB access
// for the Maskrom worker, and everything that touches disks or the network.

import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, net, powerSaveBlocker, screen, session, shell, type WebContents } from 'electron';
import { randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { homedir, release as osRelease, type as osType, userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import * as drivelist from 'drivelist';
import { formatBytes } from '../shared/format';
import { classifyDrives, isOfferedTarget, type DriveInfo } from '../shared/targets';
import { withDiskFacts } from './linux-disks';
import type { UpdateImageFile, JobProgress, JobResult, LocalImage, PreparedFile, SaveSubject, SaveTarget } from '../shared/ipc';
import type { CatalogImage } from '../shared/catalog';
import { partitionedSize } from '../maskrom/spi-check';
import { loadReleases, loadSample, writableImage, writableImages, type CatalogState } from './catalog-source';
import { helperLaunch, runHelper, sudoPromptElevate } from './elevate';
import { decompress, detectCompression, fetchImage, forgetFile, serveFile, serveFileAs, servedPaths } from './images';
import { cacheInfo, clearCache, inCache } from './cache';
import { checkUpdateMd5, inspectUpdateImage } from './update-image';
import { planFactory, summarize } from '../maskrom/rkfw';
import { isChannel } from '../shared/channel';
import { ensureLoader } from './loader-cache';
import { describeLocal, measureFile, sha256OfFile } from './local-image';
import { handleProtocol, ORIGIN, registerScheme } from './protocol';
import { macWrite } from './mac-write';
import { freeBytes, saveImage } from './save-image';
import { loadSettings, saveSettings } from './settings';
import { afterUpdateCleanup, cancelUpdate, checkForUpdate, installUpdate, restartApp } from './updater';
import { installUsbHandlers, ROCKCHIP_VID, type UsbChoice } from './usb';
import { factsFrom, fullLog, issueUrl, type Who } from '../shared/report';
import { keepSpiBackup } from './spi-backup';
import { keepAwake } from './keep-awake';
import { MASKROM_OFF, maskromOff } from '../shared/maskrom-host';
import { runHelper as runRockusbHelper, type HelperCommand, type HelperRun } from './rockusb-helper';
import { rockchipPnp } from './pnp-rockchip';
import { DEFAULT_BLOCK, MAX_BLOCK_SECTORS } from '../rockusb/runner';

registerScheme();

// --dev-sample loads the sample catalog from the release contract instead of
// GitHub. Its entries can be browsed but never written: the write handlers
// only accept ids from the real releases (catalog-source.ts).
const DEV_SAMPLE = process.argv.includes('--dev-sample') || process.env.ROXORA_IMAGER_SAMPLE === '1';
// For screenshots and tests: do not show the window.
const HIDDEN = process.env.ROXORA_IMAGER_HIDDEN === '1';

/** This system; for tests and screenshots (unpackaged builds only), another one. */
const shownPlatform = (): string => (!app.isPackaged && process.env.ROXORA_IMAGER_SHOW_PLATFORM) || process.platform;

// The way to a board through Rockchip's Rockusb driver, still under test (docs/rockusb.md): opened by the
// variable, for developers, or in a test build: rockusb-app.yml puts this file into its installer, release.yml
// never does. x64 Windows alone, also not the x64 app on an Arm computer: Rockchip has no arm64 driver.
const ROCKUSB = shownPlatform() === 'win32' && (process.platform !== 'win32' || (process.arch === 'x64' && !app.runningUnderARM64Translation))
  && (process.env.ROXORA_IMAGER_ROCKUSB_TEST === '1' || (app.isPackaged && existsSync(join(process.resourcesPath, 'rockusb', 'TEST-BUILD'))));
/** Sectors per command; the test mode can try others. */
const ROCKUSB_BLOCK = Math.min(MAX_BLOCK_SECTORS, Math.max(1, Math.floor(Number(process.env.ROXORA_IMAGER_ROCKUSB_BLOCK || DEFAULT_BLOCK)) || DEFAULT_BLOCK));

const appDir = app.getAppPath();
const resourcesDir = join(appDir, 'resources');
const cacheDir = () => join(app.getPath('userData'), 'images');
// Rockchip's Maskrom loaders, built from rkbin on first use (loader-cache.ts).
const loaderDir = () => join(app.getPath('userData'), 'loaders');

const WRITER = process.platform === 'win32' ? 'roxora-imager-writer.exe' : 'roxora-imager-writer';
// On macOS the disk is opened by Apple's authopen instead (mac-write.ts).
const RAWDISK = 'roxora-imager-rawdisk';
function writerPath(name = WRITER): string {
  return app.isPackaged ? join(process.resourcesPath, 'writer', name) : join(appDir, 'build-res', 'writer', name);
}

let win: BrowserWindow | null = null;
let job: AbortController | null = null;
const pendingUsb = new Map<number, (id: string) => void>();

function sendProgress(wc: WebContents, p: JobProgress) {
  if (!wc.isDestroyed()) wc.send('job:progress', p);
}

function askUsb(wc: WebContents, choices: UsbChoice[]): Promise<string> {
  return new Promise((resolve) => {
    pendingUsb.get(wc.id)?.('');
    pendingUsb.set(wc.id, resolve);
    wc.send('usb:choose', choices.map((c) => ({ deviceId: c.deviceId, productName: c.productName, productId: c.productId })));
  });
}

function createWindow() {
  // Never larger than the screen's work area (a 1366x768 laptop at 125%
  // has 1093x614 to give): a window taller than the screen hides its
  // bottom, the wizard's buttons with it, and no scrolling inside it can
  // reach that. At least 560 high (as Maskrom Studio): at 480 the content
  // kept about 250 px and the review needed scrolling for what is erased.
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1100, area.width), height: Math.min(760, area.height),
    minWidth: Math.min(720, area.width), minHeight: Math.min(560, area.height),
    show: false,
    // A test build must not be taken for the released app.
    title: ROCKUSB ? 'Roxora Imager TEST' : 'Roxora Imager',
    // The design icon (resources/icons/, from roxora-os/design) for the title
    // bar and task switcher on Linux and Windows; macOS uses the bundle's .icns.
    icon: join(resourcesDir, 'icons', 'png', 'roxora-imager-256.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1d21' : '#f0f0f0',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(appDir, 'build', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Hidden runs (screenshots, tests) render off screen so they can be captured.
      ...(HIDDEN ? { offscreen: true } : {}),
    },
  });
  // The page's own <title> has no TEST in it.
  if (ROCKUSB) win.on('page-title-updated', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/(github\.com\/roxora-os\/|roxora-os\.github\.io\/)/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) e.preventDefault(); });
  // Closing the window in the middle of a write leaves the board, card or drive half written: ask first.
  win.on('close', (e) => {
    if (!busy || HIDDEN || !win) return;
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: [busy.stay, busy.leave], defaultId: 0, cancelId: 0, noLink: true, title: busy.title, message: busy.title, detail: busy.text,
    });
    if (choice === 0) e.preventDefault();
    else busy = null;
  });
  if (!HIDDEN) win.once('ready-to-show', () => win?.show());
  win.loadURL(`${ORIGIN}/index.html`);
}

let lastCatalog: CatalogState | null = null;

ipcMain.handle('catalog:load', async (_e, opts: { sample: boolean }) => {
  if (FAKE_NO_RELEASES) return { state: 'none', problems: [], sample: false };
  lastCatalog = opts.sample && DEV_SAMPLE ? loadSample(join(resourcesDir, 'sample-catalog.json')) : await loadReleases();
  return lastCatalog;
});

// For screenshots and UI tests of an unpackaged build only: a made-up drive
// list (device names that cannot exist) and an empty release list.
const FAKE_DRIVES = !app.isPackaged && process.env.ROXORA_IMAGER_FAKE_DRIVES === '1';
const FAKE_NO_RELEASES = !app.isPackaged && process.env.ROXORA_IMAGER_FAKE_RELEASES === 'none';
const fakeDrives: DriveInfo[] = [
  { device: '/dev/roxora-test-sda', description: 'ATA Samsung SSD 870', size: 512e9, mountpoints: [{ path: '/' }],
    isReadOnly: false, isSystem: true, isVirtual: false, isRemovable: false, isCard: false, isUSB: false },
  { device: '/dev/roxora-test-sdb', description: 'SanDisk Ultra 32 GB', size: 31914983424, mountpoints: [{ path: '/media/user/boot' }],
    isReadOnly: false, isSystem: false, isVirtual: false, isRemovable: true, isCard: false, isUSB: true },
  { device: '/dev/roxora-test-mmcblk0', description: 'SD card reader, 2 GB card', size: 1977614336, mountpoints: [],
    isReadOnly: false, isSystem: false, isVirtual: false, isRemovable: true, isCard: true, isUSB: false },
  // A board running from its SD card, with an eMMC and an NVMe drive, as linuxDiskFacts describes them.
  { device: '/dev/roxora-test-mmcblk1', description: 'SD64G', size: 63864569856, mountpoints: [{ path: '/' }, { path: '/boot' }],
    isReadOnly: false, isSystem: true, isVirtual: false, isRemovable: false, isCard: null, isUSB: false,
    internal: 'sd', allMounts: ['/', '/boot'], busy: null },
  { device: '/dev/roxora-test-mmcblk2', description: 'A3A561', size: 62537072640, mountpoints: [],
    isReadOnly: false, isSystem: true, isVirtual: false, isRemovable: false, isCard: null, isUSB: false,
    internal: 'emmc', allMounts: [], busy: null },
  { device: '/dev/roxora-test-nvme0n1', description: 'Samsung SSD 980 500GB', size: 500107862016, mountpoints: [],
    isReadOnly: false, isSystem: true, isVirtual: false, isRemovable: false, isCard: null, isUSB: false,
    internal: 'nvme', allMounts: [], busy: null },
];

ipcMain.handle('drives:list', async (_e, minSize: number, internal?: boolean) => {
  const drives = FAKE_DRIVES ? fakeDrives : await withDiskFacts(await drivelist.list() as unknown as DriveInfo[]);
  return classifyDrives(drives, { minSize, platform: process.platform, internal: internal === true });
});

ipcMain.handle('job:cancel', () => { job?.abort(); });

/** Write an image file to a drive and read it back: macOS through authopen, else the elevated writer. */
async function writeDrive(wc: WebContents, signal: AbortSignal,
  w: { file: string; device: string; extractSize: number; extractSha256: string; internal: boolean }): Promise<JobResult> {
  const out = process.platform === 'darwin'
    ? await macWrite({
      signal, image: w.file, device: w.device, extractSize: w.extractSize, extractSha256: w.extractSha256,
      helperPath: writerPath(RAWDISK),
      onProgress: (p) => sendProgress(wc, { stage: p.stage, bytes: p.bytes, total: w.extractSize, speed: p.speed }),
    })
    : await runHelper({
      signal,
      launch: (dir) => helperLaunch({ writerPath: writerPath(), dir, appImage: process.env.APPIMAGE }),
      args: (socket, token) => [
        '--socket', socket, '--token', token, '--image', w.file, '--device', w.device,
        '--extract-size', String(w.extractSize), '--extract-sha256', w.extractSha256,
        ...(w.internal ? ['--allow-internal'] : []),
      ],
      onMessage: (m) => {
        if (m.type === 'progress') {
          sendProgress(wc, { stage: m.stage, bytes: m.bytes, total: w.extractSize, speed: m.speed });
        }
      },
      elevate: sudoPromptElevate,
    });
  if (out.ok) return { ok: true, sha256: out.sha256 };
  return { ok: false, reason: out.reason, ...(out.detail ? { detail: out.detail } : {}) };
}

ipcMain.handle('sd:write', async (e, imageId: string, device: string, internal?: boolean): Promise<JobResult> => {
  const img = writableImage(imageId);
  if (!img || img.sample) return { ok: false, reason: 'This image is not from a published release and cannot be written.' };
  if (job) return { ok: false, reason: 'Another write is running.' };
  job = new AbortController();
  const wc = e.sender;
  try {
    const file = await fetchImage(img, cacheDir(), (p) => sendProgress(wc, p), job.signal);
    return await writeDrive(wc, job.signal, { file, device, extractSize: img.extractSize, extractSha256: img.extractSha256, internal: internal === true });
  } catch (err) {
    if (job?.signal.aborted) return { ok: false, reason: 'Cancelled.' };
    return { ok: false, reason: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
});

// An image file on this computer for the SD/USB path (local-image.ts). The
// page only holds a token; the path stays here.
let localImage: { token: string; path: string; image: CatalogImage | null; sizeHint: number; extractSize: number } | null = null;

async function describeForPage(path: string): Promise<LocalImage | { error: string }> {
  if (job) return { error: 'Another job is running.' };
  job = new AbortController();
  try {
    const d = await describeLocal(path, writableImages(), { signal: job.signal });
    const token = randomBytes(16).toString('hex');
    localImage = { token, path, image: d.image, sizeHint: d.extractSize || d.size, extractSize: d.extractSize };
    return { token, name: d.name, size: d.size, extractSize: d.extractSize, imageId: d.image?.id ?? null };
  } catch (err) {
    return { error: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
}

// Unpackaged builds only: the file "chosen" without a dialog (an image file, or a file to write over Maskrom), for the screenshots.
const TEST_PICK = !app.isPackaged ? process.env.ROXORA_IMAGER_TEST_PICK : undefined;

ipcMain.handle('sd:pick', async () => {
  if (TEST_PICK) return describeForPage(TEST_PICK);
  const r = await dialog.showOpenDialog(win!, {
    title: 'Choose an image file',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['img', 'xz', 'gz', 'bz2', 'raw'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || r.filePaths.length === 0) return null;
  return describeForPage(r.filePaths[0]);
});

ipcMain.handle('sd:drop', async (_e, path: unknown) => {
  if (typeof path !== 'string' || !path) return { error: 'That is not a file on this computer.' };
  return describeForPage(path);
});

/** A file on this computer that is a release image, checked against the release again, as a download is. Null when it matches. */
async function checkLocalRelease(wc: WebContents, path: string, image: CatalogImage, signal: AbortSignal,
  done: 'written' | 'saved'): Promise<JobResult | null> {
  const total = image.size;
  const got = await sha256OfFile(path, (bytes) => sendProgress(wc, { stage: 'check', bytes, total }), signal);
  if (got === image.sha256) return null;
  return { ok: false, reason: `The file no longer matches the release. Nothing was ${done}.`,
    detail: `sha256 ${got}, release ${image.sha256}` };
}

ipcMain.handle('sd:write-file', async (e, token: string, device: string, internal?: boolean): Promise<JobResult> => {
  const l = localImage;
  if (!l || l.token !== token) return { ok: false, reason: 'Choose the image file again. Nothing was written.' };
  if (job) return { ok: false, reason: 'Another write is running.' };
  job = new AbortController();
  const wc = e.sender;
  const signal = job.signal;
  try {
    let extractSize: number;
    let extractSha256: string;
    if (l.image) {
      const changed = await checkLocalRelease(wc, l.path, l.image, signal, 'written');
      if (changed) return changed;
      ({ extractSize, extractSha256 } = l.image);
    } else {
      // A custom image: its own decompressed data is what the drive must read back as.
      const m = await measureFile(l.path, (bytes) => sendProgress(wc, { stage: 'check', bytes, total: Math.max(l.sizeHint, bytes) }), signal);
      extractSize = m.size;
      extractSha256 = m.sha256;
      const drives = await withDiskFacts(await drivelist.list() as unknown as DriveInfo[]);
      if (!isOfferedTarget(device, drives, { minSize: m.size, platform: process.platform, internal: internal === true })) {
        return { ok: false, reason: `${device} is smaller than the image (${formatBytes(m.size)}), or no longer a drive the imager writes to. Nothing was written.` };
      }
    }
    return await writeDrive(wc, signal, { file: l.path, device, extractSize, extractSha256, internal: internal === true });
  } catch (err) {
    if (signal.aborted) return { ok: false, reason: 'Cancelled. Nothing was written.' };
    return { ok: false, reason: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
});

// Saving the image as a plain .img file (save-image.ts): for Ventoy and the
// like, and for virtual machines. No writer, no pkexec or authopen: the app
// writes the file itself. The page only holds a token for the chosen path.
let saveTarget: { token: string; path: string } | null = null;

// Unpackaged builds only: the path "chosen" without a dialog, for the screenshots.
const TEST_SAVE = !app.isPackaged ? process.env.ROXORA_IMAGER_TEST_SAVE : undefined;

ipcMain.handle('save:pick', async (_e, name: unknown): Promise<SaveTarget | { error: string } | null> => {
  if (job) return { error: 'Another job is running.' };
  // Only a name: the folder is the Downloads folder, then wherever the user goes.
  const offered = typeof name === 'string' ? basename(name) : '';
  let path = TEST_SAVE;
  if (!path) {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Save the image as',
      defaultPath: join(app.getPath('downloads'), offered || 'roxora.img'),
      buttonLabel: 'Choose',
      filters: [{ name: 'Disk images', extensions: ['img'] }, { name: 'All files', extensions: ['*'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (r.canceled || !r.filePath) return null;
    path = r.filePath;
  }
  const dir = dirname(path);
  const free = await freeBytes(dir).catch(() => -1);
  saveTarget = { token: randomBytes(16).toString('hex'), path };
  return { token: saveTarget.token, path, dir, free };
});

ipcMain.handle('save:run', async (e, what: SaveSubject, saveToken: string): Promise<JobResult> => {
  const t = saveTarget;
  if (!t || t.token !== saveToken) return { ok: false, reason: 'Choose where to save the image again. Nothing was saved.' };
  if (job) return { ok: false, reason: 'Another job is running.' };
  job = new AbortController();
  const wc = e.sender;
  const signal = job.signal;
  const onProgress = (bytes: number, total: number) => sendProgress(wc, { stage: 'write', bytes, total });
  try {
    let source: string;
    let expected: { size: number; sha256: string } | null;
    let sizeHint = 0;
    if ('imageId' in what) {
      const img = writableImage(what.imageId);
      if (!img || img.sample) return { ok: false, reason: 'This image is not from a published release and cannot be saved.' };
      // The cache and the checks of the SD path: the download (or its parts, joined) against the release sha256.
      source = await fetchImage(img, cacheDir(), (p) => sendProgress(wc, p), signal);
      expected = { size: img.extractSize, sha256: img.extractSha256 };
    } else {
      const l = localImage;
      if (!l || l.token !== what.localToken) return { ok: false, reason: 'Choose the image file again. Nothing was saved.' };
      source = l.path;
      if (l.image) {
        const changed = await checkLocalRelease(wc, l.path, l.image, signal, 'saved');
        if (changed) return changed;
        expected = { size: l.image.extractSize, sha256: l.image.extractSha256 };
      } else {
        // A custom image: nothing to compare with; its own SHA-256 is reported.
        expected = null;
        // 0 for gzip and bzip2: then a full disk shows only when it fills.
        sizeHint = l.extractSize;
      }
    }
    const out = await saveImage({ source, dest: t.path, expected, sizeHint, onProgress, signal });
    return { ok: true, sha256: out.sha256 };
  } catch (err) {
    if (signal.aborted) return { ok: false, reason: 'Cancelled. Nothing was saved.' };
    return { ok: false, reason: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
});

ipcMain.handle('save:show', (_e, saveToken: string) => {
  if (saveTarget && saveTarget.token === saveToken) shell.showItemInFolder(saveTarget.path);
});

/** The size of the disk a plain image's partition table describes, for the SPI NOR check (maskrom/spi-check.ts). */
async function diskSizeOf(path: string): Promise<number> {
  const fh = await open(path, 'r');
  try {
    const head = Buffer.alloc(1024);
    const { bytesRead } = await fh.read(head, 0, head.length, 0);
    return partitionedSize(head.subarray(0, bytesRead));
  } finally {
    await fh.close();
  }
}

async function prepare(wc: WebContents, path: string, name: string, expected: { size: number; sha256: string } | null,
  signal: AbortSignal): Promise<PreparedFile> {
  const kind = await detectCompression(path);
  if (kind === null) {
    // A plain image is served as it is; its hash is taken while it is written.
    const s = serveFile(path);
    return { token: s.token, url: `${ORIGIN}/file/${s.token}`, size: s.size, sha256: expected?.sha256 ?? null, name,
      diskSize: await diskSizeOf(path) };
  }
  const out = await decompress(path, join(cacheDir(), 'maskrom'), (p) => sendProgress(wc, p), signal, expected?.size);
  if (expected && (out.size !== expected.size || out.sha256 !== expected.sha256)) {
    forgetFile(serveFile(out.path).token, true);
    throw new Error(`The decompressed image does not match the release (sha256 ${out.sha256}, expected ${expected.sha256}).`);
  }
  const s = serveFile(out.path);
  temporary.add(s.token);
  return { token: s.token, url: `${ORIGIN}/file/${s.token}`, size: s.size, sha256: out.sha256, name,
    diskSize: await diskSizeOf(out.path) };
}

const temporary = new Set<string>();

ipcMain.handle('maskrom:prepare', async (e, imageId: string, what: 'image' | 'spi' = 'image') => {
  // Before anything is downloaded.
  if (maskromOff(shownPlatform(), ROCKUSB)) return { error: MASKROM_OFF };
  const img = writableImage(imageId);
  if (!img || img.sample) return { error: 'This image is not from a published release and cannot be written.' };
  if (what === 'spi' && !img.spi) return { error: 'This release has no SPI bootloader for the board.' };
  if (job) return { error: 'Another job is running.' };
  job = new AbortController();
  try {
    if (what === 'spi') {
      // A plain image: served as it is, and the read-back is compared with its release sha256.
      const spi = img.spi!;
      const file = await fetchImage({ ...spi, sample: img.sample }, cacheDir(), (p) => sendProgress(e.sender, p), job.signal);
      return await prepare(e.sender, file, spi.file, { size: spi.size, sha256: spi.sha256 }, job.signal);
    }
    const file = await fetchImage(img, cacheDir(), (p) => sendProgress(e.sender, p), job.signal);
    return await prepare(e.sender, file, img.file, { size: img.extractSize, sha256: img.extractSha256 }, job.signal);
  } catch (err) {
    return { error: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
});

ipcMain.handle('maskrom:pick', async (e) => {
  const r = TEST_PICK ? { canceled: false, filePaths: [TEST_PICK] } : await dialog.showOpenDialog(win!, {
    title: 'Choose an image or bootloader file',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['img', 'bin', 'xz', 'gz', 'bz2'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || r.filePaths.length === 0) return null;
  job = new AbortController();
  try {
    const path = r.filePaths[0];
    return await prepare(e.sender, path, path.split(/[\\/]/).pop() ?? path, null, job.signal);
  } catch (err) {
    return { error: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
});

ipcMain.handle('maskrom:pick-update', async (e): Promise<UpdateImageFile | { error: string } | null> => {
  if (job) return { error: 'Another job is running.' };
  const r = await dialog.showOpenDialog(win!, {
    title: 'Choose the Rockchip update.img',
    properties: ['openFile'],
    filters: [{ name: 'Rockchip firmware package', extensions: ['img'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled || r.filePaths.length === 0) return null;
  const path = r.filePaths[0];
  job = new AbortController();
  try {
    const info = inspectUpdateImage(path);
    const plan = planFactory(info, null);
    if ('stop' in plan) return { error: plan.stop };
    const bad = await checkUpdateMd5(path, info, (bytes, total) => sendProgress(e.sender, { stage: 'check', bytes, total }), job.signal);
    if (bad) return { error: bad };
    const s = serveFile(path);
    return { token: s.token, url: `${ORIGIN}/file/${s.token}`, size: s.size, sha256: null, name: basename(path),
      update: summarize(info, plan), md5Checked: info.md5 !== null };
  } catch (err) {
    return { error: String((err as Error).message ?? err) };
  } finally {
    job = null;
  }
});

ipcMain.handle('maskrom:loader', async (_e, name: string) => {
  // No Maskrom write can start without the loader (shared/maskrom-host.ts).
  if (maskromOff(shownPlatform(), ROCKUSB)) return { error: MASKROM_OFF };
  try {
    await ensureLoader(loaderDir(), name, (url) => net.fetch(url));
    return { url: `${ORIGIN}/loader/${encodeURIComponent(name)}` };
  } catch (err) {
    return { error: String((err as Error).message ?? err) };
  }
});

// Windows: which driver the board is on. For tests (unpackaged builds only), a made-up answer.
ipcMain.handle('maskrom:pnp', () => (!app.isPackaged && process.env.ROXORA_IMAGER_FAKE_PNP ? JSON.parse(process.env.ROXORA_IMAGER_FAKE_PNP) : rockchipPnp()));

// Windows: the Maskrom worker's port to the USB helper, one helper per job (rockusb-helper.ts).
const rockusbCommand = (): HelperCommand => {
  const fake = !app.isPackaged ? process.env.ROXORA_IMAGER_ROCKUSB_HELPER : undefined; // tests: a JSON array, program and arguments
  if (fake) { const [exec, ...args] = JSON.parse(fake) as string[]; return { exec, args, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }; }
  return { exec: app.isPackaged ? join(process.resourcesPath, 'rockusb', 'rockusb-helper.exe') : join(appDir, 'build-res', 'rockusb', 'rockusb-helper.exe'), args: [] };
};
let rockusbRun: HelperRun | null = null;
ipcMain.on('maskrom:rockusb', (e) => {
  const port = e.ports[0];
  if (!port) return;
  if (!ROCKUSB || !(e.senderFrame?.url ?? '').startsWith(`${ORIGIN}/`)) { port.close(); return; }
  // The worker of a job that was stopped may still be closing its port.
  rockusbRun?.stop();
  rockusbRun = runRockusbHelper(rockusbCommand(), {
    post: (m) => port.postMessage(m),
    onMessage: (cb) => { port.on('message', (x) => cb(x.data)); port.start(); },
    onClose: (cb) => { port.on('close', cb); },
    close: () => port.close(),
  });
});
app.on('will-quit', () => rockusbRun?.stop());

// The SPI NOR flash as it was before a write over Maskrom (spi-backup.ts).
ipcMain.handle('maskrom:keep-spi', (_e, board: unknown, data: unknown) => keepSpiBackup(app.getPath('userData'), board, data));

ipcMain.handle('maskrom:release', (_e, token: string) => {
  forgetFile(token, temporary.delete(token));
});

ipcMain.on('usb:answer', (e, deviceId: string) => {
  const r = pendingUsb.get(e.sender.id);
  pendingUsb.delete(e.sender.id);
  r?.(deviceId);
});

ipcMain.handle('settings:get', () => {
  const s = loadSettings();
  return { updateCheck: s.updateCheck, appChannel: s.appChannel, resetAfterMaskrom: s.resetAfterMaskrom };
});
ipcMain.handle('settings:set', (_e, patch: { updateCheck?: boolean; appChannel?: unknown; resetAfterMaskrom?: boolean }) => {
  const s = loadSettings();
  saveSettings({
    ...s,
    ...(typeof patch.updateCheck === 'boolean' ? { updateCheck: patch.updateCheck } : {}),
    // Another tier: the last offer was for the old one.
    ...(isChannel(patch.appChannel) ? { appChannel: patch.appChannel, ...(patch.appChannel !== s.appChannel ? { knownRelease: null, lastUpdateCheck: 0 } : {}) } : {}),
    ...(typeof patch.resetAfterMaskrom === 'boolean' ? { resetAfterMaskrom: patch.resetAfterMaskrom } : {}),
  });
});

ipcMain.handle('cache:info', () => cacheInfo(app.getPath('userData')));
ipcMain.handle('cache:clear', () => {
  const data = app.getPath('userData');
  // A job may be downloading into the cache; a file served to the Maskrom
  // worker (while it writes) may be a cached image itself.
  return clearCache(data, { busy: job !== null || servedPaths().some((p) => inCache(data, p)) });
});

ipcMain.handle('update:check', (_e, force: boolean) => checkForUpdate(force === true));
// Only after the user pressed Update and confirmed (the page asks), and never during a write.
ipcMain.handle('update:install', (e) => (job
  ? { ok: false, reason: 'A write is running. Update when it is done.' } : installUpdate(e.sender)));
ipcMain.handle('update:cancel', () => cancelUpdate());
ipcMain.handle('update:restart', () => { if (!job) restartApp(); });
// Copy buttons. The page has no clipboard permission of its own (usb.ts
// grants nothing but USB), so navigator.clipboard does nothing there.
ipcMain.handle('clipboard:write', (_e, text: unknown) => {
  if (typeof text !== 'string' || text.length > 20000) return false;
  clipboard.writeText(text);
  return true;
});
ipcMain.handle('open-external', (_e, url: string) => {
  if (/^https:\/\/(github\.com\/roxora-os\/|roxora-os\.github\.io\/)/.test(url)) return shell.openExternal(url);
});

// --- reporting a problem (shared/report.ts) ---
// The page sends what it showed; the facts of this computer and the
// scrubbing are added here. The issue opens in the browser, filled in, for
// the user to read, change and send; the app sends nothing.
declare const __BUILD_COMMIT__: string;
const reporter = (): Who => ({ home: homedir(), user: (() => { try { return userInfo().username; } catch { return ''; } })() });
const reportFacts = (f: unknown) => factsFrom(f, {
  version: app.getVersion(), commit: typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : 'unknown',
  os: `${osType()} ${osRelease()}`, arch: process.arch,
});
ipcMain.handle('report:open', (_e, f: unknown) => shell.openExternal(issueUrl(reportFacts(f), reporter())));
/** The whole log, scrubbed, into a file the user picks (to attach to the issue). */
ipcMain.handle('report:save-log', async (_e, f: unknown): Promise<{ path: string } | { error: string } | null> => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const opts = { title: 'Save the log', defaultPath: join(app.getPath('documents'), `roxora-imager-log-${stamp}.txt`),
    filters: [{ name: 'Text', extensions: ['txt'] }] };
  const w = BrowserWindow.getFocusedWindow();
  const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return null;
  try {
    writeFileSync(r.filePath, fullLog(reportFacts(f), reporter()));
    return { path: r.filePath };
  } catch (err) {
    return { error: String((err as Error).message ?? err) };
  }
});

ipcMain.on('app:info', (e) => {
  e.returnValue = { platform: shownPlatform(), version: app.getVersion(), devSample: DEV_SAMPLE, dataDir: app.getPath('userData'),
    ...(ROCKUSB ? { rockusb: { blockSectors: ROCKUSB_BLOCK } } : {}) };
});
ipcMain.on('theme', (_e, t: 'light' | 'dark') => { nativeTheme.themeSource = t; });
/** A write is running: the words to ask with before the window closes, in the page's language (null: nothing runs). */
let busy: { title: string; text: string; stay: string; leave: string } | null = null;
const awake = keepAwake(powerSaveBlocker);
ipcMain.on('app:busy', (_e, ask: unknown) => {
  const a = ask as Record<string, unknown> | null;
  busy = a && ['title', 'text', 'stay', 'leave'].every((k) => typeof a[k] === 'string')
    ? { title: String(a.title), text: String(a.text), stay: String(a.stay), leave: String(a.leave) } : null;
  awake(busy !== null);
});

app.whenReady().then(() => {
  afterUpdateCleanup();
  handleProtocol(join(appDir, 'build', 'renderer'), resourcesDir, loaderDir());
  // Unpackaged builds only: let the WebUSB smoke test (scripts/usb-smoke.mjs)
  // reach a device that is not a Rockchip board, and serve it a test file.
  const testVid = !app.isPackaged ? Number(process.env.ROXORA_IMAGER_USB_TEST_VID ?? NaN) : NaN;
  // ROXORA_IMAGER_USB_NONE: no USB device at all, so the screenshots of a
  // Maskrom write that finds no board never reach a real one.
  const noUsb = !app.isPackaged && process.env.ROXORA_IMAGER_USB_NONE === '1';
  const vendorIds = noUsb ? [] : Number.isInteger(testVid) ? [ROCKCHIP_VID, testVid] : [ROCKCHIP_VID];
  if (!app.isPackaged && process.env.ROXORA_IMAGER_TEST_SERVE) serveFileAs('test', process.env.ROXORA_IMAGER_TEST_SERVE);
  if (!app.isPackaged && process.env.ROXORA_IMAGER_TEST_SERVE_XZ) serveFileAs('xz', process.env.ROXORA_IMAGER_TEST_SERVE_XZ);
  installUsbHandlers(session.defaultSession, { origins: [ORIGIN], vendorIds }, askUsb);
  createWindow();
});

app.on('window-all-closed', () => app.quit());

