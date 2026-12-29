#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Disposable stock server only. Never pass an existing data directory.
set -euo pipefail
umask 077
: "${ROAM_MODULES:?Absolute path to Roam 1.12.0 dependencies}"
if [[ ${1:-} != --server-only ]]; then : "${CHROMIUM_BIN:?Absolute path to headless Chromium}"; fi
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
if [[ ${1:-} == --server-only ]]; then
  cd "$scratch"
  env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" MESH_READING_SERVER_ONLY=1 \
    node --test reading.test.mjs
  exit
fi
if [[ ${1:-} == --navigation ]]; then
  repo=$PWD
  intercom=${INTERCOM_MODULES:-$HOME/.pi/agent/npm/node_modules}
  node experiments/roam/package-plugin.mjs "$scratch/plugin"
  cp -R experiments/roam/{reading-nav,live-m6.test.mjs,manual-terminal.mjs} "$scratch/"
  mkdir "$scratch/mesh-plugin"
  cp "$scratch/plugin/"{plugin,contract}.ts "$scratch/mesh-plugin/"
  node_modules/.bin/tsc --jsx react-jsx --noEmit --target es2022 --module nodenext --strict \
    --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals \
    --allowImportingTsExtensions --skipLibCheck --types node "$scratch/reading-nav/"*.ts*
  cd "$scratch"
  env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" CHROMIUM_BIN="$CHROMIUM_BIN" PI_ROAM_BROWSER_TESTS=1 \
    M6_AGENT_MODULE="$repo/packages/agent/dist/index.js" M6_PLUGIN_ROOT="$scratch/plugin" MESH_READING_NAV=1 \
    M6_BROKER_ENTRY="$intercom/pi-intercom/broker/broker.ts" M6_TSX_LOADER="$intercom/tsx/dist/loader.mjs" \
    node --import @earendil-works/pi-roam/v1/testing/register --test --test-name-pattern='ADR 0101' live-m6.test.mjs
  exit
fi
cd "$scratch"
env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" CHROMIUM_BIN="$CHROMIUM_BIN" PI_ROAM_BROWSER_TESTS=1 \
  node --import @earendil-works/pi-roam/v1/testing/register --test reading.test.mjs
