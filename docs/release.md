# Releasing

## A version

1. Set the version in package.json and add its section to CHANGELOG.md.
2. Tag `vX.Y.Z` (a release) or `vX.Y.Z-beta.N` (a pre-release) and push the
   tag. The Release workflow checks that the tag matches package.json and
   publishes in two steps, both with `packaging/publish-release.sh`:
   - `release`: as soon as Linux and Windows are built, all ten files with the
     notes from CHANGELOG.md and a line that the macOS files follow.
   - `release-macos`: when a macOS runner has built them, both DMGs are added,
     SHA256SUMS names all twelve files, and the line goes.

   In between, a copy from a DMG is not told about the version, and
   install.sh on a Mac takes the release before it.
3. `macos-arm64` starts the arm64 app from the DMG on Apple silicon. If it
   fails after the DMGs are out, take the arm64 DMG off the release and fix it.
4. For a release (not a pre-release) the `homebrew-tap` job then opens a
   pull request to gahingwoo/homebrew-tap with `Casks/roxora-imager.rb`
   for that tag, written by `scripts/bump-cask.mjs` with the SHA-256 of
   both DMGs. Merge it.

The job needs the repository secret `HOMEBREW_TAP_TOKEN`: a fine-grained
personal access token whose resource owner is gahingwoo, limited to the
one repository gahingwoo/homebrew-tap, with the repository permissions
**Contents: Read and write** and **Pull requests: Read and write**
(Metadata: Read-only comes with them). Create it under GitHub, Settings,
Developer settings, Personal access tokens, Fine-grained tokens, then add
it in roxora-os/imager under Settings, Secrets and variables, Actions, New
repository secret. Without it the job only says it was skipped; the cask
can be written by hand with `node scripts/bump-cask.mjs vX.Y.Z Casks` in
a clone of the tap.

## The rolling ci release

Every push to main runs the Release workflow too, and when the Linux and
Windows packages built, its `ci-release` job replaces the pre-release
tagged `ci`: named "CI build <sha> <date>", never marked latest, notes
saying it is untested, all packages plus version-less copies of the macOS
DMGs (`roxora-imager-macos-arm64.dmg`, `roxora-imager-macos-x86_64.dmg`)
for the `roxora-imager@nightly` cask, whose URL never changes
(`packaging/homebrew/roxora-imager@nightly.rb`, `node scripts/bump-cask.mjs
ci`). The app's CI tier and that cask both use it; install.sh never takes
it. A newer push to main cancels a build still running for an older one.

## macOS runners

GitHub has too few arm64 Macs (since November 2026; it expects more in January
and February 2027). A job that gets none is cancelled after about 15 minutes:
"The job was not acquired by Runner of type hosted even after multiple
attempts". So:

- One Intel job (`macos-15-intel`) builds both DMGs
  (`packaging/build-macos.sh`). To build them on Apple silicon, set the
  repository variable `MACOS_RUNNER` to `macos-15`.
- macOS jobs run one at a time per kind of runner (the concurrency groups
  `macos-intel` and `macos-arm64`). A version tag's job cancels the others,
  which run again after it. Do not push a second tag before the first one's
  DMGs are out: it would cancel them.
- CI's macOS job runs on main, and on a branch when files it tests changed
  (`scripts/mac-files.sh`). By hand: `gh workflow run ci.yml --ref BRANCH -f
  macos=true` or `false`.
- Only the DMGs, from any branch: `gh workflow run release.yml --ref BRANCH
  -f only_macos=true`.

## Retries

`retry.yml` runs the failed jobs of a Release or CI run of main or a version
tag again, with the jobs that depend on them (`scripts/retry-run.sh`):

- A job failed: up to three attempts. What fails three times needs a look.
- No macOS runner came: up to 20 attempts for a tag (about five hours), three
  for main. After that: `gh run rerun RUN --failed`, within 30 days.
- A tag took the macOS runner from main's job: again, behind the tag's.
- Cancelled by a person, or no longer main's newest commit: left alone.
