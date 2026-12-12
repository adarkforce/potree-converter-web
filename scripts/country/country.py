#!/usr/bin/env python3
"""Writes app/public/countries/<country>.bin, gzipped: where each file of a country is,
from the files' own headers.

    python3 scripts/country/country.py denmark [headers.json]

headers.json, when named, keeps what the files' headers say, as they say it. When it is there
already, it is read instead of the files.

The files are the copies in COPC that Flai keeps on AWS Open Data
(https://registry.opendata.aws/open-lidar-data/). What each country's licence
asks for is in THIRD_PARTY_NOTICES.md.

The list is one file: four bytes with the length of a header in JSON, the
header, and then the files, one column after the other, each a whole number of
four bytes for each file (little-endian). A column holds the differences from
the file before, which repeat from one file to the next: compressed, the list
of 50,000 files is about 1 MB, and the page reads it without parsing any text.
"""
import gzip, json, re, struct, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BUCKET = "https://open-lidar-data.s3.eu-central-1.amazonaws.com/"
# The same files, at an address of another host.
OTHERS = [
    "https://s3.eu-central-1.amazonaws.com/open-lidar-data/",
    "https://open-lidar-data.s3.dualstack.eu-central-1.amazonaws.com/",
    "https://s3.dualstack.eu-central-1.amazonaws.com/open-lidar-data/",
    # The older names, with a dash: two more hosts, six more connections (36 instead of 24 with HTTP/1.1).
    "https://open-lidar-data.s3-eu-central-1.amazonaws.com/",
    "https://s3-eu-central-1.amazonaws.com/open-lidar-data/",
]
NS = "{http://s3.amazonaws.com/doc/2006-03-01/}"
HERE = Path(__file__).resolve().parents[2]

# `corner`, `side`: a cube that holds the country, in its own coordinates. Its level `filesFrom` has boxes about as large as a
# file's octree. `top`: the highest place, above which a few echoes are from birds and aeroplanes. `names`: how a file's name is
# made from two whole numbers, which are kept instead of the name. `crs`: which coordinates the files have, and what says so.
COUNTRIES = {
    "netherlands": {
        "name": "The Netherlands", "folder": "data/NL/AHN/AHN4_2020-2022/",
        "corner": [-50_000, 250_000, -20], "side": 400_000, "filesFrom": 6, "top": 330,
        # None of the files says which coordinates it has. That they are all the national ones (EPSG 28992) is what AHN writes.
        "crs": "EPSG:28992 + NAP",
    },
    "denmark": {
        "name": "Denmark", "folder": "data/DK/SDFI/DHM_2018-2022/",
        # 1 km files, 2^9 of them along a side. The highest place is 171 m, the towers of the Great Belt Bridge 254 m.
        "corner": [440_000, 6_040_000, -20], "side": 512_000, "filesFrom": 9, "top": 260,
        "names": ["copc/PUNKTSKY_1km_{1}_{0}.copc.laz", r"copc/PUNKTSKY_1km_(\d+)_(\d+)\.copc\.laz", [1, 0]],
        # The COPC files have no CRS. Their LAZ originals in laz/ say ETRS89 / UTM zone 32N + DVR90 height.
        "crs": "EPSG:25832 + EPSG:5799",
    },
    "switzerland": {
        "name": "Switzerland", "folder": "data/CH/Swiss_federal_authorities/swisssurface3d_2022/",
        # swissSURFACE3D: 1 km files, named after their corner in km. The highest place is the Dufourspitze, 4,634 m.
        "corner": [2_480_000, 1_060_000, 0], "side": 512_000, "filesFrom": 9, "top": 4_640,
        "names": ["copc/{0}_{1}.copc.laz", r"copc/(\d+)_(\d+)\.copc\.laz", [0, 1]],
        # No file says which coordinates it has, not even the LAS originals in las/. Their numbers are those of LV95 and
        # nothing else, and the tile of the Matterhorn has its summit's height in LN02: see docs/assumptions.md.
        "crs": "EPSG:2056 + EPSG:5728",
    },
}
# Each file has a grid of its own: Denmark's have seven, two of them for three files. Places are in millimetres from the corner of the country.
COLUMNS = ["points", "pointsGiga", "format", "recordBytes", "unitsX", "unitsY", "unitsZ", "offsetX", "offsetY", "offsetZ",
           "minX", "minY", "minZ", "maxX", "maxY", "maxZ", "side", "indexAt", "indexAtGB", "indexSize"]
# A file of the Netherlands has up to 4 GB and 2.5 billion points: those take two numbers, of 2^30 and of the rest.
GB = 2**30


def get(url, headers={}):
    for attempt in range(6):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60).read()
        except Exception as error:
            last = error
            time.sleep(2 ** attempt)
    raise last


def names(folder):
    after = ""
    while True:
        query = {"list-type": 2, "prefix": folder + "copc/", **({"start-after": after} if after else {})}
        keys = [k.text for k in ET.fromstring(get(BUCKET + "?" + urllib.parse.urlencode(query))).iter(NS + "Key")]
        yield from (key for key in keys if key.endswith(".copc.laz"))
        if len(keys) < 1000:
            return
        after = keys[-1]


