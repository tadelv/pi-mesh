#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
umask 077
: "${TEST_PI_CLI:?Absolute path to stock Pi bundle cli.js}" "${ROAM_MODULES:?Roam modules}"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/rpc-roam.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
repo=$PWD
server_only=0
tests=(plan.test.mjs rpc.test.mjs phone.test.mjs)
if [[ ${1:-} == --plan-server-only ]]; then
  server_only=1
  tests=(plan.test.mjs)
fi
mkdir "$scratch/home" "$scratch/tmp" "$scratch/mesh-plugin"
ln -s "$ROAM_MODULES" "$scratch/node_modules"
echo '{"type":"module"}' >"$scratch/package.json"
cp -R experiments/roam/{plan.test.mjs,planner,rpc.test.mjs,rpc-fixture,fence-fixture,phone,phone.test.mjs} "$scratch/"
mkdir "$scratch/attended"; cp experiments/roam/attended/channel.ts "$scratch/attended/"
cp experiments/roam/mesh-plugin/{plugin.ts,attempts.ts,plugin.json,package.json} "$scratch/mesh-plugin/"
node_modules/.bin/tsc --jsx react-jsx --noEmit --target es2022 --module nodenext --strict \
  --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals \
  --allowImportingTsExtensions --skipLibCheck --types node "$scratch/rpc-fixture/"*.ts* "$scratch/phone/"*.ts* "$scratch/planner/"*.ts*
node experiments/roam/package-plugin.mjs "$scratch/packaged"
cd "$scratch"
env -i MESH_PLAN_SERVER_ONLY="$server_only" HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" M7_ROOT="$repo" TEST_PI_CLI="$TEST_PI_CLI" PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 CHROMIUM_BIN="${CHROMIUM_BIN:-}" PI_ROAM_BROWSER_TESTS=1 \
 node --import @earendil-works/pi-roam/v1/testing/register --test --test-concurrency=1 "${tests[@]}"
