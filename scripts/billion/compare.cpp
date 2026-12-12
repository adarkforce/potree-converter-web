// compare SOURCE.laz COPIES STEP DIRECTORY
// Whether DIRECTORY (metadata.json, hierarchy.bin, octree.bin) holds the points of COPIES of the source side by
// side, as copies.js makes them: the same number, and the same sum of a hash over all the attributes of each.
// For LAS format 7 without extra bytes.
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>
#include <vector>

#include "brotli/decode.h"
#include "json/json.hpp"
#include "laszip_api.h"

static constexpr int THREADS = 10;

struct Point {
	int64_t x = 0, y = 0, z = 0;
	uint64_t gpsTime = 0;
	uint16_t intensity = 0, scanAngle = 0, sourceId = 0, rgb[3] = {};
	uint8_t returnNumber = 0, returns = 0, flags = 0, classification = 0, userData = 0;
};

struct Total {
	uint64_t points = 0, sum = 0;
	void add(const Total& other) { points += other.points; sum += other.sum; }
};

struct Node { uint64_t offset, bytes; uint32_t points; };

[[noreturn]] static void fail(const std::string& reason) {
	fprintf(stderr, "%s\n", reason.c_str());
	exit(1);
}

static uint64_t mix(uint64_t h) {
	h = (h ^ (h >> 33)) * 0xff51afd7ed558ccdULL;
	h = (h ^ (h >> 33)) * 0xc4ceb9fe1a85ec53ULL;
	return h ^ (h >> 33);
}

static uint64_t hashOf(const Point& p) {
	const uint64_t words[] = {
		uint64_t(p.x), uint64_t(p.y), uint64_t(p.z), p.gpsTime,
		p.intensity | uint64_t(p.scanAngle) << 16 | uint64_t(p.sourceId) << 32,
		p.rgb[0] | uint64_t(p.rgb[1]) << 16 | uint64_t(p.rgb[2]) << 32,
		p.returnNumber | uint64_t(p.returns) << 8 | uint64_t(p.flags) << 16 | uint64_t(p.classification) << 24 | uint64_t(p.userData) << 32,
	};
	uint64_t hash = 0;
	for (const uint64_t word : words) hash = mix((hash + 0x9e3779b97f4a7c15ULL) ^ mix(word + 1));
	return hash;
}

template<typename Work>
static Total inParallel(Work work) {
	std::vector<Total> totals(THREADS);
	std::vector<std::thread> threads;
	for (Total& total : totals) threads.emplace_back([&] { total = work(); });
	for (std::thread& thread : threads) thread.join();
	Total all;
	for (const Total& total : totals) all.add(total);
	return all;
}

static laszip_POINTER openSource(const char* path, laszip_header** header, laszip_point** point) {
	laszip_POINTER reader;
	laszip_BOOL compressed;
	if (laszip_create(&reader) || laszip_open_reader(reader, path, &compressed)) fail("The source cannot be read.");
	laszip_get_header_pointer(reader, header);
	laszip_get_point_pointer(reader, point);
	return reader;
}

static Point fromLas(const laszip_point& p) {
	Point out{ p.X, p.Y, p.Z };
	memcpy(&out.gpsTime, &p.gps_time, 8);
	out.intensity = p.intensity;
	out.scanAngle = uint16_t(p.extended_scan_angle);
	out.sourceId = p.point_source_ID;
	memcpy(out.rgb, p.rgb, 6);
	out.returnNumber = p.extended_return_number;
	out.returns = p.extended_number_of_returns;
	// LAS 1.4's byte of flags, every bit, as the octree keeps it.
	out.flags = uint8_t(p.synthetic_flag | p.keypoint_flag << 1 | p.withheld_flag << 2 | (p.extended_classification_flags & 0x08)
		| p.extended_scanner_channel << 4 | p.scan_direction_flag << 6 | p.edge_of_flight_line << 7);
	out.classification = p.extended_classification;
	out.userData = p.user_data;
	return out;
}

static Total totalOfSource(const char* path, int copies, int64_t step) {
	constexpr int64_t BATCH = 1'000'000, PER_CHUNK = 50'000;
	const int64_t perRow = int64_t(std::ceil(std::sqrt(double(copies))));
	std::atomic<int64_t> next{0};
	return inParallel([&] {
		laszip_header* header;
		laszip_point* point;
		const laszip_POINTER reader = openSource(path, &header, &point);
		const int64_t count = int64_t(header->extended_number_of_point_records) / PER_CHUNK * PER_CHUNK;
		Total total;
		for (int64_t start; (start = next.fetch_add(BATCH)) < count;) {
			laszip_seek_point(reader, start);
			for (int64_t i = start; i < std::min(count, start + BATCH); i++) {
				if (laszip_read_point(reader)) fail("The source is damaged.");
				const Point source = fromLas(*point);
				for (int64_t copy = 0; copy < copies; copy++) {
					Point moved = source;
					moved.x += copy % perRow * step;
					moved.y += copy / perRow * step;
					total.add({ 1, hashOf(moved) });
				}
			}
		}
		return total;
	});
}

