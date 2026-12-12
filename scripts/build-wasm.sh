#!/usr/bin/env bash
# Builds both converter modules into packages/converter/wasm/.
# Needs Emscripten 7.0.0: `source /path/to/emsdk/emsdk_env.sh` first. Python 3.10+.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$ROOT/packages/converter/wasm"
command -v emcmake >/dev/null || { echo "Emscripten is not on PATH: source emsdk_env.sh first." >&2; exit 1; }
JOBS="$( (nproc || sysctl -n hw.logicalcpu) 2>/dev/null | head -1)"
POOL="Math.min(32,Math.max(8,3*(navigator.hardwareConcurrency||4)))"
mkdir -p "$OUT"

# Without this the paths of the machine that builds end up in the modules.
PREFIX_MAP="-ffile-prefix-map=$ROOT=."

build() { # name, compiler flags, extra cmake arguments
  local name="$1" FLAGS="${2:-}"; shift $(($# < 2 ? $# : 2))
  emcmake cmake -S "$ROOT/native" -B "$ROOT/build/$name" -DCMAKE_BUILD_TYPE=Release "-DPOTREE_PTHREAD_POOL_SIZE=$POOL" "-DCMAKE_C_FLAGS=$PREFIX_MAP $FLAGS" "-DCMAKE_CXX_FLAGS=$PREFIX_MAP $FLAGS" "$@"
  cmake --build "$ROOT/build/$name" --target potree_converter_wasm -j"$JOBS"
  cp "$ROOT/build/$name/$name.js" "$ROOT/build/$name/$name.wasm" "$OUT/"
  chmod 644 "$OUT/$name.wasm"
}

build potree_converter
build potree_converter64 -sMEMORY64=1 -DPOTREE_MEMORY64=ON
node "$ROOT/scripts/mark-converter.mjs"
ls -l "$OUT"
