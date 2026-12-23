# Roxora Imager

<img src="resources/icons/roxora-imager.svg" alt="Roxora Imager icon: an SD card in the three Roxora bands in front of an eMMC chip" width="96" height="96">

A desktop app that installs [Roxora](https://github.com/roxora-os/build)
images in two ways, or saves them as a file:

- **SD card or USB drive.** Downloads the image from a Roxora release, checks
  it against the release SHA-256, writes it, then reads the drive back and
  compares it with the release.
- **Board storage over USB (Maskrom).** Writes a board's eMMC or SPI NOR
  flash over USB, with the same read-back check: the ArmSoM CM5-IO and
  the JLCLab TaishanPi 3M (eMMC), and the Radxa ROCK 4D (SPI NOR flash).
  The Destination step gives each board's own steps into Maskrom mode and
  its cable: the CM5-IO has a Maskrom button and a USB-C port; the ROCK 4D
  has a button too, but its USB-C port only supplies power, so it takes a
  USB-A to USB-A cable in its upper USB 3.0 port; the TaishanPi 3M has no
  button, and its two MSK pads are shorted instead (a photo shows where),
  with the USB-C port marked OTG+DP.
  On the eMMC it can also write a vendor's Rockchip `update.img` (a
  factory firmware package) the way RKDevTool's Upgrade Firmware does, and
  after a whole image it can clear the old backup partition table at the
  end of the storage (off unless ticked). Desktop app only.
  Needs Linux or macOS: writing over Maskrom is not supported on Windows
  for now. Everything else works there.
- **Save as an image file.** Saves the uncompressed .img where you choose,
  for Ventoy and similar boot-from-file devices or a virtual machine. The
  download is checked as above, and the decompressed file against the
  release's size and SHA-256 before it gets its name. No administrator
  rights are needed. Board images boot only on their board. The generic
  RK3576 UEFI image is the one for UEFI firmware; in a virtual machine it
  needs an arm64 (aarch64) UEFI machine (QEMU virt with edk2/AAVMF, UTM on
  Apple silicon), and Ventoy runs it only on an arm64 UEFI computer too.
  None of them boots on an x86 PC. Desktop app only.

An image you have already downloaded can be written to an SD card or USB
drive, or saved decompressed as a file, too: **Use an image file on this
computer** on the first two steps, or drop the file on the window (.img,
.img.xz, .img.gz, .img.bz2).

- A file with the name of an image in the Roxora releases must be that
  image: its SHA-256 is compared with the release, and it is then written
  and read back like a downloaded one.
- Any other file is a custom image. No release vouches for it and the app
  says so. It is read once to take the SHA-256 of its decompressed data,
  written as it is, and the drive is read back and compared with that.

SPI NOR flash takes a bootloader only. A file that is larger than the
board's SPI flash, or that is a whole disk image (the name of a release
image, or a partition table reaching past the flash), is refused when it is
chosen, before the board is connected.

The same page also runs in the browser, Maskrom only, at
https://roxora-os.github.io/imager/ (Chrome, Edge or another browser with
WebUSB) on Linux and macOS, not on Windows for now. A browser cannot open a
disk, so it cannot write an SD card in the computer.

GitHub serves release downloads without CORS headers, so a web page cannot
download them itself. The web version therefore gets release files in one of
two ways:

- **Through the download proxy**, when the build has one: a small Cloudflare
  Worker ([worker/](worker/)) that serves only the release files with CORS
  headers. The page downloads the file showing progress, checks its size
  and SHA-256 against the catalog (whose checksums were compared with the
  digests the GitHub API publishes) while it streams, then writes it and
  reads it back against `extract_sha256`.
- **By hand**, when there is no proxy or it fails: the page says why, the
  release file is downloaded in the browser, picked, and checked the same way
  before it is written.

The proxy address is set at build time with `ROXORA_DOWNLOAD_PROXY` (the
Pages workflow takes it from the repository variable of the same name). It is
empty until the Worker is deployed. The desktop app downloads directly and
does not use it.

Status: not yet tested on hardware. It lists the Roxora pre-releases, which
are built and checked in CI but not yet booted on hardware either.

## Screenshots

Writing a Roxora image to an SD card, in the light and the dark theme, with
the real releases (taken by `scripts/readme-shots.mjs` in CI; the drives are
stand-ins).

