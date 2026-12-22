// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/rockusb/protocol.ts; compared by scripts/check-shared.mjs.
// Rockchip's Rockusb protocol: the loader download in MaskROM mode and the
// few bulk commands the app uses.
//
// Follows rkdeveloptool as changed for Rockchip's Windows driver in rkflash,
// https://github.com/BuildSoftwareBetter/rkflash at commit
// eabd01370bf4c93f34d4510d0bedf115a9b7cbcf (rkdeveloptool/RKComm.cpp,
// RKDevice.cpp, RKBoot.cpp, crc.cpp):
//   (C) Copyright 2017 Fuzhou Rockchip Electronics Co., Ltd
//   Seth Liu 2017.03.01
//   SPDX-License-Identifier: GPL-2.0+
// Ported to TypeScript for Maskrom Studio, 2026.

import { rkcrc32 } from '../maskrom/loader-merge';
import type { Transport } from './transport';

export const SECTOR = 512;
export const VENDOR_CHUNK = 4096;
const LOADER_TIMEOUT = 15000;
const COMMAND_TIMEOUT = 10000;
/** Asked again and again until the loader answers. */
const INFO_TIMEOUT = 5000;
/** A block of data and its status: an eMMC may stop for seconds to clean up. */
export const DATA_TIMEOUT = 30000;

/** CRC-CCITT as rkdeveloptool's CRC_CCITT: start 0xffff, the bits shifted in from the right. */
export function crcCcitt(data: Uint8Array): number {
  let crc = 0xffff;
  for (const b of data) {
    for (let i = 0x80; i !== 0; i >>= 1) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
      if ((b & i) !== 0) crc ^= 0x1021;
    }
  }
  return crc;
}

/**
 * What goes over the wire for one loader entry: the data, its CRC (high byte first), in pieces of 4096
 * bytes. The MaskROM needs a short piece at the end: data that would leave one byte of the CRC alone
 * (4095) gets a zero before the CRC, and data that fills the last piece exactly (4094) a zero after it.
 */
export function vendorPieces(data: Uint8Array): Uint8Array[] {
  const rest = data.length % VENDOR_CHUNK;
  const size = data.length + (rest === VENDOR_CHUNK - 1 ? 1 : 0);
  const all = new Uint8Array(size + 2);
  all.set(data);
  const crc = crcCcitt(all.subarray(0, size));
  all[size] = crc >> 8;
  all[size + 1] = crc & 0xff;
  const out: Uint8Array[] = [];
  for (let at = 0; at < all.length; at += VENDOR_CHUNK) out.push(all.subarray(at, Math.min(at + VENDOR_CHUNK, all.length)));
  if (rest === VENDOR_CHUNK - 2) out.push(new Uint8Array(1));
  return out;
}

export interface LoaderEntry { request: 0x471 | 0x472; data: Uint8Array; delayMs: number }

/** The entries `db` sends, from a loader file ("LDR " with the rc4 byte, or the older "BOOT"). */
export function loaderEntries(file: Uint8Array): LoaderEntry[] {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const bad = (why: string) => new Error(`The loader file cannot be used: ${why}.`);
  if (file.length < 102 + 4) throw bad('it is too short');
  const tag = v.getUint32(0, true);
  if (tag !== 0x2052444c && tag !== 0x544f4f42) throw bad('it is not a Rockchip loader');
  if (rkcrc32(file.subarray(0, file.length - 4)) !== v.getUint32(file.length - 4, true)) throw bad('its checksum is wrong');
  const table = (at: number): Array<{ offset: number; size: number; delay: number }> | null => {
    const count = file[at];
    const offset = v.getUint32(at + 1, true);
    const each = file[at + 5];
    if (each < 57 || (count > 0 && (offset < 0x40 || offset + count * each > file.length))) return null;
    const list = [];
    for (let i = 0; i < count; i++) {
      const e = offset + i * each;
      const d = { offset: v.getUint32(e + 45, true), size: v.getUint32(e + 49, true), delay: v.getUint32(e + 53, true) };
      if (d.offset < offset || d.offset + d.size > file.length) return null;
      list.push(d);
    }
    return list;
  };
  // The newer header has one byte more before the tables.
  for (const start of [25, 24]) {
    const first = table(start);
    const second = table(start + 6);
    if (!first || !second || !table(start + 12)) continue;
    const entry = (request: 0x471 | 0x472) => (d: { offset: number; size: number; delay: number }) =>
      ({ request, data: file.subarray(d.offset, d.offset + d.size), delayMs: d.delay });
    const all = [...first.map(entry(0x471)), ...second.map(entry(0x472))].filter((e) => e.data.length > 0);
    if (all.length === 0) throw bad('it has no entries for MaskROM mode');
    return all;
  }
  throw bad('its tables cannot be read');
}

export async function sendLoader(t: Transport, file: Uint8Array, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (const e of loaderEntries(file)) {
    let sent = 0;
    for (const p of vendorPieces(e.data)) {
      const n = await t.vendor(e.request, p, LOADER_TIMEOUT);
      if (n !== p.length) throw new Error(`loader request 0x${e.request.toString(16)}: only ${n} of ${p.length} bytes were sent, after ${sent}`);
      sent += n;
    }
    if (e.delayMs > 0) await sleep(e.delayMs);
  }
}

