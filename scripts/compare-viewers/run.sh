#!/usr/bin/env bash
# Runs every viewer on a dataset RUNS times, alternating viewers, each run only when the machine is quiet enough:
# nothing in `ollama ps`, memory_pressure free >= 40%, no single process above 150% CPU, 1-minute load < 8.
# The load limit is loose because this Mac idles at 5-6 with VS Code, Chrome and WindowServer, none of them heavy:
# the gate looks for a heavy job instead, and alternation spreads the light load over all viewers.
# It waits; it never stops other processes.
#   scripts/compare-viewers/run.sh <dataset> <viewer>...      (OUT=compare.jsonl RUNS=5)
set -uo pipefail
DATASET=$1; shift; RUNS=${RUNS:-5}; HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC2329
quiet() {
  local load free models busiest
  load=$(sysctl -n vm.loadavg | awk '{print $2}'); free=$(memory_pressure | awk '/free percentage/ {print $NF+0}')
  models=$(ollama ps 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')
  busiest=$(ps -Ao pcpu= | sort -rn | head -1)
  awk -v l="$load" -v f="$free" -v m="$models" -v b="$busiest" 'BEGIN { exit !(l < 8 && f >= 40 && m == 0 && b < 150) }'
}
[ "${SOURCE_ONLY:-}" ] && return 0
for run in $(seq 1 "$RUNS"); do
  for viewer in "$@"; do
    until quiet; do sleep 20; done
    node "$HERE/measure.mjs" "$viewer" "$DATASET" "$run"
  done
done
