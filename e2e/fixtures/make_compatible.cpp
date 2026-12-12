// Copies a LAS 1.4 file into a LAZ file in LASzip's compatibility mode, as `laszip -compatible` does:
// formats 6 to 8 are written as 1, 3 and 3, and what does not fit goes into extra bytes.
//
//   L=native/third_party/PotreeConverter/Converter/libs/laszip
//   c++ -std=c++17 -w -DLASZIPDLL_EXPORTS -DUNORDERED -I$L -I$L/dll -I$L/src e2e/fixtures/make_compatible.cpp \
//     $(ls $L/src/*.cpp | grep -v 'laszipper\|lasunzipper') -o build/make_compatible
//   for f in 6 7 8; do build/make_compatible e2e/fixtures/format$f.las e2e/fixtures/format$f.compatible.laz; done
#include "laszip_api.h"
#include <cstdio>
#include <cstdlib>

static void check(int status, laszip_POINTER laszip) {
  if (status == 0) return;
  laszip_CHAR* reason = nullptr;
  laszip_get_error(laszip, &reason);
  std::fprintf(stderr, "%s\n", reason ? reason : "LASzip failed");
  std::exit(1);
}

int main(int argc, char** argv) {
  if (argc != 3) return 1;
  laszip_POINTER reader, writer;
  laszip_create(&reader);
  laszip_create(&writer);
  laszip_BOOL compressed;
  check(laszip_open_reader(reader, argv[1], &compressed), reader);
  laszip_header* header;
  laszip_get_header_pointer(reader, &header);
  check(laszip_set_header(writer, header), writer);
  check(laszip_request_compatibility_mode(writer, 1), writer);
  check(laszip_open_writer(writer, argv[2], 1), writer);
  laszip_point* point;
  laszip_get_point_pointer(reader, &point);
  for (laszip_U64 i = 0; i < header->extended_number_of_point_records; i++) {
    check(laszip_read_point(reader), reader);
    check(laszip_set_point(writer, point), writer);
    check(laszip_write_point(writer), writer);
  }
  check(laszip_close_writer(writer), writer);
  check(laszip_close_reader(reader), reader);
}
