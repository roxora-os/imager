#!/bin/bash
# The macOS app and DMG for one CPU, on a Mac of either CPU (release.yml).
#   packaging/build-macos.sh arm64|x86_64
# Before it: npm ci, npm run writer, build and icons, create-dmg installed.
# Everything but starting the app works for the other CPU too: the disk helper
# is one file for both, Electron is downloaded for the target, the native
# addons are built for it, and codesign, notarytool and hdiutil do not care.
set -euo pipefail
arch="$1"
case "$arch" in
  arm64)  eb=arm64; out=dist/mac-arm64 ;;
  x86_64) eb=x64; out=dist/mac ;;
  *) echo "usage: $0 arm64|x86_64" >&2; exit 2 ;;
esac
app="$out/Roxora Imager.app"
version=$(node -p "require('./package.json').version")
dmg="dist/roxora-imager-$version-macos-$arch.dmg"

# native-for-target.mjs deletes the other CPU's addons: each build starts from
# what npm ci installed (cp -c: an APFS clone, no space, no time).
echo "::group::Native addons for $arch"
clean="${RUNNER_TEMP:-/tmp}/node_modules.clean"
[ -d "$clean" ] || cp -Rc node_modules "$clean"
rm -rf node_modules
cp -Rc "$clean" node_modules
node scripts/native-for-target.mjs "$eb"
echo "::endgroup::"

echo "::group::Electron app for $arch"
npx electron-builder --mac dir "--$eb" --publish never
built=$(ls -d "$out"/*.app | head -1)
[ "$built" = "$app" ] || mv "$built" "$app"
echo "::endgroup::"

echo "::group::Sign and check $arch"
# Developer ID and hardened runtime when the signing secrets are set, ad hoc otherwise.
bash packaging/macos-sign.sh app "$app"
for f in "$app/Contents/MacOS/"* "$app/Contents/Frameworks/Electron Framework.framework/Electron Framework"; do
  file "$f"
  lipo "$f" -verify_arch "$arch" || { echo "FAIL: not $arch: $f"; exit 1; }
done
node scripts/check-package.mjs "$app/Contents/Resources" "$eb"
icon=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "$app/Contents/Info.plist")
cmp build-res/icon.icns "$app/Contents/Resources/$icon"
echo "OK: the bundle's icon is the design .icns"
echo "::endgroup::"

echo "::group::DMG for $arch"
bash packaging/make-dmg.sh "$app" "$dmg"
bash packaging/macos-sign.sh dmg "$dmg"
echo "::endgroup::"

# An Intel Mac cannot start an arm64 app; release.yml's macos-arm64 job does.
if [ "$arch" = "$(uname -m)" ] || [ "$(uname -m)" = arm64 ]; then
  bash packaging/smoke-macos.sh "$app"
else
  echo "::notice::The $arch app was not started here ($(uname -m))"
fi
