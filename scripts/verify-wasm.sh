#!/usr/bin/env bash
# Shows that the committed modules come from the C++ in this repository: builds them again with Emscripten 7.0.0,
# fetched into a temporary folder, and compares the bytes. The viewer's points.wasm is not the same byte for byte on
# every kind of computer: for it, the list of the sources it was made from is compared, as build-points.sh writes it.
# Needs git, CMake, Python 3.10+, Rust (rustup), and about 2 GB of disk; takes 5 to 10 minutes.
#   scripts/verify-wasm.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EMSDK="$(mktemp -d)/emsdk"
trap 'rm -rf "$(dirname "$EMSDK")"' EXIT

git clone --quiet --depth 1 --branch 7.0.0 https://github.com/emscripten-core/emsdk.git "$EMSDK"
"$EMSDK/emsdk" install 7.0.0 >/dev/null
"$EMSDK/emsdk" activate 7.0.0 >/dev/null
# shellcheck disable=SC1091
source "$EMSDK/emsdk_env.sh" >/dev/null

cd "$ROOT"
bash scripts/build-wasm.sh >/dev/null
bash scripts/build-points.sh >/dev/null
converter=0; points=0
git diff --exit-code --stat -- packages/converter/wasm || converter=1
git diff --exit-code --stat -I 'points\.wasm$' -- app/src/points/points.sources || points=1
git checkout --quiet -- app/src/points/points.wasm app/src/points/points.sources
if [ "$converter$points" = 00 ]; then
  echo "The committed modules are the ones this source gives."
else
  echo "The modules differ from the committed ones (left in packages/converter/wasm to compare): commit them with the source that made them, or find what changed." >&2
  exit 1
fi
