# Benchmarks

The page converts 95 million points in 17 to 18 s, a billion in about 3 minutes, in under 3 GB.
The viewer shows 5 to 20 times as many points as Potree, iTowns and Giro3D, with 4 to 20 times less memory per point (with WebGPU), but is slower to its full picture.
It opens whole countries, up to 947 billion points, from their published files.
One machine: a MacBook with an Apple M2 Pro, Chrome 158.

## Converting

| Cloud | LAZ file | Points | Time | Page's peak memory | Octree |
| --- | --- | --- | --- | --- | --- |
| Flatiron District, Manhattan | 13 MB | 2.4 million | 1.1 to 1.2 s | too short to measure | 22 MB |
| Midtown Manhattan | 518 MB | 95.5 million | 17 to 18 s | 2.0 GB | 0.9 GB |
| Midtown, 2 copies side by side | 1.0 GB | 191 million | 34 s | 2.7 GB | 1.8 GB |
| Midtown, 11 copies side by side | 5.7 GB | 1.05 billion | 180 to 183 s | 2.8 GB | 9.8 GB |

The last two rows copy one scan, for lack of a real one that large; every attribute was compared with the source.
With the 512 MB limit a 4 GB device gets, Midtown took 18.5 to 18.9 s and 1.2 GB.

## Against Potree, iTowns and Giro3D

Each viewer opened Midtown at its own starting view of the whole cloud:

| Viewer | Points at rest | MB of memory per million points |
| --- | ---: | ---: |
| this one, WebGPU | 9.7 million | 93 |
| this one, WebGL | 10.0 million | 196 |
| Potree 1.8.2, its COPC page | 2.0 million | 371 |
| Potree 1.8.2, default budget of 1 million | 0.98 million | 726 |
| iTowns | 1.2 million | 393 |
| Giro3D 2.0.9 | 0.49 million | 1,828 |

In total this viewer used the most memory, 903 MB above an empty page, because it shows the most points. Giro3D draws in a smaller canvas than the others.

Where it loses, time to the full picture:

| Cloud | This viewer | Potree 1.8.2 |
| --- | --- | --- |
| One Dutch file, 352 million points | 21 s to 12.7 million points, 261 MB read | 6.9 s to 2 million, 64 MB read |
| Midtown, with WebGL | 3.6 s to 10 million points | 1.1 s to 1 million |

The Dutch times range over 5 runs from 6 to 83 s for this viewer, 4 to 21 s for Potree.
While moving, all held 60 frames a second, headless Chrome's cap: a tie.
PDAL took 101 s to make the COPC file the others read; this converter, 16.8 s in the same series.
As tested, only this viewer opened a whole country; each of the others was given one file. Potree also reads EPT, which can hold a larger cloud; that was not tested.

## Whole countries

Read in place from a [public archive on AWS](https://registry.opendata.aws/open-lidar-data/), with `?country=netherlands`, `denmark` or `switzerland`.

| Country | Points | Files | Whole country complete after | Downloaded | Points on screen |
| --- | --- | --- | --- | --- | --- |
| Netherlands | 947 billion | 1,381 | 2.2 to 3.5 s | 37 MB | 3.6 million |
| Denmark | 873 billion | 49,910 | 1.9 to 5.4 s | 7.4 to 7.8 MB | 0.71 million |
| Switzerland | 716 billion | 36,659 | 1.8 to 10 s | 9.3 to 12 MB | 0.74 to 0.75 million |

Flying closer, timed from the start of the flight:

| View | Complete after | Downloaded more | Points on screen |
| --- | --- | --- | --- |
| Amsterdam, from 600 m | 7.2 to 13 s | 236 to 237 MB | 27 million |
| Copenhagen, from 900 m | 7.0 to 7.5 s | 119 to 172 MB | 11 million |
| Zurich, from 900 m | 7.0 to 7.6 s | 213 to 229 MB | 15 to 16 million |

A view is complete when its points are at most 0.6 pixels apart. The Netherlands was drawn at 3200 × 1900 pixels, the others at 1600 × 1000.
Denmark leaves out 25 files of one or two points, and, in 378 files with echoes up to 1,000 km high, the points more than 8 m apart. The Swiss archive has no files for a band from Basel through Bern to Interlaken.

## How much the viewer holds

With WebGPU, up to 50 million points where the browser reports 32 GB of memory, 35 million with 16 GB, 18 million with 8 GB or none reported. No real phone has been tested. Frame times: [performance.md](performance.md).

## Method

Converting: 3 runs, 6 December 2026, nothing else heavy running, [`scripts/billion`](../scripts/billion) on USGS 3DEP scans of New York ([`scripts/make-large-cloud.sh`](../scripts/make-large-cloud.sh)). Viewers: medians of 5 alternating headless runs, 6 and 7 December (every row and how to rerun: [comparison.md](comparison.md)). Countries: 3 headless runs per view, each in a new browser, 10 December, over a home connection of about 25 MB/s while the computer did other work ([`scripts/country`](../scripts/country)).
