# Installing Roxora Imager

Get the package for your system from the
[releases](https://github.com/roxora-os/imager/releases), or on macOS and
Linux run:

```sh
curl -fsSL https://raw.githubusercontent.com/roxora-os/imager/main/install.sh | sh
```

The script picks the package for the system and checks the download against
the SHA-256 GitHub publishes for it. It installs the newest normal release.
To get the newest beta version instead (a pre-release on GitHub, such as
0.1.5-beta.1), run it with `BETA=1`:

```sh
curl -fsSL https://raw.githubusercontent.com/roxora-os/imager/main/install.sh | BETA=1 sh
```

While no normal release exists yet, the script installs the newest beta and
says so.

The packages do not include Rockchip's Maskrom loader. The first Maskrom
write downloads its pieces from Rockchip's rkbin repository
(raw.githubusercontent.com), checks them against pinned SHA-256 sums and keeps
the loader in the app's user data folder (`loaders/`), so that first write
needs an internet connection.

The packages are not signed with a paid certificate, so each system warns
the first time.

## Windows

1. Run `roxora-imager-<version>-windows-x64-setup.exe`, or on a Windows
   on Arm computer `roxora-imager-<version>-windows-arm64-setup.exe` (a
   native arm64 build; the x64 one also runs there, emulated).
2. Windows SmartScreen says "Windows protected your PC". Click
   **More info**, then **Run anyway**.

The zip holds the same app without an installer.

Writing a board's storage over USB (Maskrom) is not supported on Windows for
now, in the app and in the web version: use Linux or macOS for that. SD
cards, USB drives and saving an image as a file work on Windows.

If you replaced the board's driver with Zadig for an earlier version of this
app and want Rockchip's driver back (for RKDevTool):

1. Connect the board in Maskrom mode.
2. In Device Manager, right-click the board's device, choose **Uninstall
   device** and tick the box that also deletes the driver.
3. Run Rockchip's DriverAssistant and install the driver, then reconnect
   the board.

## macOS

Open the DMG and drag Roxora Imager to Applications. On first launch macOS
may say the app cannot be opened, because it is not notarized:

- macOS 15 and later: open the app once, click Done, then System Settings,
  Privacy and Security, **Open Anyway**.
- macOS 14 and earlier: right-click the app in Applications, choose Open.

macOS needs no driver for Maskrom writing.

Writing an SD card or USB drive asks for an administrator's password (or
Touch ID) once per write, in the dialog of macOS itself. The dialog carries
the sentence "Roxora Imager will erase ... and write the image to it." with
the name of the drive. The right you grant is for that one drive
(`sys.openfile.readwrite./dev/rdiskN`): Apple's `/usr/libexec/authopen`
opens it, and no part of Roxora Imager runs as root. Full Disk Access is not
needed, and the app does not ask for it. If macOS offers to initialise or
eject the drive when the write is done, choose Ignore or Eject.

## Linux

- `.deb` (Debian, Ubuntu) and `.rpm` (Fedora, openSUSE): install with the
  package manager. They install a udev rule so the board can be written in
  Maskrom mode without root.
- AppImage: make it executable and run it. For Maskrom writing add the udev
  rule once:

  ```sh
  echo 'SUBSYSTEM=="usb", ATTR{idVendor}=="2207", TAG+="uaccess"' | sudo tee /etc/udev/rules.d/70-roxora-imager.rules
  sudo udevadm control --reload-rules && sudo udevadm trigger
  ```

Writing an SD card asks for your password (pkexec), as Etcher does.

## Writing an image you downloaded

Roxora Imager downloads release images itself, but it also takes a file you
already have, for an SD card or USB drive: click **Use an image file on this
computer** on the Board or Image step, or drop the file on the window. It
takes .img files, plain or compressed with xz, gzip or bzip2.

- A file from the Roxora releases (for example
  `roxora-radxa-rock-4d-noble-edge-2026.11.3.img.xz`, under its own name) is
  recognised: the app compares its SHA-256 with the release, shows the board
  and Ubuntu version, and reads the drive back against the release after
  writing. If the file differs from the release it is refused; download it
  again.
