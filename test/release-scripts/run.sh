#!/bin/bash
# The scripts of a release without GitHub: publishing in two steps, what gets
# run again, when the macOS job runs, and install.sh on a Mac whose newest
# release has no DMG yet. Needs python3 and jq.
#   bash test/release-scripts/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
here="$PWD/test/release-scripts"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GITHUB_REPOSITORY=o/r FAKE="$work/fake"
real_path=$PATH
export PATH="$here:$PATH"
bad=0
ok() { echo "PASS: $1"; }
no() { echo "FAIL: $1"; bad=1; }
is() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1: got '$2', wanted '$3'"; fi; }
fails() { local what="$1"; shift; if "$@" > "$work/out" 2>&1; then no "$what"; else ok "$what"; fi; }

echo "== packaging/publish-release.sh"
v=$(awk '/^## [0-9]/ { print $2; exit }' CHANGELOG.md)
first() {
  rm -rf "$work/first"; mkdir "$work/first"
  for n in "roxora-imager-$v-windows-x64-setup.exe" "roxora-imager-$v-windows-arm64-setup.exe" \
    "roxora-imager-$v-windows-x64.zip" "roxora-imager-$v-windows-arm64.zip" \
    "roxora-imager-$v-linux-x86_64.AppImage" "roxora-imager-$v-linux-arm64.AppImage" \
    "roxora-imager_${v}_amd64.deb" "roxora-imager_${v}_arm64.deb" \
    "roxora-imager-$v-1.x86_64.rpm" "roxora-imager-$v-1.aarch64.rpm"; do echo "$1 $n" > "$work/first/$n"; done
}
mkdir "$work/mac"
for c in arm64 x86_64; do echo "dmg $c" > "$work/mac/roxora-imager-$v-macos-$c.dmg"; done
publish() { sh packaging/publish-release.sh "$@"; }
sums() { (cd "$FAKE/release/files" && sha256sum -c --quiet SHA256SUMS && wc -l < SHA256SUMS); }
reset() { rm -rf "$FAKE"; mkdir "$FAKE"; }

reset; first a
fails "macOS files without a release are refused" publish macos "v$v" "$work/mac"
rm "$work/first/roxora-imager_${v}_arm64.deb"
fails "a missing file publishes nothing" publish first "v$v" "$work/first"
first a; cp "$work"/mac/*arm64.dmg "$work/first/"
fails "a file of the other step is refused" publish first "v$v" "$work/first"
if [ -d "$FAKE/release" ]; then no "nothing was published by the refused steps"; else ok "nothing was published by the refused steps"; fi
first a; publish first "v$v" "$work/first" > "$work/out"
is "Linux and Windows: ten files, all in SHA256SUMS" "$(sums)" 10
is "a normal release" "$(cat "$FAKE/release/pre")" False
is "the notes say the macOS files follow" "$(grep -c 'macOS files are still being built' "$FAKE/release/notes")" 1
publish macos "v$v" "$work/mac" > "$work/out"
is "with the DMGs: twelve files, all in SHA256SUMS" "$(sums)" 12
is "the line about the macOS files is gone" "$(grep -c 'macOS files are still being built' "$FAKE/release/notes" || true)" 0
first b; publish first "v$v" "$work/first" > "$work/out"
is "the first step again keeps the DMGs' lines" "$(sums)" 12
publish macos "v$v" "$work/mac" > "$work/out"
is "the second step again changes nothing" "$(sums)" 12
touch "$FAKE/down"; cp "$FAKE/release/files/SHA256SUMS" "$work/before"
fails "GitHub not answering stops the step" publish macos "v$v" "$work/mac"
cmp -s "$work/before" "$FAKE/release/files/SHA256SUMS" && ok "and SHA256SUMS stays"

echo "== scripts/retry-run.sh"
none='The job was not acquired by Runner of type hosted even after multiple attempts'
evict='Canceling since a higher priority waiting request for macos-intel exists'
# retry BRANCH SHA ATTEMPT RUN-CONCLUSION JOB-CONCLUSION ANNOTATION
retry() {
  reset
  jq -n --arg b "$1" --arg s "$2" --argjson a "$3" --arg c "$4" --arg j "$5" \
    '{attempt: $a, conclusion: $c, headBranch: $b, headSha: $s, jobs: [{conclusion: "success"}, {conclusion: $j}]}' > "$FAKE/run.json"
  echo "$6" > "$FAKE/run.txt"
  sh scripts/retry-run.sh 1 > "$work/out"
  if grep -q '^run rerun 1 --failed' "$FAKE/log"; then echo again; else echo left; fi
}
is "a failed job of main, attempt 1" "$(retry main newest 1 failure failure '')" again
is "a failed job of main, attempt 3" "$(retry main newest 3 failure failure '')" left
is "a failed job of a tag, attempt 3, and no runner" "$(retry v1.0.0 x 3 failure failure "$none")" left
is "a tag without a macOS runner, attempt 12" "$(retry v1.0.0 x 12 failure cancelled "$none")" again
is "a tag without a macOS runner, attempt 20" "$(retry v1.0.0 x 20 failure cancelled "$none")" left
is "main without a macOS runner, attempt 3" "$(retry main newest 3 failure cancelled "$none")" left
is "main's job evicted by a tag, attempt 4" "$(retry main newest 4 cancelled cancelled "$evict")" again
is "a tag evicted by another tag" "$(retry v1.0.0 x 1 cancelled cancelled "$evict")" left
is "main, but not its newest commit" "$(retry main old 1 failure failure '')" left
is "cancelled by a person" "$(retry main newest 1 cancelled cancelled 'The run was canceled by @someone.')" left

echo "== scripts/mac-files.sh"
is "the disk helper" "$(printf 'README.md\nsrc/helper/macos/rawdisk.c\n' | sh scripts/mac-files.sh)" true
is "the cask script" "$(echo scripts/bump-cask.mjs | sh scripts/mac-files.sh)" true
is "its test" "$(echo test/e2e/sd-ramdisk-mac.mjs | sh scripts/mac-files.sh)" true
is "a page and the changelog" "$(printf 'src/renderer/App.tsx\nCHANGELOG.md\n' | sh scripts/mac-files.sh)" false
is "nothing" "$(printf '' | sh scripts/mac-files.sh)" false

echo "== install.sh on a Mac"
mkdir "$work/bin"
cat > "$work/bin/uname" <<'U'
#!/bin/sh
case "$1" in -s) echo Darwin ;; *) echo arm64 ;; esac
U
# Serves the made-up release lists, and stops at the download after noting it.
cat > "$work/bin/curl" <<'C'
#!/bin/sh
out= url=
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; -H) shift ;; http*) url=$1 ;; esac; shift; done
case "$url" in
  */releases/latest) cp "$FAKE/latest.json" "$out" ;;
  */releases\?*) cp "$FAKE/list.json" "$out" ;;
  *) echo "$url" > "$FAKE/download"; exit 1 ;;
