#!/usr/bin/env bash
# Rebuilds app/vendor/potree-core-<commit>-colours.tgz from upstream, with two changes:
# - potree-core-colours.patch. Its decoders decide for each colour of each point
#   whether it has 8 bits or 16, so in a cloud of 16 bits the darkest ones came out bright.
# - potree-core-depth.patch. With reversed depth (three's reversedDepthBuffer, where the
#   browser has EXT_clip_control) the eye-dome lighting target gets a depth of 32-bit
#   floats: with 24 bits, two surfaces 1 m apart 5 km away had one depth.
#   It also gives potree's frustum the camera's reversed depth: without it, the far
#   plane became a second near one, and nodes past far were chosen.
#
# Why not the npm package: in 2.0.17 the Potree 2 shader ignores the colour mode
# and always shows RGB. Upstream fixed it in 688fdb8, which is not released yet.
# Once a release has that fix and a float depth for the EDL target with reversed depth
# (or this viewer stops using EDLPass), delete this script, both patches and app/vendor,
# and depend on the npm version.
set -euo pipefail

COMMIT=4ee4189e2cb503b5031bba5f620b816d10d4442d
REPO=https://github.com/tentone/potree-core.git
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git init --quiet "$WORK"
git -C "$WORK" fetch --quiet --depth 1 "$REPO" "$COMMIT"
git -C "$WORK" checkout --quiet FETCH_HEAD
git -C "$WORK" apply "$ROOT/scripts/potree-core-colours.patch"
git -C "$WORK" apply "$ROOT/scripts/potree-core-depth.patch"
cd "$WORK"
npm install --ignore-scripts --no-audit --no-fund
npm run build
npm pack --ignore-scripts
mkdir -p "$ROOT/app/vendor"
mv potree-core-*.tgz "$ROOT/app/vendor/potree-core-${COMMIT:0:7}-colours.tgz"
