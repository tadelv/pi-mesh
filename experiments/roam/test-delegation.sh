#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Run from a built checkout. Never put the required test plugin on a live Pi.
set -euo pipefail
umask 077
: "${ROAM_MODULES:?Absolute path to stock Roam 1.12.0 node_modules}"
[[ "$ROAM_MODULES" = /* && -d "$ROAM_MODULES/@earendil-works/pi-roam" ]]
export M7_ROOT="$PWD"
base=${TMPDIR:-/tmp}
policy=0
if [[ $# == 1 && $1 == --policy ]]; then
  # Stock policy checks the whole real source ancestry, including parents.
  base=${HOME:?}
  policy=1
fi
scratch=$(mktemp -d "$base/m7-probe.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/mesh-plugin" "$scratch/home" "$scratch/tmp"
ln -s "$ROAM_MODULES" "$scratch/node_modules"
printf '{"type":"module"}\n' > "$scratch/package.json"
cp -R experiments/roam/{fence-fixture,correction-fixture,correction.test.mjs,permission.test.mjs,steering.test.mjs,intent.test.mjs,continuity.test.mjs,interrupted.test.mjs,cold.test.mjs,start-fence.test.mjs,destination.test.mjs,delegation.test.mjs,attempts.test.mjs} "$scratch/"
cp experiments/roam/mesh-plugin/{plugin.ts,attempts.ts,plugin.json,package.json} "$scratch/mesh-plugin/"
mkdir "$scratch/inference-fixture"
cp experiments/roam/inference-fixture/server.ts "$scratch/inference-fixture/"
node_modules/.bin/tsc --noEmit --jsx react-jsx --target es2022 --module nodenext --strict \
  --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals \
  --allowImportingTsExtensions --skipLibCheck --types node "$scratch/fence-fixture/"*.ts \
  "$scratch/correction-fixture/"*.ts* "$scratch/correction-fixture/marker/"*.ts
node experiments/roam/package-plugin.mjs "$scratch/packaged"
cd "$scratch"
args=(--test-concurrency=2 ./*.test.mjs)
if [[ $# == 1 && $1 == --inbox ]]; then
  : "${CHROMIUM_BIN:?Absolute path to Chromium headless shell}"
  env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" M7_ROOT="$M7_ROOT" \
    M7_INBOX_UI=1 CHROMIUM_BIN="$CHROMIUM_BIN" PI_ROAM_BROWSER_TESTS=1 \
    node --import @earendil-works/pi-roam/v1/testing/register --test --test-concurrency=1 --test-name-pattern='ADR 0086 inbox browser|ADR 0088 native worker permission: browser|ADR 0096 browser|ADR 0097' ./correction.test.mjs ./steering.test.mjs ./intent.test.mjs ./permission.test.mjs
  exit
fi
overnight=0
if [[ ${1:-} == --overnight ]]; then
  overnight=1
  args=(--test-name-pattern='ADR 0060 both controllers cold: accepted receipt' ./cold.test.mjs)
elif [[ $policy == 1 ]]; then
  args=(--test-name-pattern='ADR 0067 automatic start pass' ./interrupted.test.mjs)
elif [[ $# != 0 ]]; then
  echo 'Choose --inbox, --overnight or --policy' >&2; exit 2
fi
env -i MESH_TRIAL_POLICY="$policy" MESH_TRIAL_OVERNIGHT="$overnight" HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" M7_ROOT="$M7_ROOT" \
  node --test "${args[@]}"
