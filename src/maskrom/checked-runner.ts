// A Runner that watches over a write, for rkdeveloptool in WebAssembly:
// around the write sequence (sequence.ts), which stays as it is.
//
// - Only a board with the USB ID of the chosen board's chip is used. ld names
//   the ID; another chip's loader may be running already, and then nothing
//   in the sequence would stop the write.
// - rkdeveloptool opens the board anew for every command. Before the first
//   write it is asked again: still one board, the right chip, the same
//   storage as when the plan was made.
// - It knows whether a write command was sent, so that a failure after that
//   can say what it leaves behind (jobOutcome).
//
// The checks follow Maskrom Studio's src/rockusb/runner.ts and
// src/woa/before-write.ts.

import { BOARD_GONE, parseFlashSize, parseList, TRUSTED_READ_BYTES, type FlashResult, type RegionResult, type Runner } from './sequence';

export interface CheckedRunner extends Runner {
  /** Whether a write command was sent to the board. */
  wrote(): boolean;
  /** Why no further command may run (wrong or changed board), or null. */
  fault(): string | null;
}

/** The commands that write to the storage. */
const WRITES = new Set(['wl', 'gpt', 'ul']);
const usbId = (pid: number) => `2207:${pid.toString(16).padStart(4, '0')}`;

/** The USB product IDs in the output of ld. */
export function listedPids(lines: string[]): number[] {
  return lines.flatMap((l) => {
    const m = /DevNo=\d+.*\bPid=0x([0-9a-f]+)/i.exec(l);
    return m ? [parseInt(m[1], 16)] : [];
  });
}

/** `pid`: the USB product ID of the chosen board's chip (shared/maskrom-detect.ts). */
export function checkedRunner(r: Runner, pid: number): CheckedRunner {
  let wrote = false;
  let fault: string | null = null;
  /** The storage as rfi last named it, since the last cs; null when it did not answer. */
  let storage: string | null = null;
  const stop = (why: string): never => { fault = why; throw new Error(why); };

  const ask = async (args: string[]) => {
    const res = await r.run(args);
    if (args[0] === 'ld') {
      const pids = listedPids(res.lines);
      if (pids.length === 1 && pids[0] !== pid) {
        stop(`The connected board has the USB ID ${usbId(pids[0])}, the chosen one ${usbId(pid)}. Connect the board you chose.`);
      }
    } else if (args[0] === 'rfi') {
      storage = res.code === 0 && parseFlashSize(res.lines) !== null ? res.lines.join('\n') : null;
    } else if (args[0] === 'cs') {
      storage = null;
    }
    return res;
  };

  /** Null when the first write may go on; else ld's answer, when the board is gone. */
  const beforeWriting = async () => {
    const planned = storage;
    const list = await ask(['ld']);
    const mode = parseList(list.lines);
    // The sequence asks ld once more and says that the board was disconnected.
    if (mode === 'none') return { code: 1, lines: list.lines };
    if (mode === 'several') stop('More than one Rockchip device is connected. Leave only the board you want to write.');
    await ask(['rfi']);
    if (planned === null || storage === null) stop('The board did not report the size of its storage.');
    if (storage !== planned) stop('The connected board is not the one that was read before. Start again.');
    return null;
  };

  return {
    wrote: () => wrote,
    fault: () => fault,
    async run(args) {
      if (fault !== null) throw new Error(fault);
      if (WRITES.has(args[0]) && !wrote) {
        const gone = await beforeWriting();
        if (gone) return gone;
        wrote = true;
      }
      return ask(args);
    },
    mountSource: (s) => r.mountSource(s),
    mountSink: (s) => r.mountSink(s),
    writeFile: (n, d) => r.writeFile(n, d),
  };
}

/** `partly`: something was written before the job failed. */
export type JobOutcome = (FlashResult | RegionResult) & { partly?: true };

/**
 * The result of a job as the page gets it. `size`: the bytes of a whole image. `strict`: over Rockchip's
 * Windows driver a sample past the first 32 MiB that is wrong or cannot be read fails the job; 0xCC filler is
 * "not known" there too.
 */
export function jobOutcome(r: FlashResult | RegionResult, run: Pick<CheckedRunner, 'wrote' | 'fault'>, o: { size: number; strict?: boolean }): JobOutcome {
  const started = run.wrote();
  const fault = run.fault();
  let out: FlashResult | RegionResult = r;
  if (!r.ok && fault !== null) {
    out = { ok: false, reason: started ? fault : `${fault} Nothing was written.` };
  } else if (r.ok && 'verified' in r && r.verified === 'partial' && r.verifiedBytes < Math.min(o.size, TRUSTED_READ_BYTES)) {
    // The loaders that return filler do so from 32 MiB on. Filler before that is what the storage holds.
    out = { ok: false, reason: `Only the first ${r.verifiedBytes} bytes read back as written.` };
  } else if (o.strict && r.ok && 'checks' in r && r.checks.unsure > 0) {
    const n = r.checks.matched + r.checks.filler + r.checks.unsure;
    out = { ok: false, written: r.written, reason: `${r.checks.unsure} of ${n} samples do not read back as written.` };
  } else if (!r.ok && !started && (r.reason === BOARD_GONE || /^(Writing|Clearing) .*failed \(rkdeveloptool exit -?\d+\)\.$/.test(r.reason))) {
    out = { ...r, reason: `${r.reason} Nothing was written.` };
  }
  return !out.ok && started ? { ...out, partly: true } : out;
}
