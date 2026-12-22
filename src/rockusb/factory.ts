// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/rockusb/factory.ts; compared by scripts/check-shared.mjs.
// What a factory update.img needs besides partition images: the partition
// table from its parameter.txt (rkdeveloptool "gpt"), its boot loader as the
// block at sector 64 ("ul"), and Android sparse images unpacked ("wl").
//
// Follows rkdeveloptool as in rkflash,
// https://github.com/BuildSoftwareBetter/rkflash at commit
// eabd01370bf4c93f34d4510d0bedf115a9b7cbcf (rkdeveloptool/main.cpp):
//   (C) Copyright 2017 Fuzhou Rockchip Electronics Co., Ltd
//   Seth Liu 2017.03.01
//   SPDX-License-Identifier: GPL-2.0+
// Ported to TypeScript for Maskrom Studio, 2026.

import type { ByteSource } from '../maskrom/rkcore';
import { rc4Sectors, rkcrc32 } from '../maskrom/loader-merge';
import { crc32 } from './crc32';

const SECTOR = 512;
const ENTRIES = 128;
const ENTRY = 128;

export interface ParameterPart { name: string; lba: number; sectors: number | null; bootable: boolean; grow: boolean; uuid: string | null }

/** The partitions of parameter.txt: the mtdparts line, and "uuid:name=..." lines for fixed partition GUIDs. */
export function parameterParts(text: string): ParameterPart[] {
  const uuids = new Map<string, string>();
  let parts: string[] | null = null;
  for (const raw of text.replace(/\0+$/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const u = /uuid:([^=]+)=(.*)$/.exec(line);
    if (u) {
      const id = u[2].trim().replace(/-/g, '').toLowerCase();
      if (/^[0-9a-f]{32}$/.test(id)) uuids.set(u[1].trim().toLowerCase(), id);
      continue;
    }
    const m = /mtdparts[^:]*:(.*)$/.exec(line);
    if (m) parts = m[1].split(/\s/)[0].split(',').map((p) => p.trim()).filter(Boolean);
  }
  if (!parts?.length) throw new Error('parameter.txt has no mtdparts');
  return parts.map((p) => {
    const m = /^(-|0x[0-9a-f]+)@(0x[0-9a-f]+)\(([^)]+)\)$/i.exec(p);
    if (!m) throw new Error(`parameter.txt has a partition it cannot read: ${p}`);
    const [name, ...flags] = m[3].split(':');
    if (name.length > 35) throw new Error(`the partition name ${name} is too long`);
    return { name, lba: parseInt(m[2], 16), sectors: m[1] === '-' ? null : parseInt(m[1], 16),
      bootable: flags.some((f) => f.includes('bootable')), grow: flags.some((f) => f.includes('grow')), uuid: uuids.get(name.toLowerCase()) ?? null };
  });
}

/** A GUID's 16 bytes as on the disk, from 32 hex digits. */
function guidBytes(hex: string): Uint8Array {
  const b = Uint8Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(2 * i, 2 * i + 2), 16));
  return Uint8Array.of(b[3], b[2], b[1], b[0], b[5], b[4], b[7], b[6], ...b.subarray(8));
}

