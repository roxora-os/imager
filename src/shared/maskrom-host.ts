// Where this app can write a board over Maskrom, by system.
//
// On Linux and macOS it works (WebUSB), and in a browser there too. On
// Windows it does not: on the PCs tried, the board was found and opened, but
// every control transfer to it failed, and why is not known. So on Windows
// every write over Maskrom is refused: in the page, where the job starts, and
// in the main process, which then prepares no image for it and gives out no
// loader. What does not use Maskrom (SD cards, USB drives, saved image files)
// is not touched. As in Maskrom Studio's src/shared/maskrom-host.ts.

/** For the page (through messages.ts), the main process and the log. */
export const MASKROM_OFF = 'Writing over Maskrom is not supported on Windows for now. Use Linux or macOS.';

/** What a browser tells about the system it runs on. */
export interface BrowserSystem { userAgentData?: { platform?: string }; platform?: string; userAgent?: string }

/** The system under the app: the desktop app's own, or for the web build ("web") "win32" in a browser on Windows. */
export function hostPlatform(platform: string, browser: BrowserSystem | undefined): string {
  if (platform !== 'web' || !browser) return platform;
  const says = [browser.userAgentData?.platform, browser.platform, browser.userAgent].find((x) => !!x) ?? '';
  return /^win|\bwindows\b/i.test(says) ? 'win32' : platform;
}

/** Whether writes over Maskrom are refused on this system. */
export const maskromOff = (platform: string): boolean => platform === 'win32';
