#!/usr/bin/env bash
# Gets the rivals from their official repositories, builds what they need, and converts Midtown with each
# viewer's own pipeline, timing every conversion. Everything goes under $WORK (default ./compare-work, not in git).
#   scripts/compare-viewers/prepare.sh /path/to/midtown-1.laz
# Needs git, CMake, Ninja, PDAL (brew install pdal), Chrome, and a built demo (npm run build).
set -euo pipefail
LAZ=${1:?usage: prepare.sh FILE.laz}
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd)
WORK=${WORK:-$ROOT/compare-work}; mkdir -p "$WORK/rivals" "$WORK/data/midtown"
TIMES="$WORK/conversion-times.txt"
timed() { local name=$1; shift; local t0=$(date +%s.%N); "$@"; local t1=$(date +%s.%N); echo "$name $(echo "$t1 - $t0" | bc) s, load $(sysctl -n vm.loadavg)" | tee -a "$TIMES"; }

cd "$WORK/rivals"
# The release zip has build/, the tag has not.
[ -d potree ] || (gh release download 1.8.2 -R potree/potree -p Potree_1.8.2.zip && unzip -q Potree_1.8.2.zip && mv Potree_1.8.2 potree)
[ -d pc ] || git clone --depth 1 --branch 2.1.5 https://github.com/potree/PotreeConverter.git pc
# Upstream PotreeConverter 2.1.5 does not build on macOS: Apple clang has no std::execution::par, and with GCC 15 + TBB
# it stops at __debugbreak and nlohmann::json (6 Dec 2026). Potree 1.8.2 reads the octree of ours (PotreeConverter 2.0 format).
[ "$(uname)" = Darwin ] || [ -x pc/build/PotreeConverter ] || (cmake -S pc -B pc/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_POLICY_VERSION_MINIMUM=3.5 && cmake --build pc/build)
# The Potree page of the comparison: upstream's examples/viewer.html, opening the cloud named by ?cloud=.
sed -e 's#Potree.loadPointCloud("[^"]*", "[^"]*"#Potree.loadPointCloud(new URLSearchParams(location.search).get("cloud"), "cloud"#' -e 's#viewer.setPointBudget(1_000_000);#viewer.setPointBudget(Number(new URLSearchParams(location.search).get("budget") ?? 1e6));#' potree/examples/viewer.html > potree/examples/compare.html

cd "$WORK/data/midtown"
# Ours: in Chrome, as the package converts (scripts/native/chrome.mjs prints its time).
[ -d ours ] || (cd "$ROOT" && node scripts/native/chrome.mjs "$LAZ" --keep="$WORK/data/midtown/ours" | tee -a "$TIMES")
# Potree 1.8: upstream PotreeConverter 2.1.5, default options.
[ "$(uname)" = Darwin ] || [ -d potree ] || timed "PotreeConverter-2.1.5" "$WORK/rivals/pc/build/PotreeConverter" "$LAZ" -o potree
# COPC viewers (iTowns, Giro3D, Potree's COPC page): PDAL's writers.copc.
[ -f midtown.copc.laz ] || timed "pdal-writers.copc" pdal translate "$LAZ" midtown.copc.laz --writer writers.copc
echo "data: node scripts/compare-viewers/serve.mjs 4400 $WORK/data ; pages: node scripts/compare-viewers/serve.mjs 4401 $WORK/rivals/potree"