/** The protective MBR with the primary table (sectors 0 to 33) and the backup (the last 33 sectors). */
export function factoryGpt(text: string, diskSectors: number, random: (n: number) => Uint8Array): { primary: Uint8Array; backup: Uint8Array } {
  const parts = parameterParts(text);
  if (parts.length > ENTRIES) throw new Error(`parameter.txt has ${parts.length} partitions; the table holds ${ENTRIES}`);
  const lastUsable = diskSectors - 34;
  const guid = () => { const g = random(16).slice(); g[7] = (g[7] & 0x0f) | 0x40; g[8] = (g[8] & 0x3f) | 0x80; return g; };
  const big = (v: DataView, at: number, n: number) => v.setBigUint64(at, BigInt(n), true);

  const entries = new Uint8Array(ENTRIES * ENTRY);
  const ev = new DataView(entries.buffer);
  parts.forEach((p, i) => {
    const at = i * ENTRY;
    // Without a size, or with "grow": to the end of the disk.
    const end = p.sectors === null || p.grow ? lastUsable : p.lba + p.sectors - 1;
    if (p.lba < 34 || end < p.lba || end > lastUsable) throw new Error(`the partition ${p.name} does not fit the storage`);
    entries.set(guid(), at);
    entries.set(p.uuid ? guidBytes(p.uuid) : guid(), at + 16);
    big(ev, at + 32, p.lba);
    big(ev, at + 40, end);
    big(ev, at + 48, p.bootable ? 4 : 0);
    for (let c = 0; c < p.name.length; c++) ev.setUint16(at + 56 + 2 * c, p.name.charCodeAt(c), true);
  });

  const diskGuid = guid();
  const header = (mine: number, other: number, table: number): Uint8Array => {
    const h = new Uint8Array(SECTOR);
    const v = new DataView(h.buffer);
    h.set(new TextEncoder().encode('EFI PART'));
    v.setUint32(8, 0x00010000, true);
    v.setUint32(12, 92, true);
    big(v, 24, mine);
    big(v, 32, other);
    big(v, 40, 34);
    big(v, 48, lastUsable);
    h.set(diskGuid, 56);
    big(v, 72, table);
    v.setUint32(80, ENTRIES, true);
    v.setUint32(84, ENTRY, true);
    v.setUint32(88, crc32(entries), true);
    v.setUint32(16, crc32(h.subarray(0, 92)), true);
    return h;
  };
  const primary = new Uint8Array(34 * SECTOR);
  const pv = new DataView(primary.buffer);
  primary[446 + 4] = 0xee;
  pv.setUint32(446 + 8, 1, true);
  pv.setUint32(446 + 12, 0xffffffff, true);
  pv.setUint16(510, 0xaa55, true);
  primary.set(header(1, diskSectors - 1, 2), SECTOR);
  primary.set(entries, 2 * SECTOR);
  const backup = new Uint8Array(33 * SECTOR);
  backup.set(entries);
  backup.set(header(diskSectors - 1, 1, diskSectors - 33), 32 * SECTOR);
  return { primary, backup };
}

/** The bytes `ul` writes at sector 64: FlashHead, FlashData and FlashBoot of a loader file, each from a 2 KiB border. */
export function loaderBlock(file: Uint8Array): Uint8Array {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.length < 106 || (v.getUint32(0, true) !== 0x2052444c && v.getUint32(0, true) !== 0x544f4f42)) throw new Error('it is not a Rockchip loader');
  if (rkcrc32(file.subarray(0, file.length - 4)) !== v.getUint32(file.length - 4, true)) throw new Error('the checksum of the loader is wrong');
  // As in protocol.ts loaderEntries: the newer header has one byte more before the tables.
  for (const start of [25, 24]) {
    const at = start + 12;
    const count = file[at];
    const table = v.getUint32(at + 1, true);
    const each = file[at + 5];
    if (each < 57 || count === 0 || table < 0x40 || table + count * each > file.length) continue;
    const parts = new Map<string, Uint8Array>();
    for (let i = 0; i < count; i++) {
      const e = table + i * each;
      let name = '';
      for (let c = 0; c < 20 && v.getUint16(e + 5 + 2 * c, true); c++) name += String.fromCharCode(v.getUint16(e + 5 + 2 * c, true));
      const offset = v.getUint32(e + 45, true);
      const size = v.getUint32(e + 49, true);
      if (offset + size > file.length) throw new Error(`its entry ${name} lies outside the file`);
      parts.set(name.toLowerCase(), file.subarray(offset, offset + size));
    }
    const plain = file[start + 19] !== 0; // the chip does not take the RC4 the entries are stored with
    const wanted = ['flashhead', 'flashdata', 'flashboot'].map((n) => {
      const d = parts.get(n);
      if (!d) throw new Error(`the loader has no ${n} entry`);
      const whole = Math.floor(d.length / SECTOR) * SECTOR;
      const out = new Uint8Array(Math.ceil(d.length / 2048) * 2048);
      out.set(d);
      if (plain) out.set(rc4Sectors(d.subarray(0, whole)));
      return out;
    });
    const block = new Uint8Array(wanted.reduce((n, d) => n + d.length, 0));
    let to = 0;
    for (const d of wanted) { block.set(d, to); to += d.length; }
    return block;
  }
  throw new Error('its tables cannot be read');
}

