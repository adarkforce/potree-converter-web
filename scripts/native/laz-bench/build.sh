#!/usr/bin/env bash
# Builds build/laz-bench against LASZIP_DIR (default: the copy in the converter), -O3 as the native Release build.
# To compare a change: build once from a clean copy (git archive HEAD), once from the working tree, and alternate.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
L="${1:-$ROOT/native/third_party/PotreeConverter/Converter/libs/laszip}"
OUT="${2:-$ROOT/build/laz-bench}"
mkdir -p "$(dirname "$OUT")"
SOURCES=$(ls "$L"/src/*.cpp | grep -v -E 'laszipper|lasunzipper')
# shellcheck disable=SC2086
clang++ -std=c++17 -O3 -DNDEBUG -w -DLASZIPDLL_EXPORTS -DUNORDERED -DHAVE_UNORDERED_MAP=1 -I "$L" -I "$L/src" \
  "$ROOT/scripts/native/laz-bench/bench.cpp" $SOURCES -o "$OUT"
echo "$OUT"
