#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Disposable stock server only. Never pass an existing data directory.
set -euo pipefail
umask 077
: "${ROAM_MODULES:?Absolute path to Roam 1.12.0 dependencies}" "${CHROMIUM_BIN:?Absolute path to headless Chromium}"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/reading.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/home" "$scratch/tmp" "$scratch/view"
ln -s "$ROAM_MODULES" "$scratch/node_modules"
cp -R experiments/roam/{reading,reading.test.mjs} "$scratch/"
cp "$scratch/reading/"{web.tsx,contract.ts,worker.ts,project.ts} "$scratch/view/"
echo '{"type":"module"}' >"$scratch/package.json"
echo '{"name":"mesh.reading","version":"0.0.1","title":"Saved text","description":"Disposable private snapshot"}' >"$scratch/view/plugin.json"
echo '{"name":"mesh.reading","version":"0.0.1","type":"module","peerDependencies":{"@earendil-works/pi-roam":"1.12.0"}}' >"$scratch/view/package.json"
node_modules/.bin/tsc --jsx react-jsx --noEmit --target es2022 --module nodenext --strict \
  --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals \
  --allowImportingTsExtensions --skipLibCheck --types node "$scratch/reading/"*.ts*
cd "$scratch"
env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" CHROMIUM_BIN="$CHROMIUM_BIN" PI_ROAM_BROWSER_TESTS=1 \
  node --import @earendil-works/pi-roam/v1/testing/register --test reading.test.mjs
