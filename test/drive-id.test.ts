// The drive that was confirmed and the drive that is opened are the same one
// (shared/drive-id.ts, main/drive-ids.ts), not only the same path. Up to 0.2.3
// only the path was compared: a card taken out during a long download, another
// drive put in, and that one was erased.
//   npx vitest run test/drive-id.test.ts
import * as drivelist from 'drivelist';
import { describe, expect, it } from 'vitest';
import { parseArgs } from '../src/helper/write-helper';
import { stillChosen, type Target } from '../src/shared/targets';
import { MESSAGE_PATTERNS } from '../src/renderer/messages';
import { translateMessage } from '../src/shared/i18n';
import { otherDrive, readDriveIds } from '../src/main/drive-ids';
import { driveDifference, isDriveId, packDriveId, parseIoMedia, parseWindowsDrives, plainFact, unpackDriveId, type DriveId } from '../src/shared/drive-id';

const card: DriveId = { size: 32e9, model: 'Storage Device', serial: '000000001206', instance: '12', table: null };

describe('a drive\'s id', () => {
  it('tells drives apart by anything known when it was confirmed', () => {
    expect(driveDifference(card, { ...card })).toBeNull();
    for (const k of ['size', 'model', 'serial', 'instance'] as const) {
      expect(driveDifference(card, { ...card, [k]: k === 'size' ? 64e9 : 'x' })).toBe(k);
      if (k !== 'size') expect(driveDifference(card, { ...card, [k]: null })).toBe(k);
    }
    expect(driveDifference(card, { ...card, table: 'GPT:{1}' })).toBeNull();
  });
  it('goes to the writer without a character the command line cannot carry', () => {
    const odd = { ...card, model: 'A "B" 100% \'C\'' };
    expect(packDriveId(odd)).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(unpackDriveId(packDriveId(odd))).toEqual(odd);
    for (const bad of ['', 'x', btoa('{}'), btoa(JSON.stringify({ ...card, size: 0 })), btoa(JSON.stringify({ ...card, serial: 5 }))]) expect(() => unpackDriveId(bad)).toThrow(/bad --expect/);
    expect(isDriveId(null)).toBe(false);
  });
  it('is asked for by the writer', () => {
    const args = ['--socket', 's', '--token', 't', '--image', 'i', '--device', '/dev/sdb', '--extract-size', '5', '--extract-sha256', '0'.repeat(64)];
    expect(() => parseArgs(args)).toThrow(/missing --expect/);
    expect(() => parseArgs([...args, '--allow-loop'])).toThrow(/missing --expect/);
    expect(parseArgs([...args, '--expect', packDriveId(card)]).expect).toEqual(card);
  });
  it('another drive under the path is refused, with a reason', async () => {
    const now = (d: Partial<DriveId>) => async () => ({ '/dev/sdb': { ...card, ...d } });
    expect(await otherDrive('/dev/sdb', 32e9, card, now({}))).toBeNull();
    expect(await otherDrive('/dev/sdb', 32e9, card, now({ instance: '13' }))).toMatch(/not the drive you confirmed any more .*taken out and put back.*Nothing was written/);
    expect(await otherDrive('/dev/sdb', 32e9, card, now({ serial: '9' }))).toMatch(/another serial/);
    expect(await otherDrive('/dev/sdb', 32e9, card, async () => ({}))).toMatch(/no longer connected/);
    for (const none of [null, undefined, {}, '/dev/sdb']) expect(await otherDrive('/dev/sdb', 32e9, none, now({}))).toMatch(/not known which drive/);
  });
});

describe('the drive list, read again', () => {
  const listed = (d: Partial<Target> = {}): Target => ({ device: '/dev/sdb', id: card, description: 'Card', size: 32e9, mountpoints: [], kind: 'sd', internal: null, warning: null, disabled: null, ...d });
  it('keeps the choice only for the same drive', () => {
    expect(stillChosen('/dev/sdb', [listed()], [listed()])).toBe('/dev/sdb');
    expect(stillChosen('/dev/sdb', [listed()], [listed({ id: { ...card, instance: '13' } })])).toBeNull();
    expect(stillChosen('/dev/sdb', [listed()], [listed({ disabled: 'too small' })])).toBeNull();
    expect(stillChosen('/dev/sdb', [listed()], [listed({ device: '/dev/sdc' })])).toBeNull();
    expect(stillChosen(null, [listed()], [listed()])).toBeNull();
  });
  it('drops the choice when it is not known which drive it was', () => {
    expect(stillChosen('/dev/sdb', [], [listed()])).toBeNull();
    // Made-up lists for tests and screenshots have no ids; they are not written.
    expect(stillChosen('/dev/sdb', [listed({ id: undefined })], [listed({ id: undefined })])).toBe('/dev/sdb');
  });
});

describe('what the page says', () => {
  it('in Chinese, that nothing was written, whatever the reason', async () => {
    const read = (d: Record<string, DriveId>) => async () => d;
    for (const [confirmed, now] of [[null, {}], [card, {}], [card, { '/dev/sdb': { ...card, serial: '9' } }], [card, { '/dev/sdb': { ...card, instance: '13' } }]] as Array<[DriveId | null, Record<string, DriveId>]>) {
      const said = (await otherDrive('/dev/sdb', 32e9, confirmed, read(now)))!;
      expect(translateMessage(said, MESSAGE_PATTERNS, 'zh-CN'), said).toMatch(/\/dev\/sdb.*没有写入任何内容。$/);
    }
  });
});

describe('reading it', () => {
  it('from Windows', () => {
    const one = { n: 1, model: 'Generic STORAGE DEVICE USB Device', serial: '000000001206', instance: 'USBSTOR\\DISK&VEN_GENERIC\\000000001206&0', table: 'MBR:1234' };
    expect(parseWindowsDrives(JSON.stringify([one, { ...one, n: 2, serial: '' }]))).toEqual({
      '\\\\.\\physicaldrive1': { model: one.model, serial: one.serial, instance: one.instance, table: one.table },
      '\\\\.\\physicaldrive2': { model: one.model, serial: null, instance: one.instance, table: one.table } });
    expect(Object.keys(parseWindowsDrives(JSON.stringify(one)))).toHaveLength(1);
    for (const bad of ['', 'null', '[null]', 'x']) expect(parseWindowsDrives(bad)).toEqual({});
    expect(plainFact(' \u0000A\u00e9B ')).toBe('AB');
  });
  it('from macOS, whole disks only', () => {
    expect(parseIoMedia(`+-o Generic Media  <class IOMedia, id 0x100000d5e, registered, matched, active>
  {
    "BSD Name" = "disk4"
  }

+-o Untitled 1  <class IOMedia, id 0x100000d60, registered>
  {
    "BSD Name" = "disk4s1"
  }
`)).toEqual({ '/dev/disk4': '0x100000d5e' });
  });
  it('of this computer: every disk has one, the same each time', async () => {
    const drives = (await drivelist.list() as Array<{ device: string; size: number | null }>).filter((d) => d.size && !/loop|zram|ram|sr\d/.test(d.device));
    const a = await readDriveIds(drives);
    console.log(JSON.stringify(Object.values(a).map((x) => ({ ...x, serial: x.serial && '(there)', instance: x.instance && '(there)' }))));
    expect(await readDriveIds(drives)).toEqual(a);
    for (const d of drives) {
      expect(a[d.device].instance, d.device).toBeTruthy();
      expect(await otherDrive(d.device, d.size, a[d.device])).toBeNull();
    }
    if (process.platform === 'win32') for (const x of Object.values(a)) expect(x.table).toMatch(/^(GPT|MBR|RAW):/);
  }, 120000);
});
