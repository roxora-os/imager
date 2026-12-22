// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/main/pnp-rockchip.ts; compared by scripts/check-shared.mjs.
// Windows: the Rockchip USB devices (vendor 0x2207) Plug and Play has right now,
// with the driver each is bound to. WebUSB only sees devices on WinUSB, so a board
// in MaskROM mode bound to Rockchip's Rockusb driver (installed by RKDevTool and
// the Rockchip driver assistant) looks to the app as if no board were connected.
// This lets the "Get ready" page say what is really wrong.

import { execFile } from 'node:child_process';
import type { PnpDevice } from '../shared/maskrom-detect';

const SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "@(Get-CimInstance Win32_PnPEntity -Filter \"PNPDeviceID LIKE 'USB\\\\VID_2207%'\" |",
  " ForEach-Object { [pscustomobject]@{ id = $_.PNPDeviceID; service = [string]$_.Service } }) | ConvertTo-Json -Compress",
].join('\n');

/** Parses the script's JSON (an object, an array or nothing) into devices. */
export function parsePnp(stdout: string): PnpDevice[] {
  const text = stdout.trim();
  if (!text) return [];
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return []; }
  const list = Array.isArray(raw) ? raw : [raw];
  const out: PnpDevice[] = [];
  for (const r of list) {
    const id = typeof (r as { id?: unknown })?.id === 'string' ? (r as { id: string }).id : '';
    const m = /^USB\\VID_2207&PID_([0-9A-F]{4})(?:\\|$)/i.exec(id);
    if (!m) continue; // interfaces of composite devices (&MI_xx) and other buses
    const service = typeof (r as { service?: unknown }).service === 'string' ? (r as { service: string }).service : '';
    out.push({ productId: parseInt(m[1], 16), service });
  }
  return out;
}

let last: { at: number; devices: PnpDevice[] } | null = null;
let running: Promise<PnpDevice[]> | null = null;

/** The devices, at most one PowerShell run every 3 s; [] off Windows or on any error. */
export function rockchipPnp(): Promise<PnpDevice[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  if (last && Date.now() - last.at < 3000) return Promise.resolve(last.devices);
  if (running) return running;
  running = new Promise<PnpDevice[]>((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT],
      { timeout: 8000, windowsHide: true }, (err, stdout) => {
        const devices = err ? [] : parsePnp(String(stdout));
        last = { at: Date.now(), devices };
        running = null;
        resolve(devices);
      });
  });
  return running;
}
