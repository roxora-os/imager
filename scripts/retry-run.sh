#!/bin/sh
# Run a failed CI or Release run's failed jobs again, or say why not (retry.yml).
#   GITHUB_REPOSITORY=owner/repo scripts/retry-run.sh RUN_ID
# - A job failed: up to three attempts; what fails three times is real.
# - Only macOS jobs that never got a runner (GitHub gives up after about 15
#   minutes): up to 20 attempts for a version tag, 3 for main.
# - A version tag took the macOS runner from main's job (the concurrency groups in
#   release.yml and ci.yml): again, behind the release.
# - Cancelled by a person: left alone.
# A run of main that is no longer main's newest commit is left alone too: its
# ci release would replace the newer one.
set -eu
id="$1"
repo="$GITHUB_REPOSITORY"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gh run view "$id" -R "$repo" --json attempt,conclusion,headBranch,headSha,jobs > "$tmp/run.json"
gh run view "$id" -R "$repo" > "$tmp/text"
get() { jq -r "$1" "$tmp/run.json"; }
attempt=$(get .attempt) conclusion=$(get .conclusion) branch=$(get .headBranch) sha=$(get .headSha)
leave() { echo "Not run again: $*"; exit 0; }

evicted=0 norunner=0
grep -q 'higher priority waiting request for macos-' "$tmp/text" && evicted=1
grep -q 'was not acquired by Runner' "$tmp/text" && norunner=1
real=$(get '[.jobs[] | select(.conclusion == "failure" or .conclusion == "timed_out")] | length')

if [ "$branch" = main ]; then
  head=$(gh api "repos/$repo/commits/main" --jq .sha)
  [ "$sha" = "$head" ] || leave "main has moved on to $head"
fi
if [ "$real" -gt 0 ]; then why="$real failed jobs" limit=3
elif [ "$evicted" = 1 ]; then
  # Two versions would take the runner from each other in turns.
  [ "$branch" = main ] || leave "another version took the macOS runner; run this one again when that is done"
  why="a version tag took the macOS runner" limit=20
elif [ "$norunner" = 1 ]; then
  why="no macOS runner came" limit=3
  [ "$branch" = main ] || limit=20
elif [ "$conclusion" = failure ]; then why="a job was cancelled or ran out of time" limit=3
else leave "cancelled by a person"; fi

[ "$attempt" -lt "$limit" ] || leave "$why, and this was attempt $attempt of $limit"
echo "$why: attempt $((attempt + 1)) of $limit"
gh run rerun "$id" --failed -R "$repo"
