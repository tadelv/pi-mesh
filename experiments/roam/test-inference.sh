#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
umask 077
: "${ROAM_MODULES:?Stock 1.12.0 dependencies}"
[[ "$ROAM_MODULES" = /* && -d "$ROAM_MODULES/@earendil-works/pi-roam" ]]
mode=${1:-text}; [[ $mode == text || $mode == declare || $mode == delegate ]]
fault=${2:-}
case "$fault" in
  '') ;;
  settlement) [[ $mode == declare || $mode == delegate ]] ;;
  scheduled|scheduled-passive|scheduled-late|scheduled-revoked|witness) [[ $mode == delegate ]] ;;
  input|other|extra|redirect|oversize) [[ $mode == declare ]] ;;
  *) exit 2 ;;
esac
scratch=$(mktemp -d "${TMPDIR:-/tmp}/m7-inference.XXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
export M7_ROOT="$PWD"
if [[ $mode = delegate ]];then
 mkdir "$scratch/mesh-plugin"
 cp experiments/roam/mesh-plugin/{attempts.ts,plugin.ts,plugin.json,package.json} "$scratch/mesh-plugin/"
 cp -R experiments/roam/fence-fixture "$scratch/"
fi
cp -R experiments/roam/{inference-fixture,inference-host.mjs,inference-scheduled.mjs,inference.test.mjs} "$scratch/"
ln -s "$ROAM_MODULES" "$scratch/node_modules"
cd "$scratch"; mkdir tmp home witness
printf '{"type":"module"}\n' > package.json
cp package.json inference-fixture/
printf '{"name":"mesh.inference-fixture","version":"0.0.1","title":"Local inference","description":"Disposable keyless trial"}\n' > inference-fixture/plugin.json
nonce=$(node -e 'console.log("a"+require("node:crypto").randomBytes(6).toString("hex").slice(1))')
printf 'export const nonce:string="%s";export const mode:string="%s";\n' "$nonce" "$mode" >inference-fixture/scenario.ts
node -e 'console.log("export const witness:string="+JSON.stringify(process.cwd()+"/witness")+";")' >>inference-fixture/scenario.ts
env -i HOME="$scratch/home" TMPDIR="$scratch/tmp" PATH="$PATH" M7_ROOT="$M7_ROOT" M7_FAULT="$fault" M7_INFERENCE=mock node --test inference.test.mjs
