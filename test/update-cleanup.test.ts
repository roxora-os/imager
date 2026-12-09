// What an in-app update leaves in the temp folder is removed at the next
// start (main/updater.ts afterUpdateCleanup), from Maskrom Studio.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanUpdateTemps, UPDATE_TMP_PREFIX } from '../src/main/update-install';
import { DMG_MOUNT_PREFIX } from '../src/main/update-mac';

let root = '';
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

describe('cleanUpdateTemps', () => {
  it('uses the folder names the updater makes', () => {
    expect(UPDATE_TMP_PREFIX).toBe('roxora-imager-update-');
    expect(DMG_MOUNT_PREFIX).toBe('roxora-imager-dmg-');
  });

  it('removes update downloads and empty DMG mount points, nothing else', () => {
    root = mkdtempSync(join(tmpdir(), 'cleanup-test-'));
    const dl = join(root, `${UPDATE_TMP_PREFIX}abc`);
    mkdirSync(dl); writeFileSync(join(dl, 'roxora-imager-0.2.1-windows-x64-setup.exe'), 'x');
    const emptyMnt = join(root, `${DMG_MOUNT_PREFIX}e`); mkdirSync(emptyMnt);
    const busyMnt = join(root, `${DMG_MOUNT_PREFIX}b`); mkdirSync(busyMnt); writeFileSync(join(busyMnt, 'Roxora Imager.app'), 'x');
    const other = join(root, 'something-else'); mkdirSync(other);

    const removed = cleanUpdateTemps(root);
    expect(removed.sort()).toEqual([dl, emptyMnt].sort());
    expect(existsSync(busyMnt)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });

  it('returns nothing for a missing folder', () => {
    expect(cleanUpdateTemps(join(tmpdir(), 'does-not-exist-roxora-imager'))).toEqual([]);
  });
});
