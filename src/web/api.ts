// window.imager for the web build. The browser can reach the catalog (the
// site's CORS-enabled mirror, cross-checked with the GitHub releases API)
// and WebUSB, but not release downloads (no CORS) and not disks: so there
// is no SD/USB writing. Release files come through the download proxy
// (proxy.ts, worker/) when the build has one; otherwise, or when it fails,
// they are downloaded by the user and picked from disk. Either way they
// are checked against the catalog the way edk2-webflash's Roxora panel
// does (src/roxora.js there: the API asset digest and extract_sha256).

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  checkAgainstRelease, parseCatalog, RELEASES_REPO, type CatalogImage, type GithubRelease, type ParsedCatalog,
} from '../shared/catalog';
import type { CatalogResult, ImagerApi, PreparedFile } from '../shared/ipc';
import { downloadVerified, proxyBase, proxyUrl, releaseFile } from './proxy';
import { buildLoader, isPinnedLoader, LOADERS } from '../maskrom/loaders';
import { partitionedSize } from '../maskrom/spi-check';
import { factsFrom, issueUrl } from '../shared/report';
import { hostPlatform, MASKROM_OFF, maskromOff } from '../shared/maskrom-host';

declare const __APP_VERSION__: string;
declare const __BUILD_COMMIT__: string;
declare const __DOWNLOAD_PROXY__: string;

/** The download proxy of this build (ROXORA_DOWNLOAD_PROXY), or null. */
export const DOWNLOAD_PROXY = proxyBase(typeof __DOWNLOAD_PROXY__ === 'string' ? __DOWNLOAD_PROXY__ : '');

export const MIRROR_INDEX = 'https://roxora-os.github.io/catalog/index.json';
const API = `https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=30`;

const writable = new Map<string, CatalogImage>();

