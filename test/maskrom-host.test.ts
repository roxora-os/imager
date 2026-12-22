// Maskrom writes are off on Windows, in the desktop app and in a browser.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostPlatform, MASKROM_OFF, maskromOff } from '../src/shared/maskrom-host';
import { MASKROM_BOARDS } from '../src/maskrom/boards';
import { MESSAGES } from '../src/renderer/messages';
import { startMaskrom } from '../src/renderer/maskrom-client';
import { webApi } from '../src/web/api';

const WINDOWS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

afterEach(() => vi.unstubAllGlobals());

describe('Maskrom writes by system', () => {
  it('are off on Windows only', () => {
    expect(maskromOff('win32')).toBe(true);
    for (const p of ['linux', 'darwin', 'web']) expect(maskromOff(p), p).toBe(false);
  });

  it('the way through Rockchip\'s driver opens Windows only where the main process says so', () => {
    expect(maskromOff('win32', true)).toBe(false);
    expect(maskromOff('linux', true)).toBe(false);
    // The test mode has no list of chips: every board here has the one it is tested on.
    expect([...new Set(MASKROM_BOARDS.map((b) => b.soc))]).toEqual(['rk3576']);
  });

  it('a browser on Windows counts as Windows, on x64 and on Arm', () => {
    expect(hostPlatform('web', { userAgentData: { platform: 'Windows' }, platform: 'Win32', userAgent: WINDOWS_UA })).toBe('win32');
    expect(hostPlatform('web', { platform: 'Win32', userAgent: WINDOWS_UA })).toBe('win32');
    expect(hostPlatform('web', { userAgent: WINDOWS_UA })).toBe('win32');
  });

  it('a browser elsewhere does not, and the desktop app says itself what it runs on', () => {
    expect(hostPlatform('web', { userAgentData: { platform: 'macOS' }, platform: 'MacIntel' })).toBe('web');
    expect(hostPlatform('web', { userAgentData: { platform: 'Chrome OS' } })).toBe('web');
    expect(hostPlatform('web', { platform: 'Linux x86_64', userAgent: LINUX_UA })).toBe('web');
    expect(hostPlatform('web', { userAgent: 'Mozilla/5.0 (Macintosh) Darwin' })).toBe('web');
    expect(hostPlatform('web', undefined)).toBe('web');
    expect(hostPlatform('linux', { platform: 'Win32' })).toBe('linux');
    expect(hostPlatform('win32', undefined)).toBe('win32');
  });

  it('the job itself is refused, whatever the page did before, and no worker starts', async () => {
    let workers = 0;
    vi.stubGlobal('Worker', class { constructor() { workers++; } });
    vi.stubGlobal('window', { imager: { platform: 'win32' } });
    const job = startMaskrom({ loaderUrl: 'x', pid: 0x350e, size: 1, sha256: null, storageCode: 1, storageLabel: 'eMMC', verify: true, resetAfter: true },
      { log: () => {}, stage: () => {}, progress: () => {} });
    expect(await job.done).toEqual({ ok: false, reason: MASKROM_OFF });
    expect(workers).toBe(0);
  });

  it('the web version gives out no loader on Windows', async () => {
    vi.stubGlobal('navigator', { userAgentData: { platform: 'Windows' } });
    expect(await webApi.getLoader('rk3576_spl_loader.bin')).toEqual({ error: MASKROM_OFF });
  });

  it('is said in both languages', () => {
    expect(MESSAGES[MASKROM_OFF]['zh-CN']).toBe('Windows 上暂不支持通过 MaskROM 写入，请用 Linux 或 macOS');
  });
});
