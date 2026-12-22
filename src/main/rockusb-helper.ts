// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, src/main/rockusb-helper.ts; compared by scripts/check-shared.mjs.
// Runs the Windows USB helper (src/helper/windows) for one
// MaskROM job: the worker's requests come in on a message port, go to the
// helper's stdin, and the answers go back. One helper per job. It ends with
// the port: when the job is over, or the worker was stopped or crashed, its
// stdin is closed, which makes it cancel what runs and quit, and it is killed
// if it is still there after 2 s. No Electron here, so the tests use it.

import { spawn } from 'node:child_process';
import { FrameReader, frame, isRequest, OP } from '../rockusb/frames';
import type { PortAnswer } from '../rockusb/transport';

export interface HelperPort {
  post(m: PortAnswer): void;
  onMessage(cb: (data: unknown) => void): void;
  onClose(cb: () => void): void;
  close(): void;
}

export interface HelperCommand { exec: string; args: string[]; env?: NodeJS.ProcessEnv }

export interface HelperRun { pid: number | undefined; stop(): void; ended: Promise<{ code: number | null; signal: string | null }> }

/** Longer than any transfer's own timeout and its cancelling: past it the helper itself hangs. */
const MARGIN_MS = 8000;

const nameOf = (r: Uint8Array): string => {
  const v = new DataView(r.buffer, r.byteOffset, r.byteLength);
  if (r[0] === OP.vendor && r.length > 7) return `loader request 0x${v.getUint16(5, true).toString(16)} with ${r.length - 7} bytes`;
  if (r[0] === OP.bulk && r.length >= 40) {
    const c = r[9 + 15];
    const what = ({ 0x14: 'read', 0x15: 'write', 0x1a: 'flash info', 0x2a: 'select storage', 0x2b: 'read storage', 0xaa: 'capability', 0xff: 'reset' } as Record<number, string>)[c] ?? `command 0x${c.toString(16)}`;
    return c === 0x14 || c === 0x15 ? `${what} at sector ${v.getUint32(9 + 17, false)}, ${v.getUint16(9 + 22, false) * 512} bytes` : what;
  }
  return ({ [OP.hello]: 'hello', [OP.list]: 'list the devices', [OP.open]: 'open the board', [OP.close]: 'close the board' } as Record<number, string>)[r[0]] ?? 'request';
};
const timeoutOf = (r: Uint8Array): number => ((r[0] === OP.vendor || r[0] === OP.bulk) && r.length >= 5
  // A bulk command is up to three transfers (command, data, status), each with this timeout.
  ? new DataView(r.buffer, r.byteOffset, r.byteLength).getUint32(1, true) * (r[0] === OP.bulk ? 3 : 1) : 15000);

export function runHelper(cmd: HelperCommand, port: HelperPort, o: { limitMs?: number; killMs?: number } = {}): HelperRun {
  const child = spawn(cmd.exec, cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false, ...(cmd.env ? { env: cmd.env } : {}) });
  let current: Uint8Array | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let killer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  let portOpen = true;
  const post = (m: PortAnswer) => { if (portOpen) port.post(m); };
  const gone = (why: string) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    post({ gone: current ? `${why} It was busy with: ${nameOf(current)}.` : why });
    current = null;
    stop();
  };
  function stop(): void {
    if (child.exitCode !== null || child.signalCode !== null || killer) return;
    child.stdin.end();
    killer = setTimeout(() => { child.kill('SIGKILL'); }, o.killMs ?? 2000);
  }
  const reader = new FrameReader((answer) => {
    if (!current) { gone('The USB helper answered without a request.'); return; }
    clearTimeout(timer);
    current = null;
    post({ answer });
  });
  child.stdout.on('data', (d: Buffer) => { if (over) return; try { reader.push(d); } catch (e) { gone(String((e as Error).message)); } });
  child.stderr.on('data', (d: Buffer) => { for (const l of d.toString().split(/\r?\n/)) if (l.trim()) post({ log: `USB helper: ${l.trim()}` }); });
  child.stdin.on('error', () => { /* it ended; 'exit' says how */ });
  child.on('error', (e) => gone(`The USB helper could not be started (${e.message}).`));
  const ended = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.on('error', () => { if (child.pid === undefined) resolve({ code: null, signal: null }); });
    // 'close', not 'exit': its last answer may still be in the pipe.
    child.on('close', (code, signal) => {
      clearTimeout(killer);
      gone(`The USB helper stopped (${signal ? `signal ${signal}` : `exit code ${code}`}).`);
      resolve({ code, signal });
    });
  });
  port.onMessage((data) => {
    if (over) return;
    if (!isRequest(data)) { gone('A USB request was not understood.'); return; }
    if (current) { gone('Two USB requests at once.'); return; }
    current = data;
    const ms = o.limitMs ?? timeoutOf(data) + MARGIN_MS;
    timer = setTimeout(() => { gone(`The USB helper did not answer in ${Math.round(ms / 1000)} s and was stopped.`); child.kill('SIGKILL'); }, ms);
    child.stdin.write(frame(data));
  });
  port.onClose(() => { portOpen = false; over = true; clearTimeout(timer); stop(); });
  return { pid: child.pid, stop: () => { if (portOpen) { portOpen = false; port.close(); } over = true; clearTimeout(timer); stop(); }, ended };
}
