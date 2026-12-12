"""Writes one LAS and one LAZ file per point format, with every attribute filled.

    uv run --no-project --with "laspy[lazrs]" --with numpy python e2e/fixtures/make_fixtures.py e2e/fixtures
"""
import sys, numpy as np, laspy
out = sys.argv[1]
for fmt in (0, 1, 2, 3, 6, 7, 8):
    n = 3_000
    rng = np.random.default_rng(fmt)
    header = laspy.LasHeader(point_format=fmt, version="1.4" if fmt >= 6 else "1.2")
    header.scales = [0.001] * 3
    header.offsets = [500_000.0, 4_500_000.0, 100.0]
    if fmt == 7:
        header.add_extra_dim(laspy.ExtraBytesParams("Amplitude", "f4", description='quote " and \\ backslash'))
    las = laspy.LasData(header)
    las.x = 500_000 + rng.uniform(0, 80, n)
    las.y = 4_500_000 + rng.uniform(0, 60, n)
    las.z = 100 + rng.uniform(0, 12, n)
    las.intensity = rng.integers(0, 65536, n)
    las.classification = rng.integers(0, 32 if fmt < 6 else 200, n)
    las.point_source_id = rng.integers(0, 65536, n)
    las.user_data = rng.integers(0, 256, n)
    most = 15 if fmt >= 6 else 7
    las.number_of_returns = rng.integers(1, most + 1, n)
    las.return_number = rng.integers(1, np.asarray(las.number_of_returns) + 1)
    if fmt >= 6:
        las.scan_angle = rng.integers(-15_000, 15_001, n)
        las.synthetic, las.key_point, las.withheld, las.overlap = (rng.integers(0, 2, n) for _ in range(4))
    else:
        las.scan_angle_rank = rng.integers(-90, 91, n)
    if fmt in (1, 3, 6, 7, 8): las.gps_time = np.sort(rng.uniform(0, 1e9, n))
    if fmt in (2, 3, 7, 8):
        las.red, las.green, las.blue = (rng.integers(0, 65536, n) for _ in range(3))
    if fmt == 8: las.nir = rng.integers(0, 65536, n)
    if fmt == 7: las.Amplitude = rng.uniform(-50, 50, n).astype("f4")
    # Drawn last, so that the other attributes stay as they were: every bit of the flags is on somewhere.
    las.scan_direction_flag, las.edge_of_flight_line = (rng.integers(0, 2, n) for _ in range(2))
    if fmt >= 6:
        las.scanner_channel = rng.integers(0, 4, n)
    else:
        las.synthetic, las.key_point, las.withheld = (rng.integers(0, 2, n) for _ in range(3))
    las.write(f"{out}/format{fmt}.laz")
    las.write(f"{out}/format{fmt}.las")
