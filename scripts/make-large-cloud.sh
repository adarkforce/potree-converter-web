#!/usr/bin/env bash
# Downloads the large cloud of the README's table, 95 million points. Needs PDAL, and 1 GB of disk.
# scripts/billion/convert.mjs converts it, as often as asked side by side.
#
#   scripts/make-large-cloud.sh DIRECTORY   # midtown-1.laz
#
# Source: USGS 3DEP, NY_NewYorkCity 2013-2014, public domain, from AWS Open Data.
set -euo pipefail
OUT="${1:?usage: make-large-cloud.sh DIRECTORY}"
EPT=https://s3-us-west-2.amazonaws.com/usgs-lidar-public/NY_NewYorkCity/ept.json
mkdir -p "$OUT"

[[ -f "$OUT/midtown-1.laz" ]] || pdal pipeline --stdin <<JSON
{"pipeline":[
  {"type":"readers.ept","filename":"$EPT","bounds":"([-8239000,-8233200],[4973600,4979400])","threads":12},
  {"type":"writers.las","filename":"$OUT/midtown-1.laz","compression":"laszip","minor_version":4,"forward":"all","a_srs":"EPSG:3857"}]}
JSON
