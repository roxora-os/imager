// Shared with gahingwoo/maskrom-studio, from commit 0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03, scripts/rockusb-helper-check.mjs; compared by scripts/check-shared.mjs.
// Run the real Windows USB helper as far as it goes without a board:
// it starts, lists, refuses what it must, and ends with its parent.
//   node scripts/rockusb-helper-check.mjs [path to rockusb-helper.exe]
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const exe = resolve(process.argv[2] ?? 'build-res/rockusb/rockusb-helper.exe');
if (process.argv[3] === 'parent') {
  // Started below: holds a helper open until it is killed.
  const c = spawn(exe, [], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  console.log(c.pid);
  setInterval(() => {}, 1000);
} else {
  let failures = 0;
  const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${what}`); if (!ok) failures++; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const running = (pid) => execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf8' }).includes(String(pid));

  const withArgs = spawnSync(exe, ['wl', '0', 'x'], { encoding: 'utf8' });
  check(withArgs.status === 2 && /takes no arguments/.test(withArgs.stderr), 'arguments are refused');

  const start = () => {
    const c = spawn(exe, [], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    let buf = Buffer.alloc(0);
    const waiting = [];
    c.stdout.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        const n = buf.readUInt32LE(0);
        waiting.shift()?.(Buffer.from(buf.subarray(4, 4 + n)));
        buf = buf.subarray(4 + n);
      }
    });
    const ended = new Promise((r) => c.on('close', (code) => r(code)));
    const ask = (...parts) => new Promise((r, no) => {
      const p = Buffer.concat(parts.map((x) => (typeof x === 'string' ? Buffer.from(x) : Buffer.from(x))));
      const h = Buffer.alloc(4);
      h.writeUInt32LE(p.length);
      waiting.push(r);
      ended.then((code) => no(new Error(`ended with ${code}`)));
      c.stdin.write(Buffer.concat([h, p]));
    });
    return { c, ask, ended };
  };
  const said = (a) => (a[0] === 0 ? `ok ${a.subarray(1)}` : `error ${a.readUInt32LE(1)} ${a.subarray(9)}`);
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const cbw = (code, sectors) => { const b = Buffer.alloc(31); b.write('USBC'); b[15] = code; b.writeUInt16BE(sectors, 22); return b; };

  const h = start();
  check(said(await h.ask('H')) === 'ok maskrom-studio-rockusb 1', 'says who it is');
  check(said(await h.ask('L')) === 'ok ', 'lists no board here');
  check(/^error 1 unknown operation/.test(said(await h.ask('X'))), 'an unknown operation is refused');
  for (const path of ['\\\\?\\usb#vid_1234&pid_350e#5&1&0&1#{a5dcbf10-6530-11d2-901f-00c04fb951ed}', '\\\\?\\usb#vid_2207&pid_350e#none#{a5dcbf10-6530-11d2-901f-00c04fb951ed}', '\\\\.\\PhysicalDrive0', 'C:\\Windows\\win.ini']) {
    check(/^error 2 open: not a board/.test(said(await h.ask('O', path))), `does not open ${path}`);
  }
  check(/^error 6 loader request: no board is open/.test(said(await h.ask('V', u32(1000), [0x71, 4], Buffer.alloc(16)))), 'no loader request without a board');
  check(/^error 87 loader request: not allowed/.test(said(await h.ask('V', u32(1000), [0x73, 4], Buffer.alloc(16)))), 'no other vendor request');
  check(/^error 87 loader request: wrong length/.test(said(await h.ask('V', u32(1000), [0x71, 4], Buffer.alloc(4097)))), 'no loader request over 4096 bytes');
  check(/^error 6 command: no board is open/.test(said(await h.ask('B', u32(1000), u32(0), cbw(0x15, 1), Buffer.alloc(512)))), 'no write without a board');
  check(/^error 87 command: not allowed/.test(said(await h.ask('B', u32(1000), u32(0), cbw(0x16, 0)))), 'other commands (erase the system disk) are refused');
  check(/^error 87 command: not allowed/.test(said(await h.ask('B', u32(1000), u32(0), cbw(0x15, 2), Buffer.alloc(512)))), 'a length that does not fit the command is refused');
  check(said(await h.ask('C')) === 'ok ', 'closing twice is fine');
  h.c.stdin.end();
  check(await Promise.race([h.ended, wait(5000)]) === 0, 'ends when stdin closes');

  const big = start();
  big.c.stdin.write(u32(0x7fffffff));
  check(await Promise.race([big.ended, wait(5000)]) === 3, 'ends at a message that is too long');

  // One program at a time: the first that opens a board keeps the others out until it ends.
  const first = start();
  check(/^error 2 /.test(said(await first.ask('O', 'x'))), 'the first helper may open');
  const second = start();
  check(/^error 170 open: another program is working with a board/.test(said(await second.ask('O', 'x'))), 'a second one may not');
  first.c.stdin.end();
  await first.ended;
  check(/^error 2 /.test(said(await second.ask('O', 'x'))), 'and may when the first has ended');
  second.c.stdin.end();
  await second.ended;

  // Its parent killed without a chance to say anything.
  const parent = spawn(process.execPath, [process.argv[1], exe, 'parent'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pid = Number(await new Promise((r) => parent.stdout.once('data', (d) => r(String(d).trim()))));
  await wait(500);
  const before = running(pid);
  execFileSync('taskkill', ['/F', '/PID', String(parent.pid)], { stdio: 'ignore' });
  await wait(2000);
  check(before && !running(pid), 'ends when its parent is killed');

  console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
  process.exit(failures ? 1 : 0);
}