static std::vector<Node> readNodes(const std::string& path, uint64_t firstChunkSize) {
	constexpr int RECORD = 22, PROXY = 2;
	std::ifstream file(path, std::ios::binary);
	const std::vector<char> bytes{ std::istreambuf_iterator<char>(file), {} };
	std::vector<std::pair<uint64_t, uint64_t>> parts = { { 0, firstChunkSize } };
	std::vector<Node> nodes;
	while (!parts.empty()) {
		const auto [start, size] = parts.back();
		parts.pop_back();
		if (start + size > bytes.size()) fail("hierarchy.bin is too short.");
		for (uint64_t at = start; at < start + size; at += RECORD) {
			Node node;
			memcpy(&node.points, &bytes[at + 2], 4);
			memcpy(&node.offset, &bytes[at + 6], 8);
			memcpy(&node.bytes, &bytes[at + 14], 8);
			if (bytes[at] == PROXY) parts.push_back({ node.offset, node.bytes });
			else if (node.bytes > 0) nodes.push_back(node);
		}
	}
	return nodes;
}

/** Every third bit of a Morton code, from the first. */
static uint32_t everyThird(uint64_t code) {
	uint32_t value = 0;
	for (int bit = 0; bit < 16; bit++) value |= uint32_t((code >> (3 * bit)) & 1) << bit;
	return value;
}

struct Column { std::string name; int size; };

static void readValue(const std::string& name, const uint8_t* from, const int64_t (&origin)[3], Point& p) {
	uint64_t code[2] = {};
	if (name == "position") {
		memcpy(code, from, 16);
		int64_t* const target[] = { &p.x, &p.y, &p.z };
		for (int i = 0; i < 3; i++) *target[i] = origin[i] + (int64_t(everyThird(code[0] >> i)) << 16 | everyThird(code[1] >> i));
	} else if (name == "rgb") {
		memcpy(code, from, 8);
		for (int i = 0; i < 3; i++) p.rgb[i] = uint16_t(everyThird(code[0] >> i));
	}
	else if (name == "intensity") memcpy(&p.intensity, from, 2);
	else if (name == "return number") p.returnNumber = *from;
	else if (name == "number of returns") p.returns = *from;
	else if (name == "classification flags") p.flags = *from;
	else if (name == "classification") p.classification = *from;
	else if (name == "user data") p.userData = *from;
	else if (name == "scan angle") memcpy(&p.scanAngle, from, 2);
	else if (name == "point source id") memcpy(&p.sourceId, from, 2);
	else if (name == "gps-time") memcpy(&p.gpsTime, from, 8);
	else fail("No such attribute in LAS format 7: " + name);
}

static Total totalOfOctree(const std::string& directory, double sourceScale) {
	const auto metadata = nlohmann::json::parse(std::ifstream(directory + "/metadata.json"));
	const std::vector<Node> nodes = readNodes(directory + "/hierarchy.bin", metadata["hierarchy"]["firstChunkSize"]);
	int64_t origin[3];
	for (int i = 0; i < 3; i++) {
		if (metadata["scale"][i].get<double>() != sourceScale) fail("The octree has another scale.");
		origin[i] = std::llround(metadata["offset"][i].get<double>() / sourceScale);
	}
	std::vector<Column> columns;
	size_t bytesPerPoint = 0;
	for (const auto& attribute : metadata["attributes"]) {
		const std::string name = attribute["name"];
		columns.push_back({ name, name == "position" ? 16 : name == "rgb" ? 8 : attribute["size"].get<int>() });
		bytesPerPoint += columns.back().size;
	}

	std::atomic<size_t> next{0};
	return inParallel([&] {
		FILE* file = fopen((directory + "/octree.bin").c_str(), "rb");
		std::vector<uint8_t> packed, plain;
		Total total;
		for (size_t i; (i = next++) < nodes.size();) {
			const Node& node = nodes[i];
			packed.resize(node.bytes);
			plain.resize(node.points * bytesPerPoint);
			if (fseeko(file, off_t(node.offset), SEEK_SET) || fread(packed.data(), 1, node.bytes, file) != node.bytes) fail("octree.bin is too short.");
			size_t size = plain.size();
			if (BrotliDecoderDecompress(node.bytes, packed.data(), &size, plain.data()) != BROTLI_DECODER_RESULT_SUCCESS || size != plain.size()) fail("A node cannot be decompressed.");
			std::vector<Point> points(node.points);
			const uint8_t* from = plain.data();
			for (const Column& column : columns) {
				for (Point& point : points) {
					readValue(column.name, from, origin, point);
					from += column.size;
				}
			}
			for (const Point& point : points) total.add({ 1, hashOf(point) });
		}
		fclose(file);
		return total;
	});
}

int main(int argc, char** argv) {
	if (argc != 5) fail("usage: compare SOURCE.laz COPIES STEP DIRECTORY");
	laszip_header* header;
	laszip_point* point;
	openSource(argv[1], &header, &point);
	if (header->point_data_format != 7 || header->x_offset != 0 || header->y_offset != 0 || header->z_offset != 0) fail("Made for LAS format 7 without an offset.");
	const Total source = totalOfSource(argv[1], atoi(argv[2]), atoll(argv[3]));
	const Total octree = totalOfOctree(argv[4], header->x_scale_factor);
	const bool same = source.points == octree.points && source.sum == octree.sum;
	printf("source: %llu points, %016llx\noctree: %llu points, %016llx\n%s\n", (unsigned long long)source.points, (unsigned long long)source.sum, (unsigned long long)octree.points, (unsigned long long)octree.sum, same ? "The same points." : "NOT THE SAME.");
	return same ? 0 : 1;
}
