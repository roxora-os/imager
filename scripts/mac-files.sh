#!/bin/sh
# Does ci.yml's macOS job need to run? Reads changed file names, prints true or
# false. The list is what that job tests: the disk helper and its way of
# writing, the update from a DMG, the casks.
#   git diff --name-only origin/main...HEAD | scripts/mac-files.sh
if grep -qE '^(src/helper/macos/|src/main/(mac-|update-mac|local-image|image-source|elevate|drive-ids)|src/shared/(targets|drive-id)|src/woa/pieces|scripts/(build-writer|bump-cask)|packaging/homebrew/|test/e2e/[^/]*mac[^/]*$|package-lock\.json$)'; then
  echo true
else
  echo false
fi
