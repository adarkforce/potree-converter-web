#!/usr/bin/env bash
# A/B of two native builds of the converter, alternated, by instructions retired and cycles (macOS `time -l`).
# Instructions vary by about 0.1% between runs even on a loaded machine: they compare what a change costs the
# processor. Cycles and seconds also depend on the other load, and need a quiet machine.
#
#   scripts/native/ab.sh BUILD_A/PotreeConverter BUILD_B/PotreeConverter FILE.laz [RUNS] [converter options]
set -euo pipefail
A="${1:?usage: ab.sh BIN_A BIN_B FILE [RUNS] [options]}"; B="${2:?}"; FILE="${3:?}"; RUNS="${4:-3}"
shift $(($# < 4 ? $# : 4))
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
for _ in $(seq 1 "$RUNS"); do
  for v in A B; do
    bin="$A"; [[ $v == B ]] && bin="$B"
    rm -rf "$WORK/out"
    /usr/bin/time -l "$bin" "$FILE" -o "$WORK/out" --encoding BROTLI --threads 9 --memory-limit 2048 "$@" > /dev/null 2> "$WORK/time"
    awk -v v="$v" '/ real /{r=$1; u=$3} /instructions retired/{i=$1} /cycles elapsed/{c=$1} END {printf "%s  real %5.1f s  user %6.1f s  instructions %.4e  cycles %.4e\n", v, r, u, i, c}' "$WORK/time"
  done
done
echo "load average: $(uptime | sed 's/.*load averages*: //')"
