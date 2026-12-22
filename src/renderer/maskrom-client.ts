// Runs one Maskrom write in a worker and reports back.
import type { WorkerEvent, WorkerRequest } from '../maskrom/worker';
import type { JobOutcome } from '../maskrom/checked-runner';
import type { Stage } from '../maskrom/sequence';
import { hostPlatform, MASKROM_OFF, maskromOff } from '../shared/maskrom-host';

export interface MaskromJob {
  done: Promise<JobOutcome>;
  cancel(): void;
}

export function startMaskrom(req: Omit<Extract<WorkerRequest, { type: 'start' }>, 'type' | 'moduleUrl' | 'wasmUrl' | 'xzWasmUrl'>,
  on: {
    log(line: string): void; stage(s: Stage, detail?: string): void; progress(s: Stage, pct: number): void;
    /** Save the SPI NOR flash as it was before the write (req.spiNor.keep); the path, or why not. */
    backup?(data: Uint8Array): Promise<{ path: string } | { error: string }>;
  }): MaskromJob {
  // Every write over Maskrom starts here, in the desktop app and on the web.
  const rockusb = window.imager.rockusb;
  if (maskromOff(hostPlatform(window.imager.platform, navigator), !!rockusb)) {
    return { done: Promise.resolve({ ok: false, reason: MASKROM_OFF }), cancel() {} };
  }
  const w = new Worker('maskrom-worker.js', { type: 'module' });
  let resolve!: (r: JobOutcome) => void;
  const done = new Promise<JobOutcome>((r) => { resolve = r; });
  w.onmessage = (e: MessageEvent<WorkerEvent>) => {
    const m = e.data;
    if (m.type === 'log') on.log(m.line);
    else if (m.type === 'stage') on.stage(m.stage, m.detail);
    else if (m.type === 'progress') on.progress(m.stage, m.percent);
    else if (m.type === 'backup') {
      const answer = (result: { path: string } | { error: string }) => w.postMessage({ type: 'backup-saved', result } satisfies WorkerRequest);
      const saving: Promise<{ path: string } | { error: string }> = on.backup ? on.backup(m.data) : Promise.resolve({ error: 'This page cannot keep a copy.' });
      saving.then(answer, (e: unknown) => answer({ error: String((e as Error)?.message ?? e) }));
    }
    else if (m.type === 'result') { resolve(m.result); w.terminate(); }
  };
  w.onerror = (e) => { resolve({ ok: false, reason: 'The Maskrom writer stopped.', detail: e.message }); w.terminate(); };
  // Relative to the page: app://local/ in Electron, .../imager/ on the web.
  const at = (p: string) => new URL(p, document.baseURI).href;
  // Windows: a port to the USB helper, which the main process runs for this job
  // (main/rockusb-helper.ts) and which ends when the port closes, with the worker.
  let port: MessagePort | null = null;
  if (rockusb) {
    const { port1, port2 } = new MessageChannel();
    window.postMessage({ type: 'maskrom-rockusb' }, window.location.origin, [port2]);
    port = port1;
  }
  w.postMessage({
    type: 'start', ...req,
    ...(rockusb && port ? { rockusb: { port, blockSectors: rockusb.blockSectors } } : {}),
    moduleUrl: at('wasm/rkdeveloptool.js'), wasmUrl: at('wasm/rkdeveloptool.wasm'),
    xzWasmUrl: at('resources/xzwasm/xzwasm.wasm'),
  } satisfies WorkerRequest, port ? [port] : []);
  return {
    done,
    cancel() {
      w.terminate();
      resolve({ ok: false, reason: 'Cancelled. The storage may be only partly written.' });
    },
  };
}