def describe(key, head):
    """What the page needs of a COPC file, from its first 589 bytes."""
    assert head[:4] == b"LASF" and head[377:381] == b"copc" and head[104] & 63 in (6, 7, 8), key
    x1, x0, y1, y0, z1, z0 = struct.unpack_from("<6d", head, 179)
    *centre, half = struct.unpack_from("<4d", head, 429)
    return {"file": key, "points": struct.unpack_from("<Q", head, 247)[0], "format": head[104] & 63,
            "recordBytes": struct.unpack_from("<H", head, 105)[0],
            "scale": list(struct.unpack_from("<3d", head, 131)), "offset": list(struct.unpack_from("<3d", head, 155)),
            "min": [x0, y0, z0], "max": [x1, y1, z1], "centre": centre, "half": half, "index": list(struct.unpack_from("<2Q", head, 469))}


def millimetres(value, corner=0):
    """From the corner. A file's places are whole numbers of its own unit, which is a millimetre or more: nothing is rounded."""
    number = round((value - corner) * 1000)
    assert abs(number / 1000 + corner - value) < 1e-6, (value, corner)
    return number


def columns_of(files, corner):
    """Each file's octree is a cube from its smallest point, as large as the longest side of its points."""
    rows = []
    for f in files:
        units = [round(1 / scale) for scale in f["scale"]]
        assert all(abs(unit * scale - 1) < 1e-9 for unit, scale in zip(units, f["scale"])) and all(o == int(o) for o in f["offset"]), f["file"]
        assert all(abs(f["centre"][axis] - f["half"] - f["min"][axis]) < 1e-5 for axis in range(3)), f["file"]
        places = [millimetres(f[end][axis], corner[axis]) for end in ("min", "max") for axis in range(3)]
        rows.append([f["points"] % GB, f["points"] // GB, f["format"], f["recordBytes"], *units, *map(int, f["offset"]), *places, millimetres(f["half"] * 2), f["index"][0] % GB, f["index"][0] // GB, f["index"][1]])
    return rows


def encode(header, rows, keys):
    """The header in JSON, and then the columns: the differences from the file before, in four bytes each."""
    text = json.dumps(header, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    columns = [[row[i] for row in rows] for i in range(len(rows[0]))] + [list(column) for column in zip(*keys)]
    body = b"".join(struct.pack(f"<{len(rows)}i", *[c - p for p, c in zip([0, *column], column)]) for column in columns)
    return struct.pack("<I", len(text)) + text + body


def listed(country, files, overview, folders):
    """The list as encode() writes it, from the files as describe() has them."""
    header = {key: country[key] for key in ("name", "corner", "side", "filesFrom", "top")}
    keys = []
    if "names" in country:
        pattern, expression, order = country["names"]
        for f in files:
            match = re.fullmatch(expression, f["file"])
            assert match, f["file"]
            numbers = [int(match.group(i + 1)) for i in range(len(order))]
            keys.append([numbers[order.index(i)] for i in range(len(order))])
            assert pattern.format(*keys[-1]) == f["file"]
        header["names"] = pattern
    else:
        header["names"] = [f["file"] for f in files]
    # A file whose octree is smaller than a cell of the deepest level (filesFrom + 8) would never be read, and lead the viewer
    # down to it through empty nodes: Denmark has files of one point, whose octree has no size.
    smallest = country["side"] / 2 ** (country["filesFrom"] + 8)
    small = [f for f in files if f["half"] * 2 < smallest / 2**0.5]
    if small:
        print(f"{len(small)} files with {sum(f['points'] for f in small)} points are smaller than {smallest / 2**0.5:.1f} m, and left out", file=sys.stderr)
        assert sum(f["points"] for f in small) < sum(f["points"] for f in files) / 1e6
        keys = [key for key, f in zip(keys, files) if f not in small] if keys else keys
        files = [f for f in files if f not in small]
    # The page asks for a file's nodes from the level `filesFrom` on. A larger file's first levels are above it, and left out: those
    # of points far apart. A few echoes high in the air or deep under the ground make a file larger.
    larger = [f for f in files if f["half"] * 2 >= country["side"] / 2 ** country["filesFrom"] * 2**0.5]
    if larger:
        print(f"{len(larger)} files are larger than a cell of level {country['filesFrom']}: their points more than "
              f"{country['side'] / 2 ** country['filesFrom'] / 128:.0f} m apart are left out", file=sys.stderr)
    assert len(larger) < len(files) / 50
    header.update({"folders": folders, "files": len(files), "columns": COLUMNS + [f"name{i}" for i in range(len(keys[0]) if keys else 0)],
                   "overview": overview})
    return encode(header, columns_of(files, country["corner"]), keys)


if __name__ == "__main__":
    country = COUNTRIES[sys.argv[1]]
    folder = country["folder"]
    source = lambda key: describe(key[len(folder):], get(BUCKET + key, {"Range": "bytes=0-588"}))
    kept = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    if kept and kept.exists():
        files, overview = (json.loads(kept.read_text())[key] for key in ("files", "overview"))
    else:
        with ThreadPoolExecutor(32) as pool:
            files = sorted(pool.map(source, names(folder)), key=lambda f: f["file"])
        overview = source(folder + "overview/overview.copc.laz")
    out = HERE / f"app/public/countries/{sys.argv[1]}.bin"
    out.parent.mkdir(parents=True, exist_ok=True)
    if kept and not kept.exists():
        kept.write_text(json.dumps({"files": files, "overview": overview}))
    # Gzipped: GitHub Pages does not compress a .bin, and the page inflates it (listOf in app/src/country/countryList.ts).
    out.write_bytes(gzip.compress(listed(country, files, overview, [address + folder for address in (BUCKET, *OTHERS)]), 9, mtime=0))
    print(out.stat().st_size, "bytes")
