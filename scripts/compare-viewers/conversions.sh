#!/usr/bin/env bash
# Each pipeline converts the same LAZ RUNS times, alternating, each run when run.sh says the machine is quiet enough.
#   scripts/compare-viewers/conversions.sh FILE.laz        (OUT=conversions.txt RUNS=5, WORK for PDAL's output)
set -uo pipefail
LAZ=${1:?usage: conversions.sh FILE.laz}; RUNS=${RUNS:-5}; OUT=${OUT:-conversions.txt}
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd); WORK=${WORK:-$(mktemp -d)}
SOURCE_ONLY=1 . "$HERE/run.sh" x
for run in $(seq 1 "$RUNS"); do
  until quiet; do sleep 20; done
  echo "ours run $run, load $(sysctl -n vm.loadavg): $(cd "$ROOT" && node scripts/native/chrome.mjs "$LAZ" | grep '^run ')" | tee -a "$OUT"
  until quiet; do sleep 20; done
  l=$(sysctl -n vm.loadavg); t0=$(date +%s)
  /usr/bin/time -l pdal translate "$LAZ" "$WORK/out.copc.laz" --writer writers.copc 2> "$WORK/time.txt"
  echo "pdal-writers.copc run $run, load $l: $(( $(date +%s) - t0 )) s, $(awk '/maximum resident/ {printf "%.1f GB", $1/1e9}' "$WORK/time.txt") resident" | tee -a "$OUT"
  rm -f "$WORK/out.copc.laz"
done
