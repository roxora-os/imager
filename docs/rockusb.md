# Boards on Windows: Rockchip's Rockusb driver

On Windows the app cannot use WebUSB for these boards: on the PCs tried, the
board was found and opened, but every control transfer failed. The cause is
not known. So writes over Maskrom are off there (`src/shared/maskrom-host.ts`),
and a second way, through Rockchip's own driver, is being tested on x64
Windows. It is off for users until a write was run on a real board.

It is Maskrom Studio's, whose
[docs/dev/rockusb.md](https://github.com/gahingwoo/maskrom-studio/blob/0b0d40bbb7a6c50ebbdbb9cf4a9db41c34eb6a03/docs/dev/rockusb.md)
describes the parts and the rules.

## What is shared, and how it stays the same

`src/rockusb/shared.json` lists the files taken from maskrom-studio (the
helper, the protocol, the Runner, their tests), the commit, and the few
import lines that differ here. Each file names that commit in its first line.
CI runs `scripts/check-shared.mjs`, which compares them with it. A change is
made in maskrom-studio first and taken over with

```sh
node scripts/check-shared.mjs --update COMMIT
```

The greeting and the lock of the helper are the same in both apps, so that
only one of them works with a board at a time.

This repository's own: the worker and the page around it, and
`src/maskrom/checked-runner.ts`, which has the same checks for the
rkdeveloptool that Linux, macOS and the web version use.

## Test mode

`ROXORA_IMAGER_ROCKUSB_TEST=1` opens it, for developers;
`ROXORA_IMAGER_ROCKUSB_BLOCK` sets the sectors per command (1 to 2048, 128
unless set). `.github/workflows/rockusb-app.yml` builds an ordinary installer
with the test mode on (a file named TEST-BUILD beside the helper), "TEST" in
the window title and a name the updater does not take, as an artifact of the
run, with the steps for the person with the board
(`packaging/rockusb-app-test/`).

Windows on Arm stays refused, also with the x64 app: Rockchip's
DriverAssistant 5.14 holds x86 and x64 drivers only.

## Tests without a board

`test/rockusb.test.ts`, `test/rockusb-factory.test.ts` (compared with
rkdeveloptool), `test/rockusb-helper.test.ts` and
`scripts/electron-rockusb-e2e.mjs` (page to helper), all against a simulated
driver, and `scripts/rockusb-helper-check.mjs` with the real helper on
Windows. None of them shows that a board can be written.
