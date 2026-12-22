// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/rockusb/frames.ts; compared by scripts/check-shared.mjs.
// The byte stream between the main process and the Windows USB helper
// (src/helper/windows), and the same messages between the
// MaskROM worker and the main process: a length (32 bits, little endian) and
// that many bytes. One request, then its answer, so at most one block is on
// its way and a multi-GB image is never held anywhere.
//
// Request:  one byte for the operation, then its data.
// Answer:   0 and the data, or 1, the Windows error (32 bits), the bytes
//           transferred before it (32 bits) and the step that failed (text).

export const OP = { hello: 0x48, list: 0x4c, open: 0x4f, vendor: 0x56, bulk: 0x42, close: 0x43 } as const;
export const HELLO = 'maskrom-studio-rockusb 1';

/** The largest data block of one bulk command (2048 sectors). The helper has the same limit. */
export const MAX_BLOCK = 1 << 20;
export const MAX_FRAME = MAX_BLOCK + 64;

const OPS = new Set<number>(Object.values(OP));

/** What the main process lets through to the helper; the helper checks everything again. */
export function isRequest(b: unknown): b is Uint8Array {
  return b instanceof Uint8Array && b.length >= 1 && b.length <= MAX_FRAME && OPS.has(b[0]);
}

export function frame(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  new DataView(out.buffer).setUint32(0, payload.length, true);
  out.set(payload, 4);
  return out;
}

/** Cuts a byte stream into frames. */
export class FrameReader {
  private parts: Uint8Array[] = [];
  private have = 0;
  private need = -1;

  constructor(private onFrame: (payload: Uint8Array) => void) {}

  push(chunk: Uint8Array): void {
    this.parts.push(chunk);
    this.have += chunk.length;
    for (;;) {
      if (this.need < 0) {
        if (this.have < 4) return;
        const h = this.take(4);
        this.need = new DataView(h.buffer, h.byteOffset, 4).getUint32(0, true);
        if (this.need < 1 || this.need > MAX_FRAME) throw new Error(`The USB helper sent a message of ${this.need} bytes.`);
      }
      if (this.have < this.need) return;
      const f = this.take(this.need);
      this.need = -1;
      this.onFrame(f);
    }
  }

  /** The next n bytes, in an array of their own. */
  private take(n: number): Uint8Array {
    const out = new Uint8Array(n);
    let at = 0;
    while (at < n) {
      const p = this.parts[0];
      const k = Math.min(p.length, n - at);
      out.set(p.subarray(0, k), at);
      at += k;
      if (k === p.length) this.parts.shift(); else this.parts[0] = p.subarray(k);
    }
    this.have -= n;
    return out;
  }
}

/** A USB step that failed, with the Windows error number. */
export class UsbError extends Error {
  constructor(public step: string, public code: number, public transferred: number) {
    super(`${step}: ${windowsError(code)}, ${transferred} bytes transferred`);
  }
}

const NAMES: Record<number, string> = {
  2: 'the device is gone', 5: 'access denied', 6: 'invalid handle', 31: 'the device does not work (general failure)', 32: 'in use by another program',
  22: 'the device does not know the command', 55: 'the device is no longer available', 87: 'invalid parameter', 121: 'timeout', 433: 'no such device',
  170: 'busy', 995: 'the transfer was aborted', 1117: 'I/O device error', 1167: 'the device is not connected', 1460: 'timeout',
};
/** "Windows error 31 (...)"; 0 is a transfer that ended without one. */
export function windowsError(code: number): string {
  if (code === 0) return 'no Windows error';
  return `Windows error ${code}${NAMES[code] ? ` (${NAMES[code]})` : ''}`;
}

export const ok = (data: Uint8Array = new Uint8Array(0)): Uint8Array => { const o = new Uint8Array(1 + data.length); o.set(data, 1); return o; };
export function fail(step: string, code: number, transferred = 0): Uint8Array {
  const s = new TextEncoder().encode(step);
  const o = new Uint8Array(9 + s.length);
  const v = new DataView(o.buffer);
  o[0] = 1;
  v.setUint32(1, code, true);
  v.setUint32(5, transferred, true);
  o.set(s, 9);
  return o;
}

/** The data of an answer; throws UsbError. */
export function answerData(a: Uint8Array): Uint8Array {
  if (a[0] === 0) return a.subarray(1);
  if (a.length < 9) throw new Error('The USB helper gave an answer that cannot be read.');
  const v = new DataView(a.buffer, a.byteOffset, a.byteLength);
  throw new UsbError(new TextDecoder().decode(a.subarray(9)), v.getUint32(1, true), v.getUint32(5, true));
}