/** One stretch of an unpacked sparse image, in sectors from its start; `read` gives its bytes. */
export interface SparsePiece { sector: number; sectors: number; read(offset: number, length: number): Uint8Array }

export const SPARSE_MAGIC = 0xed26ff3a;

/**
 * The stretches of an Android sparse image that hold data. "Don't care" stretches are left as they are on
 * the storage, as fastboot does (rkdeveloptool erases the whole range first).
 */
export function sparsePieces(src: ByteSource): SparsePiece[] {
  const view = (at: number, n: number) => { const d = src.read(at, n); return new DataView(d.buffer, d.byteOffset, d.byteLength); };
  if (src.size < 28) throw new Error('the sparse image is too short');
  const h = view(0, 28);
  const fileHeader = h.getUint16(8, true);
  const chunkHeader = h.getUint16(10, true);
  const blockBytes = h.getUint32(12, true);
  const blocks = h.getUint32(16, true);
  const chunks = h.getUint32(20, true);
  if (h.getUint32(0, true) !== SPARSE_MAGIC || h.getUint16(4, true) !== 1 || fileHeader < 28 || chunkHeader < 12 || blockBytes === 0 || blockBytes % SECTOR) {
    throw new Error('the sparse image has a header that cannot be read');
  }
  const out: SparsePiece[] = [];
  let at = fileHeader;
  let block = 0;
  for (let i = 0; i < chunks; i++) {
    if (at + chunkHeader > src.size) throw new Error(`the sparse image ends early, at chunk ${i + 1} of ${chunks}`);
    const c = view(at, 12);
    const type = c.getUint16(0, true);
    const count = c.getUint32(4, true);
    const total = c.getUint32(8, true);
    const data = at + chunkHeader;
    const bytes = count * blockBytes;
    if (total < chunkHeader || at + total > src.size) throw new Error(`the sparse image ends early, in chunk ${i + 1} of ${chunks}`);
    const piece = { sector: (block * blockBytes) / SECTOR, sectors: bytes / SECTOR };
    if (type === 0xcac1) {
      if (total - chunkHeader !== bytes) throw new Error(`chunk ${i + 1} of the sparse image has a wrong length`);
      if (count) out.push({ ...piece, read: (o, n) => src.read(data + o, n) });
    } else if (type === 0xcac2) {
      if (total - chunkHeader < 4) throw new Error(`chunk ${i + 1} of the sparse image has a wrong length`);
      const four = src.read(data, 4).slice();
      if (count) out.push({ ...piece, read: (o, n) => Uint8Array.from({ length: n }, (_, k) => four[(o + k) % 4]) });
    } else if (type !== 0xcac3 && type !== 0xcac4) throw new Error(`chunk ${i + 1} of the sparse image has an unknown type`);
    if (type !== 0xcac4) block += count;
    at += total;
  }
  if (block !== blocks) throw new Error(`the sparse image holds ${block} of ${blocks} blocks`);
  return out;
}

/**
 * A sparse image as plain stretches of data at their sectors, neighbours joined: written and read back like
 * any other data. A comparison with the packed file would be meaningless.
 */
export function sparseSources(src: ByteSource): Array<{ sector: number; source: ByteSource }> {
  const runs: SparsePiece[][] = [];
  for (const p of sparsePieces(src)) {
    const last = runs.at(-1)?.at(-1);
    if (last && last.sector + last.sectors === p.sector) runs.at(-1)!.push(p); else runs.push([p]);
  }
  return runs.map((run) => {
    const start = run[0].sector;
    const end = run.at(-1)!.sector + run.at(-1)!.sectors;
    return { sector: start, source: { size: (end - start) * SECTOR, read(position: number, length: number) {
      const out = new Uint8Array(length);
      for (const p of run) {
        const at = (p.sector - start) * SECTOR;
        const from = Math.max(position, at);
        const to = Math.min(position + length, at + p.sectors * SECTOR);
        if (from < to) out.set(p.read(from - at, to - from), from - position);
      }
      return out;
    } } };
  });
}

export function isSparse(src: ByteSource): boolean {
  if (src.size < 4) return false;
  const d = src.read(0, 4);
  return new DataView(d.buffer, d.byteOffset, 4).getUint32(0, true) === SPARSE_MAGIC;
}
