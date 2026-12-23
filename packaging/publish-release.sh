#!/bin/sh
# Publish a version tag's files on its GitHub release, in two steps, so that
# Linux and Windows never wait for a macOS runner (release.yml).
#   packaging/publish-release.sh first TAG DIR   Linux and Windows: makes the release
#   packaging/publish-release.sh macos TAG DIR   adds both DMGs
# DIR holds the files of that step, all of them or nothing is published.
# SHA256SUMS always names every file of the release: the step's own files are
# summed here, the lines of files already there are kept. Either step can run
# again. Needs gh with GH_TOKEN, and GITHUB_REPOSITORY.
set -eu
step="$1" tag="$2" dir="$3"
repo="$GITHUB_REPOSITORY"
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
pending='The macOS files are still being built. They are added here when they are done.'

case "$step" in
  first) want='*-windows-x64-setup.exe *-windows-arm64-setup.exe *-windows-x64.zip *-windows-arm64.zip
    *-linux-x86_64.AppImage *-linux-arm64.AppImage *_amd64.deb *_arm64.deb *.x86_64.rpm *.aarch64.rpm' ;;
  macos) want='*-macos-arm64.dmg *-macos-x86_64.dmg' ;;
  *) echo "usage: $0 first|macos TAG DIR" >&2; exit 2 ;;
esac
miss=0
set -f
for g in $want; do
  [ "$(find "$dir" -maxdepth 1 -type f -name "$g" | wc -l)" -eq 1 ] || { echo "::error::not exactly one $g"; miss=1; }
done
# shellcheck disable=SC2086 # one word per pattern
n=$(set -- $want; echo $#)
set +f
[ "$miss" = 0 ] || exit 1
[ "$(find "$dir" -maxdepth 1 -type f | wc -l)" -eq "$n" ] || { echo "::error::files in $dir that do not belong to this step"; ls "$dir"; exit 1; }

# name<TAB>digest of every file on the release; fails when there is no release.
assets() { gh api "repos/$repo/releases/tags/$tag" --jq '.assets[] | [.name, .digest // ""] | @tsv'; }

exists=1
if ! assets > "$tmp/before" 2> "$tmp/err"; then
  # Only "not found" means there is none: anything else must not lose lines of SHA256SUMS.
  grep -q 'HTTP 404' "$tmp/err" || { cat "$tmp/err" >&2; exit 1; }
  exists=0
  : > "$tmp/before"
fi
[ "$exists" = 1 ] || [ "$step" = first ] || { echo "::error::there is no release $tag to add the macOS files to"; exit 1; }

(cd "$dir" && sha256sum -- *) > "$tmp/new"
# Lines of files that are on the release and not in this step, from GitHub's own digests.
awk -F '\t' 'NR == FNR { split($0, a, "  "); mine[a[2]] = 1; next }
  $1 != "SHA256SUMS" && !($1 in mine) {
    if ($2 !~ /^sha256:[0-9a-f]+$/) { print "no digest for " $1 > "/dev/stderr"; exit 1 }
    print substr($2, 8) "  " $1
  }' "$tmp/new" "$tmp/before" > "$tmp/kept"
mkdir "$tmp/sums"
cat "$tmp/new" "$tmp/kept" | LC_ALL=C sort -k 2 > "$tmp/sums/SHA256SUMS"
cat "$tmp/sums/SHA256SUMS"

if [ "$exists" = 0 ]; then
  sh "$here/release-notes.sh" "${tag#v}" > "$tmp/notes.md"
  printf '\n%s\n' "$pending" >> "$tmp/notes.md"
  # A draft until every file is up, then published at once. The tag decides:
  # vX.Y.Z is a normal release, which the app and install.sh offer to everyone;
  # a suffix (vX.Y.Z-beta.N) makes a pre-release, offered to those who asked.
  case "$tag" in *-*) pre=--prerelease ;; *) pre= ;; esac
  # shellcheck disable=SC2086 # nothing when it is a normal release
  gh release create "$tag" "$dir"/* "$tmp/sums/SHA256SUMS" -R "$repo" --verify-tag $pre --title "$tag" --notes-file "$tmp/notes.md"
else
  gh release upload "$tag" "$dir"/* -R "$repo" --clobber
  gh release upload "$tag" "$tmp/sums/SHA256SUMS" -R "$repo" --clobber
fi
if [ "$step" = macos ]; then
  gh release view "$tag" -R "$repo" --json body --jq .body > "$tmp/body.md"
  if grep -qF "$pending" "$tmp/body.md"; then
    grep -vF "$pending" "$tmp/body.md" > "$tmp/notes.md" || true
    gh release edit "$tag" -R "$repo" --notes-file "$tmp/notes.md"
  fi
fi

# What is on the release now is what SHA256SUMS says, no file more or less.
assets | awk -F '\t' '$1 != "SHA256SUMS" { print substr($2, 8) "  " $1 }' | LC_ALL=C sort -k 2 > "$tmp/after"
diff "$tmp/sums/SHA256SUMS" "$tmp/after" || { echo "::error::SHA256SUMS and the files of $tag differ"; exit 1; }
echo "$tag: $(wc -l < "$tmp/after") files, all in SHA256SUMS"
