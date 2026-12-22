// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, test/update-fixture.ts; compared by scripts/check-shared.mjs.
// A made-up factory update.img, for the restore tests and the Windows way's.
import { createHash } from 'node:crypto';
import { RK3576 } from '../src/maskrom/rkfw';

/** A small update.img as afptool and rkImageMaker lay it out. */
export function synthUpdateImg(opts: { chip?: number; loaderChip?: number; bigBoot?: boolean; loader?: Uint8Array; sparse?: Uint8Array } = {}): Uint8Array {
  const parameter = 'FIRMWARE_VER: 14.0\nMACHINE_MODEL: TaishanPi3M\nCMDLINE: mtdparts=:0x00002000@0x00004000(uboot),0x00000800@0x00006000(misc),0x00020000@0x00006800(boot),-@0x00026800(userdata:grow)\n';
  const parm = new Uint8Array(8 + parameter.length + 4);
  parm.set(new TextEncoder().encode('PARM'), 0);
  new DataView(parm.buffer).setUint32(4, parameter.length, true);
  parm.set(new TextEncoder().encode(parameter), 8);
  const uboot = new Uint8Array(4096).fill(0x55);
  const boot = new Uint8Array(opts.bigBoot ? 0x20001 * 512 : 6000).fill(0xbb);
  const sparse = opts.sparse ?? new Uint8Array(64);
  if (!opts.sparse) new DataView(sparse.buffer).setUint32(0, 0xed26ff3a, true);
  const parts: Array<[string, string, Uint8Array]> = [['parameter', 'parameter.txt', parm], ['uboot', 'Image/uboot.img', uboot], ['boot', 'Image/boot.img', boot], ['userdata', 'Image/userdata.img', sparse]];
  const header = 2048;
  let pos = header;
  const placed = parts.map(([n, f, d]) => { const at = pos; pos += Math.ceil(d.length / 2048) * 2048; return { n, f, d, at }; });
  const rkaf = new Uint8Array(pos);
  const dv = new DataView(rkaf.buffer);
  rkaf.set(new TextEncoder().encode('RKAF'), 0);
  dv.setUint32(4, pos, true);
  rkaf.set(new TextEncoder().encode('TaishanPi3M'), 8);
  rkaf.set(new TextEncoder().encode('LCKFB'), 72);
  dv.setUint32(136, placed.length, true);
  placed.forEach((p, i) => {
    const o = 140 + i * 112;
    rkaf.set(new TextEncoder().encode(p.n), o);
    rkaf.set(new TextEncoder().encode(p.f), o + 32);
    dv.setUint32(o + 96, p.at, true);
    dv.setUint32(o + 108, p.d.length, true);
    rkaf.set(p.d, p.at);
  });
  const loader = opts.loader ?? new Uint8Array(4096);
  if (!opts.loader) {
    loader.set(new TextEncoder().encode('LDR '), 0);
    new DataView(loader.buffer).setUint32(0x15, opts.loaderChip ?? RK3576, true);
  }
  const head = new Uint8Array(0x66);
  const hv = new DataView(head.buffer);
  head.set(new TextEncoder().encode('RKFW'), 0);
  hv.setUint16(4, 0x66, true);
  hv.setUint32(6, 0x0e000000, true);
  hv.setUint16(0x0e, 2026, true); head[0x10] = 11; head[0x11] = 2;
  hv.setUint32(0x15, opts.chip ?? RK3576, true);
  hv.setUint32(0x19, 0x66, true);
  hv.setUint32(0x1d, loader.length, true);
  hv.setUint32(0x21, 0x66 + loader.length, true);
  hv.setUint32(0x25, rkaf.length, true);
  const body = new Uint8Array(0x66 + loader.length + rkaf.length);
  body.set(head, 0); body.set(loader, 0x66); body.set(rkaf, 0x66 + loader.length);
  const md5 = new TextEncoder().encode(createHash('md5').update(body).digest('hex'));
  const out = new Uint8Array(body.length + 32);
  out.set(body, 0); out.set(md5, body.length);
  return out;
}

/** An Android sparse image: 4 blocks of data, 8 not cared about, 4 filled with one word. */
export function synthSparse(data: number): Uint8Array {
  const chunk = (type: number, count: number, d: Uint8Array) => {
    const h = new Uint8Array(12 + d.length);
    const v = new DataView(h.buffer);
    v.setUint16(0, type, true); v.setUint32(4, count, true); v.setUint32(8, h.length, true);
    h.set(d, 12);
    return h;
  };
  const parts = [new Uint8Array(28), chunk(0xcac1, 4, new Uint8Array(4 * 4096).fill(data)), chunk(0xcac3, 8, new Uint8Array(0)), chunk(0xcac2, 4, Uint8Array.of(1, 2, 3, 4))];
  const v = new DataView(parts[0].buffer);
  v.setUint32(0, 0xed26ff3a, true); v.setUint16(4, 1, true); v.setUint16(8, 28, true); v.setUint16(10, 12, true);
  v.setUint32(12, 4096, true); v.setUint32(16, 16, true); v.setUint32(20, 3, true);
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
