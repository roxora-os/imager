// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/rockusb/transport.ts; compared by scripts/check-shared.mjs.
// The USB side of the Rockusb Runner, as an interface: the real one talks to
// the Windows helper through the main process, the tests simulate the driver.

import { answerData, HELLO, OP, windowsError } from './frames';

export interface UsbDevice {
  path: string;
  vid: number;
  pid: number;
  /** The bound driver's service: "Rockusb", "WinUSB", or "" for none. */
  service: string;
  /** "USB\VID_2207&PID_350E\ROCKCHIP" */
  instance: string;
  /** "Port_#0004.Hub_#0002" */
  location: string;
}

export interface Transport {
  /** The Rockchip (VID 2207) USB devices, whatever their driver. */
  list(): Promise<UsbDevice[]>;
  open(path: string): Promise<void>;
  /** One vendor request (0x471 or 0x472) of at most 4096 bytes; returns the bytes sent. */
  vendor(request: number, data: Uint8Array, timeoutMs: number): Promise<number>;
  /** One command block, its data either way, and the 13-byte status; `inLength` bytes at most come back. */
  bulk(cbw: Uint8Array, out: Uint8Array | null, inLength: number, timeoutMs: number): Promise<{ status: Uint8Array; data: Uint8Array }>;
  close(): Promise<void>;
  /** Something for the log that is no failure. */
  note?(line: string): void;
}

/** Sends one request and resolves with its answer; rejects when the helper is gone. */
export type Exchange = (request: Uint8Array) => Promise<Uint8Array>;

const text = new TextEncoder();
const hex = (s: string | undefined) => (s ? parseInt(s, 16) : 0);

export function parseDevices(list: string): UsbDevice[] {
  return list.split('\n').filter(Boolean).map((l) => {
    const [path = '', service = '', instance = '', location = ''] = l.split('\t');
    return { path, service, instance, location, vid: hex(/vid_([0-9a-f]{4})/i.exec(path)?.[1]), pid: hex(/pid_([0-9a-f]{4})/i.exec(path)?.[1]) };
  });
}

export class HelperTransport implements Transport {
  private greeted = false;
  constructor(private exchange: Exchange) {}

  private async ask(op: number, ...parts: Uint8Array[]): Promise<Uint8Array> {
    const req = new Uint8Array(1 + parts.reduce((n, p) => n + p.length, 0));
    req[0] = op;
    let at = 1;
    for (const p of parts) { req.set(p, at); at += p.length; }
    return answerData(await this.exchange(req));
  }

  async list(): Promise<UsbDevice[]> {
    if (!this.greeted) {
      const hello = new TextDecoder().decode(await this.ask(OP.hello));
      if (hello !== HELLO) throw new Error(`The USB helper is not the one of this app ("${hello}").`);
      this.greeted = true;
    }
    return parseDevices(new TextDecoder().decode(await this.ask(OP.list)));
  }

  async open(path: string): Promise<void> { await this.ask(OP.open, text.encode(path)); }

  async vendor(request: number, data: Uint8Array, timeoutMs: number): Promise<number> {
    const h = new Uint8Array(6);
    const v = new DataView(h.buffer);
    v.setUint32(0, timeoutMs, true);
    v.setUint16(4, request, true);
    const a = await this.ask(OP.vendor, h, data);
    return new DataView(a.buffer, a.byteOffset, 4).getUint32(0, true);
  }

  async bulk(cbw: Uint8Array, out: Uint8Array | null, inLength: number, timeoutMs: number) {
    const h = new Uint8Array(8);
    const v = new DataView(h.buffer);
    v.setUint32(0, timeoutMs, true);
    v.setUint32(4, inLength, true);
    const a = await this.ask(OP.bulk, h, cbw, ...(out ? [out] : []));
    if (a.length < 13) throw new Error(`The USB helper gave ${a.length} bytes instead of a status (${windowsError(0)}).`);
    return { status: a.subarray(0, 13), data: a.subarray(13) };
  }

  async close(): Promise<void> { await this.ask(OP.close); }
}

/** What the main process posts to the worker's port. */
export type PortAnswer = { answer: Uint8Array } | { gone: string } | { log: string };

interface PortLike { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null }

/** The helper ended or stopped answering: no command after it can work, and it says nothing about the board. */
export class HelperGone extends Error {}

/** An Exchange over the port the page gave the worker. */
export function portExchange(port: PortLike, log: (line: string) => void): Exchange {
  let waiting: { resolve(a: Uint8Array): void; reject(e: Error): void } | null = null;
  let gone: string | null = null;
  port.onmessage = (e: MessageEvent) => {
    const m = e.data as PortAnswer;
    if ('log' in m) { log(m.log); return; }
    const w = waiting;
    waiting = null;
    if ('gone' in m) { gone = m.gone; w?.reject(new HelperGone(gone)); return; }
    w?.resolve(m.answer);
  };
  return (request) => new Promise((resolve, reject) => {
    if (gone !== null) { reject(new HelperGone(gone)); return; }
    if (waiting) { reject(new Error('A USB request is still running.')); return; }
    waiting = { resolve, reject };
    port.postMessage(request);
  });
}