async function json(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

interface MirrorIndex { schema: number; releases: { tag: string; catalog: string }[] }

export async function loadWebCatalog(sample: boolean): Promise<CatalogResult> {
  if (sample) {
    const parsed = parseCatalog(await json('resources/sample-catalog.json'), { sample: true });
    return { state: 'ok', images: parsed.images, problems: parsed.problems, sample: true };
  }
  let index: MirrorIndex;
  try {
    index = (await json(MIRROR_INDEX)) as MirrorIndex;
  } catch (e) {
    return { state: 'error', message: `Could not load the list of releases: ${(e as Error).message}`, problems: [], sample: false };
  }
  // The API's asset digests are a second, independent source for the
  // checksums; when GitHub limits requests the mirror alone is used.
  let gh: GithubRelease[] | null = null;
  try { gh = (await json(API)) as GithubRelease[]; } catch { gh = null; }
  const images: CatalogImage[] = [];
  const problems: string[] = gh ? [] : ['GitHub API not reachable: checksums come from the catalog mirror only'];
  for (const r of index.releases ?? []) {
    try {
      let parsed: ParsedCatalog = parseCatalog(await json(r.catalog));
      if (parsed.sample) continue;
      const rel = gh?.find((x) => x.tag_name === r.tag);
      if (gh && !rel) { problems.push(`release ${r.tag}: not listed by GitHub; skipped`); continue; }
      if (rel) parsed = checkAgainstRelease(parsed, rel);
      images.push(...parsed.images);
      problems.push(...parsed.problems.map((p) => `release ${r.tag}: ${p}`));
    } catch (e) {
      problems.push(`release ${r.tag}: ${(e as Error).message}`);
    }
  }
  writable.clear();
  for (const i of images) writable.set(i.id, i);
  if (images.length === 0) return { state: 'none', problems, sample: false };
  return { state: 'ok', images, problems, sample: false };
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

export async function hashFile(file: File, onProgress: (done: number, total: number) => void): Promise<string> {
  const h = sha256.create();
  const reader = file.stream().getReader();
  let done = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    h.update(r.value);
    done += r.value.length;
    onProgress(done, file.size);
  }
  return bytesToHex(h.digest());
}

/**
 * What a picked file must hash to, and what the bytes written will hash to.
 * For the image: the .img.xz (catalog sha256) or the .img extracted from it
 * (extract_sha256); either way the written bytes are the extracted image.
 */
export function expectedHashes(img: CatalogImage, what: 'image' | 'spi'):
  { accept: { sha256: string; size: number; label: string }[]; written: string } {
  if (what === 'spi') {
    const s = img.spi!;
    return { accept: [{ sha256: s.sha256, size: s.size, label: s.file }], written: s.sha256 };
  }
  return {
    accept: [
      { sha256: img.sha256, size: img.size, label: img.file },
      { sha256: img.extractSha256, size: img.extractSize, label: img.file.replace(/\.xz$/, '') },
    ],
    written: img.extractSha256,
  };
}

let tokens = 0;

/**
 * Download a release file through the proxy at `base` and check it. The
 * catalog sha256 checked here is the one already compared with the digest
 * the GitHub API publishes for the asset (checkAgainstRelease); the bytes
 * written are later read back against extract_sha256 (or the SPI sha256).
 * The error is one sentence for the page, which then asks the user to
 * download the file and choose it.
 */
export async function fetchReleaseFile(
  base: string | null, img: CatalogImage | undefined, what: 'image' | 'spi',
  onProgress: (done: number, total: number) => void, fetchFn: typeof fetch = fetch,
): Promise<PreparedFile | { error: string }> {
  if (!base) return { error: 'This page has no download service set up.' };
  if (!img || img.sample) return { error: 'This image is not from a published release and cannot be written.' };
  if (what === 'image' && img.parts.length > 0) {
    return { error: `This image comes in ${img.parts.length} parts, which this page cannot join.` };
  }
  const f = releaseFile(img, what);
  const url = proxyUrl(base, img, what);
  if (!f || !url) return { error: 'This release has no such file for the board.' };
  const host = new URL(base).host;
  try {
    const file = await downloadVerified(url, f, onProgress, fetchFn);
    return { token: `web-${++tokens}`, url: '', file, size: file.size, sha256: expectedHashes(img, what).written, name: file.name };
  } catch (e) {
    return { error: `The download through ${host} did not work: ${(e as Error).message}.` };
  }
}

// The Maskrom loader, built in the page from Rockchip's rkbin files
// (raw.githubusercontent.com sends CORS headers, so no proxy is needed) and
// kept in the browser's Cache Storage so it is downloaded once.
const loaderUrls = new Map<string, string>();
async function webLoader(name: string): Promise<{ url: string } | { error: string }> {
  // No Maskrom write can start without the loader (shared/maskrom-host.ts).
  if (maskromOff(hostPlatform('web', navigator))) return { error: MASKROM_OFF };
  const pin = LOADERS[name];
  if (!pin) return { error: `No loader is known by the name ${name}.` };
  const known = loaderUrls.get(name);
  if (known) return { url: known };
  const key = new URL(`loader-cache/${pin.sha256}/${name}`, location.href).href;
  let data: Uint8Array | null = null;
  let cache: Cache | null = null;
  try {
    cache = await caches.open('roxora-loaders');
    const hit = await cache.match(key);
    if (hit) {
      const d = new Uint8Array(await hit.arrayBuffer());
      if (isPinnedLoader(pin, d)) data = d;
    }
  } catch { /* no Cache Storage: build it every time */ }
  if (!data) {
    try {
      data = await buildLoader(pin);
    } catch (e) {
      return { error: (e as Error).message };
    }
    try { await cache?.put(key, new Response(data as BlobPart)); } catch { /* quota: fine */ }
  }
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/octet-stream' }));
  loaderUrls.set(name, url);
  return { url };
}

export const webApi: ImagerApi = {
  platform: 'web',
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
  devSample: typeof location !== 'undefined' && new URLSearchParams(location.search).has('sample'),
  loadCatalog: (opts) => loadWebCatalog(opts.sample),
  listDrives: async () => ({ targets: [], hidden: [] }),
  writeSd: async () => ({ ok: false, reason: 'A browser cannot write SD cards or USB drives.' }),
  cancel: async () => {},
  onProgress: () => () => {},
  prepareMaskrom: async () => ({ error: 'Choose the downloaded file first.' }),
  async pickReleaseFile(imageId, what, onProgress) {
    const img = writable.get(imageId);
    if (!img || img.sample) return { error: 'This image is not from a published release and cannot be written.' };
    if (what === 'spi' && !img.spi) return { error: 'This release has no SPI bootloader for the board.' };
    const exp = expectedHashes(img, what);
    const file = await pickFile(what === 'spi' ? '.img' : '.xz,.img');
    if (!file) return null;
    const bySize = exp.accept.filter((a) => a.size === file.size);
    if (bySize.length === 0) {
      return { error: `${file.name} is not ${exp.accept.map((a) => a.label).join(' or ')} (the size differs).` };
    }
    const got = await hashFile(file, onProgress);
    if (!bySize.some((a) => a.sha256 === got)) {
      return { error: `${file.name} does not match the release checksum. Download it again.` };
    }
    const p: PreparedFile = { token: `web-${++tokens}`, url: '', file, size: file.size, sha256: exp.written, name: file.name };
    return p;
  },
  async pickMaskromFile() {
    const file = await pickFile('.img,.bin,.xz');
    if (!file) return null;
    // For the SPI NOR check (maskrom/spi-check.ts). A compressed file's
    // start cannot be read here without decompressing it: then only its
    // name and compressed size are checked before the write.
    const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    const compressed = (head[0] === 0xfd && head[1] === 0x37) || (head[0] === 0x1f && head[1] === 0x8b)
      || (head[0] === 0x42 && head[1] === 0x5a && head[2] === 0x68);
    return { token: `web-${++tokens}`, url: '', file, size: file.size, sha256: null, name: file.name,
      ...(compressed ? {} : { diskSize: partitionedSize(head) }) };
  },
  downloadProxy: DOWNLOAD_PROXY ? new URL(DOWNLOAD_PROXY).host : null,
  downloadReleaseFile: (imageId, what, onProgress) => fetchReleaseFile(DOWNLOAD_PROXY, writable.get(imageId), what, onProgress),
  getLoader: webLoader,
  releaseMaskrom: async () => {},
  onUsbChoice: () => () => {},
  answerUsbChoice: () => {},
  getSettings: async () => {
    let reset = true;
    try { reset = localStorage.getItem('resetAfterMaskrom') !== '0'; } catch { /* no storage */ }
    return { updateCheck: false, resetAfterMaskrom: reset };
  },
  setSettings: async (s) => {
    try { if (typeof s.resetAfterMaskrom === 'boolean') localStorage.setItem('resetAfterMaskrom', s.resetAfterMaskrom ? '1' : '0'); } catch { /* no storage */ }
  },
  checkUpdate: async () => null,
  openExternal: async (url) => { window.open(url, '_blank', 'noopener'); },
  // The page knows no home folder or user name; e-mail and IP addresses are still removed.
  reportProblem: async (f) => {
    const facts = factsFrom(f, {
      version: `${typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev'} (web)`,
      commit: typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : 'unknown',
      os: `a browser on ${navigator.platform || 'an unknown system'}`, arch: '',
    });
    window.open(issueUrl(facts, { home: '', user: '' }), '_blank', 'noopener');
  },
  setTheme: () => {},
};
