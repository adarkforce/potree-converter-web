"""Writes two small countries: eight files in COPC, an overview of all with a
tenth of the points, the list that the page reads (list.bin), and sums over all
points (expected.json).

country/ has millimetres from 0, as the Netherlands. country-offset/ has them
from 5,000 km north, 16 extra bytes a point and names made of numbers, as
Denmark, and its overview has colours and centimetres.

    uv run --no-project --with "laspy[lazrs]" --with numpy python e2e/fixtures/make_country.py

Needs PDAL 2.6 or later, for its COPC writer.
"""
import json, subprocess, sys, tempfile
from pathlib import Path
import laspy, numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "scripts/country"))
from country import describe, listed

WIDTH, DEPTH = 80, 100
# Of the country with an offset: where it is, and what its files have.
NORTH, OFFSET = 6_000_000, 5_000_000


def points_of(column, row, north=0, step=1):
    """Ground, a block that stands on it, and a dense heap, so that the octrees have some levels. The corners are points of the file."""
    rng = np.random.default_rng(column * 10 + row)
    x = np.concatenate([rng.uniform(0, WIDTH, 9_000), rng.uniform(20, 40, 3_000), rng.normal(60, 1, 4_000), [0, WIDTH - 0.001]])
    y = np.concatenate([rng.uniform(0, DEPTH, 9_000), rng.uniform(30, 60, 3_000), rng.normal(70, 1, 4_000), [0, DEPTH - 0.001]])
    z = np.concatenate([np.zeros(9_000), np.full(3_000, 15), rng.uniform(0, 3, 4_000), [0, 0]]) + (column + row)
    n = len(x)
    returns = rng.integers(1, 6, n)
    return np.column_stack([
        np.round((1_000 + column * WIDTH + x) * 1000 / step) * step, np.round((north + 2_000 + row * DEPTH + y) * 1000 / step) * step, np.round(z * 1000 / step) * step,
        rng.integers(0, 65_536, n), rng.integers(1, returns + 1), returns, rng.integers(0, 32, n),
    ]).astype(np.int64)


def write(out, name, points, offset=0, scale=0.001, extra=False, colours=False):
    """`points` in millimetres from 0."""
    header = laspy.LasHeader(point_format=7 if colours else 6, version="1.4")
    if extra:
        header.add_extra_dims([laspy.ExtraBytesParams(name=f"extra{i}", type=np.float32) for i in range(4)])
    header.scales, header.offsets = [scale] * 3, [0, offset, 0]
    las = laspy.LasData(header)
    units = round(1 / scale)
    las.X, las.Y, las.Z = points[:, 0] * units // 1000, (points[:, 1] - offset * 1000) * units // 1000, points[:, 2] * units // 1000
    las.intensity, las.return_number, las.number_of_returns, las.classification = points[:, 3:].T
    las.gps_time = np.random.default_rng(1).uniform(0, 1e9, len(points))
    las.user_data = np.arange(len(points)) % 256
    if extra:
        for i in range(4):
            las[f"extra{i}"] = np.random.default_rng(i).uniform(0, 1, len(points)).astype(np.float32)
    if colours:
        las.red, las.green, las.blue = (np.random.default_rng(2).integers(0, 65_536, (3, len(points)))).astype(np.uint16)
    (out / name).parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        las.write(f"{folder}/all.las")
        grid = [f"--writers.copc.{what}_{axis}={value}" for axis, o in zip("xyz", [0, offset, 0]) for what, value in (("scale", scale), ("offset", o))]
        subprocess.run(["pdal", "translate", f"{folder}/all.las", str(out / name), *grid, *(["--writers.copc.extra_dims=all"] if extra else [])], check=True)
    return describe(name, (out / name).read_bytes()[:589])


def sums(points):
    """As e2e/app/country.spec.ts adds them up: a few numbers that do not depend on the order, and change with any point."""
    mixed = np.zeros(len(points), np.uint64)
    for column in points.T:
        mixed = (mixed ^ (column.astype(np.uint64) & 0xFFFFFFFF)) * np.uint64(0x9E3779B1) % np.uint64(4_294_967_291)
    return {"points": len(points), "sum": int(mixed.sum()), "squares": int((mixed % 65_521 * (mixed % 65_521)).sum())}


def country(out, tiles, overview, plan, **files):
    """Of the files and the overview as write() made them."""
    out.mkdir(exist_ok=True)
    everything = np.concatenate(list(tiles.values()))
    described = [write(out, name, points, **files) for name, points in tiles.items()]
    (out / "list.bin").write_bytes(listed(plan, described, overview, ["https://example.org/"]))
    (out / "expected.json").write_text(json.dumps({"files": sums(everything), "overview": sums(everything[::10])}))


if __name__ == "__main__":
    # As in the Netherlands, the files fit into the cube's boxes from south to north, and not from west to east.
    plan = {"name": "Eight fields", "corner": [970, 2_000, -5], "side": 400, "filesFrom": 2, "top": 30}
    tiles = {f"tile_{c}_{r}.copc.laz": points_of(c, r) for c in range(4) for r in range(2)}
    tenth = np.concatenate(list(tiles.values()))[::10]
    country(HERE / "country", tiles, write(HERE / "country", "overview.copc.laz", tenth), plan)
    plan = {**plan, "name": "Eight fields up north", "corner": [970, NORTH + 2_000, -5], "names": ["copc/tile_{0}_{1}.copc.laz", r"copc/tile_(\d+)_(\d+)\.copc\.laz", [0, 1]]}
    # In centimetres, which the overview has: the same points are in both.
    tiles = {f"copc/tile_{c}_{r}.copc.laz": points_of(c, r, NORTH, 10) for c in range(4) for r in range(2)}
    tenth = np.concatenate(list(tiles.values()))[::10]
    out = HERE / "country-offset"
    overview = write(out, "overview/overview.copc.laz", tenth, scale=0.01, colours=True)
    country(out, tiles, overview, plan, offset=OFFSET, extra=True)
