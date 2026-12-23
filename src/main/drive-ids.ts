// Reads what tells one drive from another (shared/drive-id.ts), for the
// drive list and again just before a write. No Electron here: the elevated
// writer (helper/) uses it too. From Maskrom Studio, src/main/drive-ids.ts.

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { driveDifference, isDriveId, parseIoMedia, parseWindowsDrives, plainFact, WINDOWS_DRIVES, type DriveId } from '../shared/drive-id';

const run = async (cmd: string, args: string[]): Promise<string> => {
  try { return (await promisify(execFile)(cmd, args, { timeout: 30000, windowsHide: true, maxBuffer: 32 << 20 })).stdout; } catch { return ''; }
};

type Facts = Omit<DriveId, 'size'>;
const NONE: Facts = { model: null, serial: null, instance: null, table: null };

async function linux(device: string): Promise<Facts> {
  let d: { model?: unknown; serial?: unknown } | undefined;
  try { d = (JSON.parse(await run('lsblk', ['--json', '--nodeps', '--output', 'MODEL,SERIAL', device])) as { blockdevices?: Array<typeof d> }).blockdevices?.[0]; } catch { /* not known */ }
  const seq = await readFile(`/sys/block/${device.replace('/dev/', '')}/diskseq`, 'utf8').catch(() => null);
  return { ...NONE, model: plainFact(d?.model), serial: plainFact(d?.serial), instance: plainFact(seq) };
}

/** The ids of these drives, by device path; those without a size are left out. */
export async function readDriveIds(drives: Array<{ device: string; size: number | null }>): Promise<Record<string, DriveId>> {
  const out: Record<string, DriveId> = {};
  const windows = process.platform === 'win32' ? parseWindowsDrives(await run(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${WINDOWS_DRIVES}\r\nConvertTo-Json -Compress -InputObject $drives`])) : {};
  const media = process.platform === 'darwin' ? parseIoMedia(await run('/usr/sbin/ioreg', ['-r', '-c', 'IOMedia', '-d', '1', '-l', '-w', '0'])) : {};
  for (const { device, size } of drives) {
    if (!size) continue;
    const facts = process.platform === 'linux' ? await linux(device)
      : process.platform === 'win32' ? windows[device.toLowerCase()] ?? NONE : { ...NONE, instance: media[device] ?? null };
    out[device] = { size, ...facts };
  }
  return out;
}

export type ReadIds = typeof readDriveIds;

/** Why `device` is not the drive that was confirmed, as a sentence; null when it is. `size` is what it has now. */
export async function otherDrive(device: string, size: number | null, confirmed: unknown, read: ReadIds = readDriveIds): Promise<string | null> {
  if (!isDriveId(confirmed)) return `It is not known which drive was confirmed as ${device}. Choose it again. Nothing was written.`;
  const now = (await read([{ device, size }]))[device];
  if (!now) return `${device} is no longer connected. Nothing was written.`;
  const what = driveDifference(confirmed, now);
  return what ? `${device} is not the drive you confirmed any more (another ${what === 'instance' ? 'one was connected, or it was taken out and put back' : what}). Refresh the list and choose it again. Nothing was written.` : null;
}