esac
C
chmod +x "$work"/bin/*
python3 - "$work" <<'P'
import json, sys
def rel(tag, files, pre=False):
    return {'tag_name': tag, 'name': tag, 'draft': False, 'prerelease': pre, 'assets': [
        {'name': f, 'digest': 'sha256:' + 'a' * 64, 'browser_download_url': f'https://x/{tag}/{f}'} for f in files]}
dmg = lambda v: [f'roxora-imager-{v}-macos-{c}.dmg' for c in ('arm64', 'x86_64')]
new, beta, old = rel('v2.0.0', ['a-linux-arm64.AppImage']), rel('v1.9.0-beta.1', dmg('1.9.0-beta.1'), True), rel('v1.8.0', dmg('1.8.0'))
for name, data in (('half', [new, beta, old]), ('whole', [rel('v2.0.0', dmg('2.0.0')), beta, old]), ('none', [new])):
    json.dump(data[0], open(f'{sys.argv[1]}/{name}-latest.json', 'w'))
    json.dump(data, open(f'{sys.argv[1]}/{name}-list.json', 'w'))
P
mac() {
  reset; cp "$work/$1-latest.json" "$FAKE/latest.json"; cp "$work/$1-list.json" "$FAKE/list.json"
  PATH="$work/bin:$real_path" BETA="${2:-}" sh install.sh > "$work/out" 2>&1 || true
  cat "$FAKE/download" 2>/dev/null || echo nothing
}
is "the newest release has its DMG" "$(mac whole)" https://x/v2.0.0/roxora-imager-2.0.0-macos-arm64.dmg
is "not yet: the normal release before it, not a beta" "$(mac half)" https://x/v1.8.0/roxora-imager-1.8.0-macos-arm64.dmg
is "not yet, betas asked for: the newest beta" "$(mac half 1)" https://x/v1.9.0-beta.1/roxora-imager-1.9.0-beta.1-macos-arm64.dmg
is "no DMG anywhere" "$(mac none)" nothing

[ "$bad" = 0 ] && echo "all passed"
exit "$bad"
