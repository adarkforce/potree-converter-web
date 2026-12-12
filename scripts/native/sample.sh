#!/usr/bin/env bash
# Converts FILE with the native build while macOS's `sample` takes the stacks of all its threads every millisecond,
# then prints the functions with the most time of their own. The browser's counterpart: chrome.mjs --profile.
#
#   npm run build:native
#   scripts/native/sample.sh FILE.laz OUTDIR [converter options]   # e.g. --threads 9 --memory-limit 2048
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FILE="${1:?usage: sample.sh FILE.laz OUTDIR [options]}"
OUT="${2:?usage: sample.sh FILE.laz OUTDIR [options]}"
shift 2
rm -rf "$OUT"
"$ROOT/build/native/PotreeConverter" "$FILE" -o "$OUT" --encoding BROTLI "$@" > "$OUT.log" 2>&1 &
PID=$!
/usr/bin/sample "$PID" 600 1 -mayDie -file "$OUT.sample.txt" > /dev/null 2>&1 &
wait "$PID"
wait || true
grep -E "^duration" "$OUT.log"
# The section that sums each function's own samples over all threads.
awk '/Sort by top of stack/{on=1; next} on && NF {print} /^Binary Images/{exit}' "$OUT.sample.txt" | head -40
