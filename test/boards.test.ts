// The boards Maskrom can write: each has a loader the app can build, the
// steps into Maskrom mode with its own port and cable, and the picture of
// its pads where it has pads instead of a button.
import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MASKROM_BOARDS, maskromBoard } from '../src/maskrom/boards';
import { LOADERS } from '../src/maskrom/loaders';

describe('Maskrom boards', () => {
  it('each has a pinned loader, steps, a port and a cable', () => {
    for (const b of MASKROM_BOARDS) {
      expect(LOADERS[b.loader], b.board).toBeDefined();
      expect(b.maskromSteps.length, b.board).toBeGreaterThan(1);
      expect(b.port, b.board).toContain('{storages}');
      expect(b.cable, b.board).not.toBe('');
      if (b.imageStorage) expect(b.wholeImage, b.board).toContain(b.imageStorage);
      for (const s of b.wholeImage) expect(b.storages, b.board).toContain(s);
    }
  });

  it('shows the pads of a board without a button, and the picture is there', () => {
    for (const b of MASKROM_BOARDS) {
      if (b.maskromEntry === 'pads') {
        expect(b.maskromPhoto, b.board).toBeTruthy();
        expect(existsSync(join(__dirname, '..', 'resources', 'boards', b.maskromPhoto!)), b.maskromPhoto).toBe(true);
      } else {
        expect(b.maskromSteps.join(' '), b.board).toMatch(/Maskrom button/);
      }
    }
  });

  it('the ROCK 4D through its USB-A port, the TaishanPi 3M through its pads, to its eMMC', () => {
    const rock = maskromBoard('radxa-rock-4d')!;
    expect(rock.cable).toMatch(/USB-A to USB-A/);
    expect(rock.port).toMatch(/upper USB 3\.0 port/);
    const tspi = maskromBoard('lckfb-taishanpi-3m')!;
    expect(tspi).toMatchObject({ boardName: 'JLCLab TaishanPi 3M', soc: 'rk3576', maskromEntry: 'pads', imageStorage: 'emmc', storages: ['emmc'] });
    expect(tspi.loader).toBe(maskromBoard('armsom-cm5-io')!.loader);
  });
});
