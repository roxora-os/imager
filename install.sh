#!/bin/sh
# Install the latest Roxora Imager:
#   curl -fsSL https://raw.githubusercontent.com/roxora-os/imager/main/install.sh | sh
#
# Adapted from gahingwoo/RKDevelopTool-GUI's install.sh. It picks the
# package for the system:
# - macOS: the .app goes to /Applications (~/Applications if that isn't
#   writable). Files curl downloads are not quarantined, so the first launch
#   is not blocked by Gatekeeper the way a DMG opened from a browser is.
# - Debian/Ubuntu (apt) and Fedora/openSUSE (dnf/zypper): the .deb or .rpm,
#   installed with sudo; it brings the udev rule for Maskrom writing.
# - Any other Linux, or without sudo: the AppImage, in ~/.local/bin with a
#   launcher menu entry.
#
# It installs the newest normal release. BETA=1 takes the newest version
# including betas (pre-releases on GitHub):
#   curl -fsSL .../install.sh | BETA=1 sh
# While there is no normal release yet, the newest beta is installed and the
# script says so.
#
# The download is checked against the SHA-256 digest GitHub publishes for
# the release asset. PACKAGE=appimage|deb|rpm overrides the choice on Linux;
# INSTALL_DIR overrides where the .app or AppImage goes.
set -eu

REPO="roxora-os/imager"
# releases/latest is the newest normal release (GitHub leaves pre-releases
# and drafts out of it); the list has the betas too, newest first.
API="https://api.github.com/repos/$REPO/releases"

say() { printf '%s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || die "curl is needed"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

os=$(uname -s)
arch=$(uname -m)
case "$arch" in
  x86_64|amd64) arch=x86_64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) die "no package for $os $arch; see https://github.com/$REPO/releases" ;;
esac

# Root commands: directly as root, through sudo otherwise.
if [ "$(id -u)" = 0 ]; then as_root=""; elif command -v sudo >/dev/null; then as_root="sudo"; else as_root="none"; fi

kind=${PACKAGE:-}
if [ "$os" = Darwin ]; then
  kind=dmg
elif [ "$os" = Linux ] && [ -z "$kind" ]; then
  if [ "$as_root" != none ] && command -v apt-get >/dev/null; then kind=deb
  elif [ "$as_root" != none ] && { command -v dnf >/dev/null || command -v zypper >/dev/null; }; then kind=rpm
  else kind=appimage; fi
elif [ "$os" != Linux ]; then
  die "no package for $os; see https://github.com/$REPO/releases"
fi
case "$kind/$arch" in
  dmg/arm64)         pattern='-macos-arm64\.dmg$' ;;
  dmg/x86_64)        pattern='-macos-x86_64\.dmg$' ;;
  appimage/x86_64)   pattern='-linux-x86_64\.AppImage$' ;;
  appimage/arm64)    pattern='-linux-arm64\.AppImage$' ;;
  deb/x86_64)        pattern='_amd64\.deb$' ;;
  deb/arm64)         pattern='_arm64\.deb$' ;;
  rpm/x86_64)        pattern='\.x86_64\.rpm$' ;;
  rpm/arm64)         pattern='\.aarch64\.rpm$' ;;
  *) die "unknown PACKAGE=$kind (use appimage, deb or rpm)" ;;
esac

fetch() { curl -fsSL -H "Accept: application/vnd.github+json" "$1" -o "$tmp/release.json" 2>/dev/null; }
beta=${BETA:-}
say "Looking up the newest release..."
if [ -z "$beta" ] && ! fetch "$API/latest"; then
  say "There is no normal release yet: taking the newest beta version."
  beta=fallback
fi
if [ -n "$beta" ]; then
  fetch "$API?per_page=10" || die "couldn't reach GitHub, or there is no release yet"
fi

# One field per line. In GitHub's JSON each release starts its own fields
# with "tag_name"; keep those of the first release that is not a draft
# and not the rolling "ci" release (an untested build of main, which the
# app offers only to those who chose the CI tier in Settings).
# Within it, an asset's digest and download URL follow its name.
split() { tr ',{}' '\n\n\n' < "$tmp/release.json" | sed 's/^ *//' > "$tmp/fields.all"; }
split
pick=$(awk '/^"tag_name":/ {n++; ci = ($0 ~ /^"tag_name": *"ci"/)} /^"draft": *false/ && n && !ci {print n; exit}' "$tmp/fields.all")
[ -n "$pick" ] || die "found no release on GitHub"
# A new release has its Linux and Windows files first; the DMGs are added when
# they are built. Until then a Mac gets the newest release that has one.
if [ "$kind" = dmg ]; then
  newest_dmg() {
    awk -v beta="$beta" -v a="$arch" '/^"tag_name":/ {n++; ok = ($0 !~ /^"tag_name": *"ci"/)}
      /^"draft": *true/ || (/^"prerelease": *true/ && beta == "") {ok = 0}
      n && ok && $0 ~ ("^\"name\": *\".*-macos-" a "[.]dmg\"") {print n; exit}' "$tmp/fields.all"
  }
  dmg=$(newest_dmg)
  if [ -z "$dmg" ] && fetch "$API?per_page=20"; then
    split
    dmg=$(newest_dmg)
    if [ -n "$dmg" ]; then say "The newest release has no macOS file yet: taking the one before it."; fi
  fi
  [ -n "$dmg" ] || die "no release has a macOS file yet; see https://github.com/$REPO/releases"
  pick=$dmg