const CBW_SIGN = 0x43425355;
const CSW_SIGN = 0x53425355;
export const CODE = { readLba: 0x14, writeLba: 0x15, flashInfo: 0x1a, changeStorage: 0x2a, readStorage: 0x2b, capability: 0xaa, reset: 0xff } as const;
const NAME: Record<number, string> = { 0x14: 'read', 0x15: 'write', 0x1a: 'flash info', 0x2a: 'select storage', 0x2b: 'read storage', 0xaa: 'capability', 0xff: 'reset' };

export interface Command { code: number; sub?: number; lba?: number; sectors?: number; length?: number }

export function commandBlock(c: Command, tag: number): Uint8Array {
  for (const [n, max] of [[c.lba ?? 0, 0xffffffff], [c.sectors ?? 0, 0xffff], [c.length ?? 0, 0xffffffff]]) {
    if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${NAME[c.code]}: ${n} does not fit the command`);
  }
  const b = new Uint8Array(31);
  const v = new DataView(b.buffer);
  const tenBytes = c.code === CODE.readLba || c.code === CODE.writeLba;
  const reads = c.code === CODE.readLba || c.code === CODE.flashInfo || c.code === CODE.readStorage || c.code === CODE.capability;
  v.setUint32(0, CBW_SIGN, true);
  v.setUint32(4, tag, true);
  v.setUint32(8, c.length ?? 0, true);
  b[12] = reads ? 0x80 : 0;
  b[14] = tenBytes ? 0x0a : 0x06;
  b[15] = c.code;
  b[16] = c.sub ?? 0;
  v.setUint32(17, c.lba ?? 0, false);
  v.setUint16(22, c.sectors ?? 0, false);
  return b;
}

let lastTag = Math.floor(Math.random() * 0xffffffff);

async function command(t: Transport, c: Command, out: Uint8Array | null, inLength: number, timeoutMs: number): Promise<Uint8Array> {
  const tag = (lastTag = (lastTag + 1) >>> 0);
  const { status, data } = await t.bulk(commandBlock(c, tag), out, inLength, timeoutMs);
  const v = new DataView(status.buffer, status.byteOffset, status.byteLength);
  if (v.getUint32(0, true) !== CSW_SIGN || v.getUint32(4, true) !== tag) throw new Error(`${NAME[c.code]}: the board's status does not belong to this command`);
  // 0 is success; 1 is a failed command, 2 a phase error. Nothing else is taken for success either.
  const residue = v.getUint32(8, true);
  if (status[12] !== 0) throw new Error(`${NAME[c.code]}: the board reported ${status[12] === 1 ? 'a failure' : status[12] === 2 ? 'a phase error' : `status ${status[12]}`} (residue ${residue})`);
  if (residue !== 0) t.note?.(`${NAME[c.code]}: the board's status has a residue of ${residue} bytes`);
  return data;
}

export const writeLba = async (t: Transport, lba: number, data: Uint8Array): Promise<void> => {
  await command(t, { code: CODE.writeLba, lba, sectors: data.length / SECTOR, length: data.length }, data, 0, DATA_TIMEOUT);
};

export async function readLba(t: Transport, lba: number, sectors: number): Promise<Uint8Array> {
  const want = sectors * SECTOR;
  const d = await command(t, { code: CODE.readLba, lba, sectors, length: want }, null, want, DATA_TIMEOUT);
  if (d.length !== want) throw new Error(`read: only ${d.length} of ${want} bytes came back`);
  return d;
}

export interface FlashInfo { sectors: number; blockSectors: number; pageSectors: number; ecc: number; access: number; maker: number; cs: number }
const MAKERS = ['SAMSUNG', 'TOSHIBA', 'HYNIX', 'INFINEON', 'MICRON', 'RENESAS', 'ST', 'INTEL'];
export const makerName = (n: number) => MAKERS[n] ?? 'Unknown';

export async function flashInfo(t: Transport): Promise<FlashInfo> {
  const d = await command(t, { code: CODE.flashInfo, length: 11 }, null, 512, INFO_TIMEOUT);
  if (d.length < 11) throw new Error(`flash info: only ${d.length} of 11 bytes came back`);
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  return { sectors: v.getUint32(0, true), blockSectors: v.getUint16(4, true), pageSectors: d[6], ecc: d[7], access: d[8], maker: d[9], cs: d[10] };
}

/** Selects a storage and reads back which one is in use: a missing one gives no error by itself. */
export async function changeStorage(t: Transport, code: number): Promise<boolean> {
  await command(t, { code: CODE.changeStorage, sub: code }, null, 0, COMMAND_TIMEOUT);
  const d = await command(t, { code: CODE.readStorage, length: 4 }, null, 4, COMMAND_TIMEOUT);
  if (d.length !== 4) throw new Error(`read storage: only ${d.length} of 4 bytes came back`);
  const bits = new DataView(d.buffer, d.byteOffset, 4).getUint32(0, true);
  let now = 255;
  for (let i = 0; i < 32; i++) if ((bits >>> i) & 1) { now = i; break; }
  return now === code;
}

/** Whether the loader on the board takes the newer boot loader block ("ul" asks the same). */
export async function takesNewLoader(t: Transport): Promise<boolean> {
  const d = await command(t, { code: CODE.capability, length: 8 }, null, 8, COMMAND_TIMEOUT);
  if (d.length !== 8) throw new Error(`capability: only ${d.length} of 8 bytes came back`);
  return (d[1] & 1) !== 0;
}

export const resetDevice = async (t: Transport): Promise<void> => { await command(t, { code: CODE.reset }, null, 0, COMMAND_TIMEOUT); };
