#!/bin/bash
# Start a packaged macOS app: its native addons load, it unpacks an .img.xz,
# and it keeps running.
#   packaging/smoke-macos.sh "dist/mac/Roxora Imager.app"
set -euo pipefail
app="$1"
exe="$app/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
asar="$(cd "$app/Contents/Resources" && pwd)/app.asar"
log="${RUNNER_TEMP:-/tmp}/app.log"

codesign --verify --deep --strict "$app"
# The two addons the app loads on macOS: drivelist here, lzma-native in
# check-decompress.cjs. The others in the package belong to the Linux and
# Windows writer and are not built for Electron.
ELECTRON_RUN_AS_NODE=1 "$exe" -e '
  require(process.argv[1] + "/node_modules/drivelist").list().then((d) => {
    if (!d.length) throw new Error("drivelist found no drive");
    console.log(`OK: drivelist lists ${d.length} drives (${process.arch})`);
  }).catch((e) => { console.log(`FAIL: ${e.message}`); process.exit(1); });' "$asar"
command -v xz >/dev/null || brew install xz
ELECTRON_RUN_AS_NODE=1 "$exe" scripts/check-decompress.cjs "$asar"

# macOS has no timeout(1); SIGALRM after 30 s gives 142.
rc=0
ELECTRON_ENABLE_LOGGING=1 perl -e 'alarm 30; exec @ARGV' "$exe" --enable-logging > "$log" 2>&1 || rc=$?
cat "$log"
[ "$rc" = 142 ] || { echo "FAIL: exited with $rc"; exit 1; }
echo "OK: the app stayed running"
