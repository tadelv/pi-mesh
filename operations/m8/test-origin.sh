#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
umask 077
repo=$PWD
out=$(mktemp -d "${TMPDIR:-/tmp}/origin.XXXXXX")
trap 'rm -rf -- "$out"' EXIT
ln -s "${ROAM_MODULES:?stock Pi Roam modules}" "$out/node_modules"
cp operations/m8/origin.test.mjs "$out/"
cd "$out"
REPO="$repo" node --import @earendil-works/pi-roam/v1/testing/register --test origin.test.mjs