- Any other file is written as it is. The app cannot know whether it is
  good, and says that it is not a Roxora release image. After writing, the
  drive is read back and compared with the file.

For a board's SPI NOR flash (Maskrom) use the release's SPI bootloader. A
file from this computer is accepted there only if it can be a bootloader:
not larger than the SPI flash, and not a disk image.

Before anything is written to the SPI NOR flash, the desktop app checks that
the storage the board reports is SPI NOR sized (never an eMMC or a UFS
module), then copies the whole flash to a folder of its own under the app's
data folder, `spi-backups/<board>-<time>/spi-nor-before.bin`, with a
`backup.txt` that gives its SHA-256. The run page shows the folder. To put
the old contents back, write `spi-nor-before.bin` to the SPI NOR flash as
**A file on this computer**. Clear cache leaves these copies alone. The web
version keeps no copy.

## Updates

The app asks GitHub for the list of Roxora Imager releases when it starts,
at most once a day. When a newer version is out, a notice above the steps
names it, with the first line of its release notes, a link to the notes and
an **Update** button. Closing the notice hides that version; Settings still
offers it. No notice appears while a write is running. In Settings:

- **Check for a new version once a day** turns the check off or on.
- **Release tier** chooses what is offered. **Stable** (the default): the
  newest normal release. **Prerelease**: the newest version, betas (GitHub
  pre-releases) included. **CI**: the rolling release tagged `ci`, which the
  Release workflow replaces on every successful build of main; it is
  untested, and offered when it was built from another commit than the
  copy you run. If the version you run is itself a beta and no newer normal
  release exists, Stable says so and offers nothing. Settings from before
  the tiers keep their choice: beta versions on is Prerelease.
- **Check now** asks at once and answers in words: the new version, "You
  have the newest version", or that GitHub could not be reached.

Nothing is downloaded or installed until you press Update and then
**Download and install**. Every download is compared with the SHA-256 that
GitHub lists for the file; a file without one, or with a different one, is
deleted and not installed. The download shows its progress and can be
cancelled. What happens then depends on how the app was installed:

| Installed as | Update |
| --- | --- |
| macOS, Homebrew cask | The app runs Homebrew for you, as your user: `brew update`, then `brew upgrade --cask roxora-imager`. Its output is in the dialog. Then **Restart now**. If Homebrew is not found or fails, the dialog shows its error and the command to copy. Homebrew only has a new version once its tap lists it, which can be a little after the release. |
| macOS, DMG or install.sh | The DMG for this Mac's CPU goes to the Downloads folder, is mounted out of sight, and its app is copied in place of the running one (into `~/Applications` if the app's folder cannot be written). Then **Restart now**. The old app is kept until the new one is in place. If that is not possible the DMG is opened and you drag the app yourself. |
| Windows, installer | The setup program for this computer's CPU is downloaded and started, and Roxora Imager closes so that it can be replaced. On a Windows on Arm computer that is the arm64 one, also when the x64 build was installed. |
| Linux, AppImage | The new AppImage is downloaded into the same folder and put in place of the old file in one step. Restart the app. |
| Linux, .deb or .rpm | The package is downloaded and installed with apt-get, dnf or zypper through pkexec, which asks for your password. If that is not possible the app shows the command to run in a terminal. Restart the app. |
| Linux, .deb from an apt repository (Roxora's desktop images) | Not updated by the app: the system's software updates bring the new version once the repository has it (Roxora's within an hour of the release). The notice still says the version is out, and the dialog shows `sudo apt update && sudo apt install --only-upgrade roxora-imager` to update at once. The app tells this from a .deb installed by hand by `apt-cache policy roxora-imager`, which names the repository. |
| Windows zip, an unpacked folder | Not updated by the app: the notice links to the release page. |

The files an update downloads do not stay behind. The DMG is deleted from
the Downloads folder once its app is in place (it stays when you have to
drag the app yourself). The installer, .deb or .rpm is downloaded into a
`roxora-imager-update-*` folder in the temp folder, and the app removes
those folders, and any empty `roxora-imager-dmg-*` mount point, the next
time it starts, when the installer or package manager has finished with
them.

The web version is always the newest and has no update function.
