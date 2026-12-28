#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Run from a built checkout, linking existing stock dependencies without installing.
set -euo pipefail
umask 077
: "${ROAM_MODULES:?Absolute path to stock Roam 1.12.0 node_modules}"
[[ "$ROAM_MODULES" = /* && -d "$ROAM_MODULES/@earendil-works/pi-roam" ]]
scratch=$(mktemp -d "${TMPDIR:-/tmp}/m7-continuity.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/home" "$scratch/tmp"
ln -s "$ROAM_MODULES" "$scratch/node_modules"
cp experiments/roam/continuity.test.mjs "$scratch/"
env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" \
  node experiments/roam/package-plugin.mjs "$scratch/packaged"
cd "$scratch"
env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" \
  node --test continuity.test.mjs
