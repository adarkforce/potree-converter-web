#include "NodeEncoder.h"

#include <algorithm>
#include <cstring>
#include <stdexcept>
#include <vector>

#include "brotli/encode.h"
#include "converter_utils.h"
#include "meshoptimizer.h"

namespace {

	constexpr int POSITION_BYTES = 16;
	constexpr int COLOUR_BYTES = 8;
	/** PotreeConverter's 6 takes four times as long, and makes the octree 5% smaller. */
	constexpr int QUALITY = 2;
	/** Of 0 to 3. The higher ones save 2%, and take up to twice as long. */
	constexpr int MESHOPT_LEVEL = 1;
	constexpr int MESHOPT_VERSION = 1;

	struct MortonPoint {
		uint64_t upper;
		uint64_t lower;
		uint32_t index;
	};

	/**
	 * The coordinates as they are. PotreeConverter 2.1.2 subtracted a minimum
	 * that came out as -1, and the decoders, which add nothing back, showed
	 * every point one step further on each axis.
	 */
	MortonPoint mortonOf(const uint8_t* point, uint32_t index) {
		uint32_t position[3];
		memcpy(position, point, sizeof(position));
		const auto interleave = [&](int shift) {
			return mortonEncode_magicbits((position[0] >> shift) & 0xffff, (position[1] >> shift) & 0xffff, (position[2] >> shift) & 0xffff);
		};
		return { interleave(16), interleave(0), index };
	}

	template<int SIZE>
	uint8_t* gather(const uint8_t* source, int64_t stride, const std::vector<MortonPoint>& order, uint8_t* target) {
		for (const MortonPoint& point : order) {
			memcpy(target, source + point.index * stride, SIZE);
			target += SIZE;
		}
		return target;
	}

	uint8_t* gather(const uint8_t* source, int size, int64_t stride, const std::vector<MortonPoint>& order, uint8_t* target) {
		switch (size) {
			case 1: return gather<1>(source, stride, order, target);
			case 2: return gather<2>(source, stride, order, target);
			case 4: return gather<4>(source, stride, order, target);
			case 8: return gather<8>(source, stride, order, target);
		}
		for (const MortonPoint& point : order) {
			memcpy(target, source + point.index * stride, size);
			target += size;
		}
		return target;
	}

	uint8_t* gatherColours(const uint8_t* source, int64_t stride, const std::vector<MortonPoint>& order, uint8_t* target) {
		for (const MortonPoint& point : order) {
			uint16_t rgb[3];
			memcpy(rgb, source + point.index * stride, sizeof(rgb));
			const uint64_t code = mortonEncode_magicbits(rgb[0], rgb[1], rgb[2]);
			memcpy(target, &code, COLOUR_BYTES);
			target += COLOUR_BYTES;
		}
		return target;
	}

	/** Valid until the next call in this thread. */
	const std::vector<MortonPoint>& mortonOrderOf(const Node& node, const Attributes& attributes) {
		const uint8_t* points = node.points->data_u8;
		const int64_t stride = attributes.bytes;

		thread_local std::vector<MortonPoint> order;
		order.resize(node.numPoints);
		const int64_t positionOffset = attributes.getOffset("position");
		for (int64_t i = 0; i < node.numPoints; i++) {
			order[i] = mortonOf(points + i * stride + positionOffset, uint32_t(i));
		}
		std::sort(order.begin(), order.end(), [](const MortonPoint& a, const MortonPoint& b) {
			if (a.upper != b.upper) return a.upper < b.upper;
			if (a.lower != b.lower) return a.lower < b.lower;
			return a.index < b.index;
		});
		return order;
	}

	void layOut(const Node& node, const Attributes& attributes, std::vector<uint8_t>& columns) {
		const uint8_t* points = node.points->data_u8;
		const int64_t stride = attributes.bytes;
		const std::vector<MortonPoint>& order = mortonOrderOf(node, attributes);

		columns.resize(node.numPoints * (stride + POSITION_BYTES + COLOUR_BYTES));
		uint8_t* target = columns.data();
		int64_t offset = 0;
		for (const Attribute& attribute : attributes.list) {
			const uint8_t* source = points + offset;
			if (attribute.name == "position") {
				for (const MortonPoint& point : order) {
					memcpy(target, &point.upper, 8);
					memcpy(target + 8, &point.lower, 8);
					target += POSITION_BYTES;
				}
			} else if (attribute.name == "rgb") {
				target = gatherColours(source, stride, order, target);
			} else {
				target = gather(source, attribute.size, stride, order, target);
			}
			offset += attribute.size;
		}
		columns.resize(target - columns.data());
	}

}

std::shared_ptr<Buffer> encodeNode(const Node& node, const Attributes& attributes) {
	thread_local std::vector<uint8_t> columns;
	thread_local std::vector<uint8_t> encoded;
	layOut(node, attributes, columns);

	size_t size = BrotliEncoderMaxCompressedSize(columns.size());
	encoded.resize(size);
	if (!BrotliEncoderCompress(QUALITY, BROTLI_DEFAULT_WINDOW, BROTLI_MODE_GENERIC, columns.size(), columns.data(), &size, encoded.data())) {
		throw std::runtime_error("A node of the octree could not be compressed.");
	}
	auto result = std::make_shared<Buffer>(size);
	memcpy(result->data, encoded.data(), size);
	return result;
}

std::shared_ptr<Buffer> encodeNodeForMeshopt(const Node& node, const Attributes& attributes) {
	thread_local std::vector<uint8_t> records;
	thread_local std::vector<uint8_t> encoded;
	const int64_t stride = attributes.bytes;
	const size_t filled = (stride + 3) / 4 * 4;
	// what is filled up has to be the same in each point
	records.assign(node.numPoints * filled, 0);
	uint8_t* target = records.data();
	for (const MortonPoint& point : mortonOrderOf(node, attributes)) {
		memcpy(target, node.points->data_u8 + point.index * stride, stride);
		target += filled;
	}

	encoded.resize(meshopt_encodeVertexBufferBound(node.numPoints, filled));
	const size_t size = meshopt_encodeVertexBufferLevel(encoded.data(), encoded.size(), records.data(), node.numPoints, filled, MESHOPT_LEVEL, MESHOPT_VERSION);
	if (size == 0) {
		throw std::runtime_error("A node of the octree could not be compressed.");
	}
	auto result = std::make_shared<Buffer>(size);
	memcpy(result->data, encoded.data(), size);
	return result;
}
