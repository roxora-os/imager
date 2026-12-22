// Build the Windows USB helper (src/helper/windows/rockusb-helper.cpp) into
// build-res/rockusb/, with its notice. x64 only: Rockchip's driver has no
// arm64 version (DriverAssistant 5.14: x86 and x64). Needs g++ (MinGW-w64)
// on PATH, as GitHub's Windows runners have it. After Maskrom Studio's
// scripts/build-rockusb.mjs.
//   node scripts/build-rockusb.mjs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const { repository, commit } = JSON.parse(readFileSync('src/rockusb/shared.json', 'utf8'));
const out = 'build-res/rockusb';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
execFileSync('g++', ['-O2', '-s', '-Wall', '-Wextra', '-Werror', '-std=c++14', '-static', '-D_FILE_OFFSET_BITS=64', '-D_WIN32_WINNT=0x0601',
  '-o', `${out}/rockusb-helper.exe`, 'src/helper/windows/rockusb-helper.cpp', '-lsetupapi'], { stdio: 'inherit' });
for (const f of ['rockusb-helper.cpp', 'rockusb-core.h']) copyFileSync(`src/helper/windows/${f}`, `${out}/${f}`);
writeFileSync(`${out}/NOTICE.txt`, `rockusb-helper.exe talks to Rockchip boards through Rockchip's Rockusb driver.
Its source, rockusb-helper.cpp and rockusb-core.h, is beside it. It is Maskrom
Studio's helper, https://github.com/${repository}, commit
${commit}. Parts come from rkflash,
https://github.com/BuildSoftwareBetter/rkflash, commit
eabd01370bf4c93f34d4510d0bedf115a9b7cbcf, (C) Copyright 2017 Fuzhou Rockchip
Electronics Co., Ltd, Seth Liu, GPL-2.0-or-later. Licence: GPL-2.0, the
LICENSE of Roxora Imager, https://github.com/roxora-os/imager.
`);
console.log(`helper: ${out}/rockusb-helper.exe`);
