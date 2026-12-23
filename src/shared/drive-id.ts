// Which drive the user confirmed, beyond its path. /dev/sdb, \\.\PhysicalDrive2
// and /dev/disk4 are given to whatever is plugged in next, so the path alone
// does not say that the drive written to is the one on the confirm page. The
// drive list carries a DriveId for every drive; whoever opens the drive
// reads it again and compares just before writing. No I/O here
// (main/drive-ids.ts reads them). From Maskrom Studio, src/shared/drive-id.ts.

export interface DriveId {
  /** Bytes. */
  size: number;
  model: string | null;
  serial: string | null;
  /**
   * This one plugging-in of it: Linux counts them (diskseq, also for a card
   * changed in its reader), macOS numbers them (the media's registry entry),
   * Windows has the device's instance path, which stays when a card changes.
   */
  instance: string | null;
  /** Windows only, for that: the partition table's id, "GPT:{...}", "MBR:1234" or "RAW:". */
  table: string | null;
}

const FACTS = ['model', 'serial', 'instance', 'table'] as const;

/** Printable ASCII only: what a drive says of itself comes back in other code pages. Null for nothing. */
export const plainFact = (x: unknown): string | null => (typeof x === 'string' || typeof x === 'number' ? String(x).replace(/[^\x20-\x7e]/g, '').trim() || null : null);

export function isDriveId(x: unknown): x is DriveId {
  const d = x as DriveId | null;
  return !!d && typeof d === 'object' && Number.isSafeInteger(d.size) && d.size > 0
    && FACTS.every((k) => d[k] === null || (typeof d[k] === 'string' && d[k]!.length <= 1000));
}

/** What tells `now` from the drive confirmed; null when nothing does. A fact not known then is not compared; one known then must be there now. */
export function driveDifference(confirmed: DriveId, now: DriveId): string | null {
  if (confirmed.size !== now.size) return 'size';
  return FACTS.find((k) => confirmed[k] !== null && confirmed[k] !== now[k]) ?? null;
}

/** For the helper's command line: no quote or percent sign in it. */
export const packDriveId = (d: DriveId): string => btoa(JSON.stringify({ size: d.size, model: d.model, serial: d.serial, instance: d.instance, table: d.table }));
export function unpackDriveId(text: string): DriveId {
  let d: unknown;
  try { d = JSON.parse(atob(text)); } catch { /* below */ }
  if (!isDriveId(d)) throw new Error('bad --expect');
  return d;
}

/** Every disk of a Windows PC as objects: n, model, serial, instance, table. Needs no administrator rights. */
export const WINDOWS_DRIVES = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "function Plain($x) { ([string]$x -replace '[^\\x20-\\x7e]', '').Trim() }",
  '$tables = @{}',
  "Get-Disk | ForEach-Object { $id = if ($_.Guid) { $_.Guid } else { $_.Signature }; $tables[[string]$_.Number] = \"$($_.PartitionStyle):$id\" }",
  '$drives = @(Get-CimInstance Win32_DiskDrive | ForEach-Object { [pscustomobject]@{ n = [int]$_.Index; model = (Plain $_.Model); serial = (Plain $_.SerialNumber); instance = (Plain $_.PNPDeviceID); table = (Plain $tables[[string]$_.Index]) } })',
].join('\r\n');

/** WINDOWS_DRIVES as JSON, by device path. */
export function parseWindowsDrives(json: string): Record<string, Omit<DriveId, 'size'>> {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return {}; }
  const out: Record<string, Omit<DriveId, 'size'>> = {};
  for (const r of (Array.isArray(raw) ? raw : [raw]) as Array<Record<string, unknown> | null>) {
    if (r && Number.isInteger(r.n)) out[`\\\\.\\physicaldrive${String(r.n)}`] = { model: plainFact(r.model), serial: plainFact(r.serial), instance: plainFact(r.instance), table: plainFact(r.table) };
  }
  return out;
}

/** `ioreg -r -c IOMedia -d 1 -l -w 0`: the registry entry of every whole disk, by device path. */
export function parseIoMedia(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let id: string | null = null;
  for (const line of text.split('\n')) {
    const at = /\+-o .*<class IOMedia, id (0x[0-9a-f]+)/.exec(line);
    if (at) id = at[1];
    const bsd = /"BSD Name" = "(disk\d+)"/.exec(line);
    if (bsd && id) out[`/dev/${bsd[1]}`] = id;
  }
  return out;
}
