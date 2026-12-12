// Decodes POINTS points of a LAZ file on one thread, as the converter's two passes do (coordinates only, then all),
// and prints the best time of RUNS and a hash of everything decoded. Two builds of LASzip that decode alike print the
// same hashes. One thread on one core: load on the machine disturbs it much less than a whole conversion.
//   scripts/native/laz-bench/build.sh [LASZIP_DIR] && build/laz-bench FILE POINTS FIRST RUNS
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "laszip_api.h"

static double secondsNow() { return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

static void check(int error, laszip_POINTER reader) {
  if (!error) return;
  char* message; laszip_get_error(reader, &message); fprintf(stderr, "%s\n", message); exit(1);
}

/** selective: only the coordinates, as the counting pass. */
static double run(const char* path, long long points, long long first, bool selective, unsigned long long* hash) {
  laszip_POINTER reader; laszip_create(&reader);
  laszip_request_compatibility_mode(reader, 1);
  if (selective) check(laszip_decompress_selective(reader, laszip_DECOMPRESS_SELECTIVE_CHANNEL_RETURNS_XY | laszip_DECOMPRESS_SELECTIVE_Z), reader);
  laszip_BOOL compressed = 1;
  check(laszip_open_reader(reader, path, &compressed), reader);
  laszip_point* point; laszip_get_point_pointer(reader, &point);
  check(laszip_seek_point(reader, first), reader);
  // A cheap hash, so that the bench measures the decoder: fields packed into words, mixed without a long chain.
  unsigned long long h = 0;
  const double start = secondsNow();
  for (long long i = 0; i < points; i++) {
    check(laszip_read_point(reader), reader);
    unsigned long long w0 = (unsigned long long)(unsigned)point->X | ((unsigned long long)(unsigned)point->Y << 32);
    unsigned long long w1 = (unsigned)point->Z, w2 = 0, w3 = 0;
    if (!selective) {
      w1 |= (unsigned long long)point->intensity << 32 | (unsigned long long)point->extended_classification << 48 | (unsigned long long)point->extended_return_number << 56 | (unsigned long long)point->extended_number_of_returns << 60;
      memcpy(&w2, &point->gps_time, 8);
      w3 = (unsigned long long)point->rgb[0] | (unsigned long long)point->rgb[1] << 16 | (unsigned long long)point->rgb[2] << 32 | (unsigned long long)(unsigned short)point->extended_scan_angle << 48;
      w3 ^= ((unsigned long long)point->user_data << 8 | point->point_source_ID << 16 | point->extended_classification_flags | point->scan_direction_flag << 4 | point->edge_of_flight_line << 5 | (unsigned long long)point->extended_scanner_channel << 6) * 0x9E3779B97F4A7C15ull;
    }
    h = ((h << 7) | (h >> 57)) ^ (w0 * 0xff51afd7ed558ccdull + w1 * 0xc4ceb9fe1a85ec53ull + w2 * 0x9E3779B97F4A7C15ull + w3 * 0xD6E8FEB86659FD93ull);
  }
  const double seconds = secondsNow() - start;
  laszip_close_reader(reader); laszip_destroy(reader);
  *hash = h;
  return seconds;
}

int main(int argc, char** argv) {
  const char* path = argv[1];
  const long long points = atoll(argv[2]), first = atoll(argv[3]);
  const int runs = atoi(argv[4]);
  for (int selective = 1; selective >= 0; selective--) {
    double best = 1e9; unsigned long long hash = 0;
    for (int r = 0; r < runs; r++) { unsigned long long h; double s = run(path, points, first, selective, &h); if (s < best) best = s; hash = h; }
    printf("%-9s best of %d: %.3f s, %.1f ns/point, hash %016llx\n", selective ? "XYZ only" : "all", runs, best, best * 1e9 / points, hash);
  }
}