| | |
| --- | --- |
| ![Board step: search, a filter by maker and the supported boards with their newest release](docs/screenshots/1-board-light.webp) | ![Image step: the newest release's images by Ubuntu version, desktop, kernel and size, each column sortable, older releases and betas folded away](docs/screenshots/2-image-light.webp) |
| 1. Board: search or filter by maker | 2. Image: Ubuntu version, command line or GNOME, sortable |
| ![Destination step: an SD card or USB drive, the board's own storage over USB in Maskrom mode, or an image file for Ventoy or a virtual machine](docs/screenshots/3-destination-dark.webp) | ![Review step: what will be written where, and the checks before and after](docs/screenshots/4-review-dark.webp) |
| 3. Destination: SD card or USB drive, or the board over USB | 4. Review: what is erased, and how it is checked |

## Languages

The app, and its web version, are in English and Simplified Chinese. They
follow the system language until you pick one with the language button in
the masthead or in Settings (kept on this computer). The texts are in
`src/renderer/messages.ts`, keyed by the English text, and a test fails
when a text the page shows has no Chinese. Messages from the writer and
the Maskrom sequence are shown in Chinese where they are known; any other
stays in English. `src/shared/i18n.ts` is shared with Maskrom Studio.

## Install

Windows (x64 and arm64), macOS (Apple silicon and Intel) and Linux
(AppImage, .deb, .rpm; x86_64 and arm64) packages are attached to the
[releases](https://github.com/roxora-os/imager/releases). On macOS and Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/roxora-os/imager/main/install.sh | sh
```

On macOS also with Homebrew:

```sh
brew trust gahingwoo/tap
brew install --cask gahingwoo/tap/roxora-imager
```

`gahingwoo/tap/roxora-imager@nightly` is the latest build of main instead
(untested; the app's CI tier). Releasing, the casks and the `ci` release:
[docs/release.md](docs/release.md).

The app looks for a newer version once a day and offers to install it
(Settings has "Check now" and the switch to turn the check off). Which
releases it offers is the release tier in Settings: **Stable** (the
default) the normal releases; **Prerelease** the betas too, the
pre-releases on GitHub with a version such as 0.1.5-beta.1; **CI** the
rolling `ci` release, an untested build of main that the Release workflow
replaces on every successful build. `install.sh` installs a beta only with
`BETA=1`, and never the `ci` release. Updates are installed inside
the app after you confirm; how depends on how the app was installed (on
macOS through Homebrew or by replacing the app from the new DMG):
[docs/install.md](docs/install.md#updates).

What each system asks on first start, and access to the board over USB:
[docs/install.md](docs/install.md). The website lists the packages of the
newest release: https://roxora-os.github.io/roxora-imager/

## Code signing policy

The Windows packages are not signed yet. They are to be signed under the
[code signing policy](https://roxora-os.github.io/code-signing/), which
names who may approve a signature and what is signed. What the app fetches,
and from where, is in the
[privacy policy](https://roxora-os.github.io/privacy/).

## How it works

| Part | Where it comes from |
| --- | --- |
| Image list | The releases of roxora-os/build and the `roxora-catalog.json` in each, as described in its [release contract](https://github.com/roxora-os/build/blob/main/docs/release-contract.md). The website reads the same releases. |
| SD/USB writing | Linux and Windows: [etcher-sdk](https://github.com/balena-io-modules/etcher-sdk), in a helper process started with administrator rights the way Etcher starts its writer. macOS: Apple's `authopen` opens the raw disk after the system's password dialog, as in Raspberry Pi Imager and Armbian Imager; a small helper (`src/helper/macos/rawdisk.c`) receives the open disk and writes whole blocks, and nothing runs as root (`src/main/mac-write.ts`). |
| Maskrom writing | rkdeveloptool compiled to WebAssembly with libusb's WebUSB backend, as in [edk2-webflash](https://github.com/gahingwoo/edk2-webflash), running in a worker inside the app. |
| Maskrom loader | Not shipped. The first Maskrom write downloads the pieces from Rockchip's [rkbin](https://github.com/rockchip-linux/rkbin) at a pinned commit (raw.githubusercontent.com), checks each against a pinned SHA-256, and builds the loader the way rkbin's boot_merger does (`src/maskrom/loader-merge.ts`, ported from RKDevelopTool-GUI). The result must match the SHA-256 of Rockchip's own build of that loader (`src/maskrom/loaders.ts`). The desktop app keeps it in its user data folder (`loaders/`, emptied by Clear cache in Settings), the web version in the browser's cache storage. Without a connection the write stops before anything is written and says so. |
| Interface | Electron, React and [PatternFly](https://www.patternfly.org/). |
| Icon | [roxora-os/design](https://github.com/roxora-os/design/tree/main/icons/imager) `icons/imager/`, copied unchanged into `resources/icons/` from design commit 8433edd. `scripts/icons.mjs` lays the files out for the packagers: the .icns for macOS, the .ico for Windows, and for Linux the PNGs in `hicolor/<n>x<n>/apps/`, the SVG in `hicolor/scalable/apps/` and the symbolic SVG in `hicolor/symbolic/apps/`, all named after the app ID `io.github.roxora_os.imager`. |
| Download proxy | A Cloudflare Worker in [worker/](worker/), for the web version only. |
| Web version | The same React code with a browser adapter (`src/web/`). The xz decoder, image format checks and the cross-origin isolation service worker come from roxora-os/edk2-webflash (`src/web/webflash/`, `resources/xzwasm/`). |

Safety rules:

- Drives that hold the running system are never offered: drivelist's
  system flag, any system mount point (`/`, `/boot`, `/home`, `C:\`, ...),
  read-only, virtual and loop devices are all hidden. The target is checked
  again just before it is written, by the elevated writer itself.
- Built-in disks (Linux only): a board's eMMC, SD card slot or NVMe drive,
  or any fixed disk. They are hidden until **Show internal disks** is turned
  on in the Destination step. lsblk and sysfs tell what each one is and
  every mount on it, also through LUKS or LVM. A built-in disk that holds
  `/`, `/boot`, `/usr`, swap or the like is never offered, and neither is
  one with anything else mounted (other than where the desktop mounts a
  card by itself, `/media/<user>/...`), or used by LVM, RAID or a ZFS
  pool. Choosing one asks again, naming the disk. On Windows and macOS
  the switch does not exist: the system's own disks stay hidden as before.
- The review page says exactly what will be erased, and writing needs a
  second confirmation. Only the drive shown there is written: just before
  the write its size, model, serial number and connection are compared
  again (`src/shared/drive-id.ts`), because a system gives the name of a
  drive that was taken out to the next one.
- Every write is read back and its SHA-256 compared with the release's
  `extract_sha256`, or for a custom image file with the SHA-256 of the
  file's own decompressed data.
- A Maskrom write names the storage (eMMC or SPI NOR) and fails before
  writing anything if the board does not switch to it or the image does not
  fit. Only a board with the USB ID of the chosen board's chip is touched,
  and it is asked again just before the first write.
- An `update.img` (`src/maskrom/rkfw.ts`, from Maskrom Studio) is read
  before anything is written: refused unless its header and its loader are
  for RK3576, unless every partition image fits the place its parameter.txt
  gives it, and when the MD5 the packer appended does not match. One
  over 4 GiB is refused when it does not say clearly where its parts are.
  Then `gpt` writes its partition table from parameter.txt, `wl` each
  partition at its sector, and last the boot loader at sector 64. The app
  makes that block itself (`src/maskrom/loader-block.ts`) and checks it as
  the boot ROM does before anything is written: rkdeveloptool's `ul` leaves
  a part out on the RK3576, and the board does not start. Everything written
  in the first 32 MiB is read back and compared; past that only samples
  are, and a sample that differs is reported, not counted as a failure,
  because RK3576 loaders return filler for reads there. Not yet tried on a
  board.

## Building

Needs Node.js 22.

```sh
npm ci
npm run writer              # the SD/USB writer: Node.js packed with pkg; on macOS a C helper (needs cc)
sh scripts/build-wasm.sh    # needs emsdk 3.1.48; or take the CI artifact
npm run build
npm start                   # or: npx electron . --dev-sample
node scripts/build-web.mjs  # the web version, into web-dist/ (?sample=1 shows the sample catalog)
ROXORA_DOWNLOAD_PROXY=https://... node scripts/build-web.mjs   # the same, downloading through the proxy
```

`--dev-sample` shows the sample catalog from the release contract. Those
entries are marked as samples and cannot be written.

## Tests

```sh
npm test                                   # catalog, targets, local image files, saving as a file, SPI file checks, Maskrom through the WASM, download proxy
node scripts/electron-maskrom-e2e.mjs      # Maskrom path inside Electron
node scripts/electron-maskrom-off-e2e.mjs  # Maskrom writes off on Windows, desktop and web (needs both builds)
node test/e2e/sd-loop.mjs                  # SD write to a loop device (Linux, sudo)
node test/e2e/sd-ramdisk-mac.mjs           # SD write through authopen to a RAM disk (macOS, sudo; changes the authorization database, meant for CI)
node --test test/webflash/*.test.js        # modules copied from edk2-webflash
node scripts/shots.mjs dev/shots           # screenshots, light and dark
node scripts/web-shots.mjs dev/web-shots   # the web version, served under /imager/
python3 scripts/check-docs                 # the Markdown docs: links, paths in backticks, no em or en dashes
```

The Maskrom tests use a pretend board (`test/fake-rockchip.ts`) that speaks
enough of the Rockusb protocol for the commands the app sends. Real boards
are tested by hand: [docs/hardware-test.md](docs/hardware-test.md).

## License

GPL-2.0. rkdeveloptool is GPL-2.0-or-later, libusb LGPL-2.1, etcher-sdk
Apache-2.0. Rockchip's loader is not part of this repository or of the
packages; it is downloaded from rkbin when it is first needed.
