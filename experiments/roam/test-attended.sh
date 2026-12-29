#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
umask 077
: "${ROAM_MODULES:?Set ROAM_MODULES to the absolute stock 1.12.0 node_modules path}"
[[ "$ROAM_MODULES" = /* && -d "$ROAM_MODULES/@earendil-works/pi-roam" ]]
scratch=$(mktemp -d /tmp/m8.XXXXXX)
trap 'rm -rf -- "$scratch"' EXIT
cp -R experiments/roam/{attended,attended.test.mjs,fence-fixture,mesh-plugin} "$scratch/"
ln -s "$ROAM_MODULES" "$scratch/node_modules"
mkdir "$scratch/home" "$scratch/tmp"
echo '{"type":"module"}' >"$scratch/package.json"
cd "$scratch"
run=(env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH")
if [[ ${1:-} == --browser ]];then
  : "${CHROMIUM_BIN:?Absolute path to Chromium headless shell}"
  "${run[@]}" CHROMIUM_BIN="$CHROMIUM_BIN" PI_ROAM_BROWSER_TESTS=1 node --import @earendil-works/pi-roam/v1/testing/register --test --test-name-pattern='ADR 0094 bound restart accept' attended.test.mjs
else
  "${run[@]}" node --test attended.test.mjs
fi
