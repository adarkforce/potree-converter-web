// chunk-table FILE.laz COPIES OUT
// Writes OUT/sizes.json, the sizes of the LAZ file's chunks without the last one, which is shorter than
// the others, and OUT/table.bin, the chunk table of COPIES of them in a row.
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "src/arithmeticdecoder.hpp"
#include "src/arithmeticencoder.hpp"
#include "src/bytestreamin_file.hpp"
#include "src/bytestreamout_file.hpp"
#include "src/integercompressor.hpp"

template<typename T>
static T readAt(FILE* file, int64_t at) {
	T value{};
	if (fseeko(file, at, SEEK_SET) != 0 || fread(&value, sizeof(T), 1, file) != 1) {
		fprintf(stderr, "The file cannot be read at %lld.\n", (long long)at);
		exit(1);
	}
	return value;
}

static std::vector<uint32_t> readSizes(FILE* file, uint32_t& version) {
	const int64_t table = readAt<int64_t>(file, readAt<uint32_t>(file, 96));
	version = readAt<uint32_t>(file, table);
	std::vector<uint32_t> sizes(readAt<uint32_t>(file, table + 4));
	fseeko(file, table + 8, SEEK_SET);
	ByteStreamInFileLE stream(file);
	ArithmeticDecoder decoder;
	decoder.init(&stream);
	IntegerCompressor numbers(&decoder, 32, 2);
	numbers.initDecompressor();
	for (size_t i = 0; i < sizes.size(); i++) sizes[i] = numbers.decompress(i ? sizes[i - 1] : 0, 1);
	decoder.done();
	return sizes;
}

static void writeTable(FILE* file, uint32_t version, const std::vector<uint32_t>& sizes, int copies) {
	const uint32_t total = uint32_t(sizes.size()) * copies;
	fwrite(&version, 4, 1, file);
	fwrite(&total, 4, 1, file);
	ByteStreamOutFileLE stream(file);
	ArithmeticEncoder encoder;
	encoder.init(&stream);
	IntegerCompressor numbers(&encoder, 32, 2);
	numbers.initCompressor();
	uint32_t last = 0;
	for (int copy = 0; copy < copies; copy++) {
		for (const uint32_t size : sizes) {
			numbers.compress(last, size, 1);
			last = size;
		}
	}
	encoder.done();
}

int main(int argc, char** argv) {
	if (argc != 4) return 1;
	const std::string out = argv[3];
	FILE* source = fopen(argv[1], "rb");
	if (source == nullptr) return 1;
	uint32_t version;
	std::vector<uint32_t> sizes = readSizes(source, version);
	sizes.pop_back();

	FILE* json = fopen((out + "/sizes.json").c_str(), "w");
	for (size_t i = 0; i < sizes.size(); i++) fprintf(json, "%s%u", i ? "," : "[", sizes[i]);
	fprintf(json, "]");
	fclose(json);
	FILE* table = fopen((out + "/table.bin").c_str(), "wb");
	writeTable(table, version, sizes, atoi(argv[2]));
	fclose(table);
}