fi
awk -v p="$pick" '/^"tag_name":/ {n++} n == p' "$tmp/fields.all" > "$tmp/fields"
tag=$(sed -n 's/^"tag_name": *"\([^"]*\)".*/\1/p' "$tmp/fields" | head -1)
name=$(sed -n 's/^"name": *"\([^"]*\)".*/\1/p' "$tmp/fields" | grep -E -e "$pattern" | head -1)
[ -n "$name" ] || die "release $tag has no package for $os $arch"
if grep -q '^"prerelease": *true' "$tmp/fields"; then say "$tag is a beta version (a pre-release)."; fi
digest=$(awk -v n="\"name\": \"$name\"" '$0 == n {hit=1} hit && /^"digest":/ {print; exit}' "$tmp/fields" \
  | sed 's/.*"sha256:\([0-9a-f]*\)".*/\1/')
url=$(awk -v n="\"name\": \"$name\"" '$0 == n {hit=1} hit && /^"browser_download_url":/ {print; exit}' "$tmp/fields" \
  | sed 's/^"browser_download_url": *"\([^"]*\)".*/\1/')
[ -n "$url" ] || die "couldn't find the download link for $name"
[ "${#digest}" -eq 64 ] || die "release $tag publishes no checksum for $name"

say "Downloading $name ($tag)..."
curl -fL --progress-bar "$url" -o "$tmp/$name" || die "download failed"
if command -v sha256sum >/dev/null; then
  got=$(sha256sum "$tmp/$name" | cut -d' ' -f1)
else
  got=$(shasum -a 256 "$tmp/$name" | cut -d' ' -f1)
fi
[ "$got" = "$digest" ] || die "checksum mismatch: the download isn't the published file"
say "Checksum OK."

if [ "$os" = Darwin ]; then
  dest=${INSTALL_DIR:-/Applications}
  if [ ! -w "$dest" ]; then
    dest="$HOME/Applications"
    mkdir -p "$dest"
  fi
  mnt="$tmp/mnt"
  mkdir "$mnt"
  hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$mnt" "$tmp/$name" >/dev/null
  app=$(cd "$mnt" && ls -d *.app | head -1)
  rm -rf "${dest:?}/$app"
  ditto "$mnt/$app" "$dest/$app"
  hdiutil detach -quiet "$mnt"
  xattr -dr com.apple.quarantine "$dest/$app" 2>/dev/null || true
  say "Installed $dest/$app"
  [ -n "${NO_LAUNCH:-}" ] || open "$dest/$app"
elif [ "$kind" = deb ] || [ "$kind" = rpm ]; then
  [ "$as_root" != none ] || die "installing a .$kind needs root or sudo (PACKAGE=appimage needs neither)"
  say "Installing with the package manager (it may ask for your password)..."
  if [ "$kind" = deb ]; then
    $as_root apt-get install -y "$tmp/$name"
  elif command -v dnf >/dev/null; then
    $as_root dnf install -y "$tmp/$name"
  else
    $as_root zypper --non-interactive install --allow-unsigned-rpm "$tmp/$name"
  fi
  say "Installed. Start it from your applications menu or run: roxora-imager"
else
  dest=${INSTALL_DIR:-$HOME/.local/bin}
  mkdir -p "$dest"
  install -m 755 "$tmp/$name" "$dest/roxora-imager.AppImage"
  apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  mkdir -p "$apps"
  cat > "$apps/roxora-imager.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Roxora Imager
Comment=Write Roxora images to SD cards, USB drives and board storage
Exec=$dest/roxora-imager.AppImage
Categories=Utility;
Terminal=false
DESKTOP
  say "Installed $dest/roxora-imager.AppImage (also in your applications menu)."
  say "For Maskrom writing without root, add the udev rule the app shows on its Destination page."
  command -v fusermount >/dev/null 2>&1 || say "Note: AppImages need FUSE 2 (e.g. sudo apt install libfuse2)."
fi
