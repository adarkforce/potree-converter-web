#include "PointBlocks.h"

#include <algorithm>
#include <cstring>
#include <stdexcept>
#include <type_traits>
#include <vector>

#include "brotli/decode.h"
#include "brotli/encode.h"

namespace {

	constexpr int64_t MAX_BLOCK_POINTS = 64 * 1024;
	constexpr int64_t MAX_BLOCK_BYTES = 4 * 1024 * 1024;
	/** The fastest that still packs well after the split into bytes: 6 to 8 bytes a point of 37. */
	constexpr int QUALITY = 1;

	struct BlockHeader {
		uint32_t numPoints;
		uint32_t numBytes;
	};

	int64_t blockPoints(int64_t bytesPerPoint) {
		return std::clamp<int64_t>(MAX_BLOCK_BYTES / std::max<int64_t>(1, bytesPerPoint), 1, MAX_BLOCK_POINTS);
	}

	/**
	 * Neighbours in a scan differ little: stores the differences between one
	 * value and the next, small numbers first, with all the lowest bytes
	 * together, then the next ones, and so on.
	 */
	template<class T>
	void split(const uint8_t* points, int64_t stride, int64_t count, uint8_t* planes) {
		constexpr int BITS = 8 * sizeof(T);
		T previous = 0;
		for (int64_t i = 0; i < count; i++) {
			T value;
			memcpy(&value, points + i * stride, sizeof(T));
			const T difference = T(value - previous);
			previous = value;
			const T sign = T(std::make_signed_t<T>(difference) >> (BITS - 1));
			const T zigzag = T(T(difference << 1) ^ sign);
			for (size_t byte = 0; byte < sizeof(T); byte++) {
				planes[byte * count + i] = uint8_t(zigzag >> (8 * byte));
			}
		}
	}

	template<class T>
	void join(const uint8_t* planes, int64_t stride, int64_t count, uint8_t* points) {
		T previous = 0;
		for (int64_t i = 0; i < count; i++) {
			T zigzag = 0;
			for (size_t byte = 0; byte < sizeof(T); byte++) {
				zigzag = T(zigzag | T(T(planes[byte * count + i]) << (8 * byte)));
			}
			const T difference = T(T(zigzag >> 1) ^ T(0 - T(zigzag & 1)));
			previous = T(previous + difference);
			memcpy(points + i * stride, &previous, sizeof(T));
		}
	}

	/** Calls back with the offset and size of each number in a point. */
	template<class F>
	void eachValue(const Attributes& attributes, F callback) {
		int64_t offset = 0;
		for (const Attribute& attribute : attributes.list) {
			const bool known = attribute.elementSize == 2 || attribute.elementSize == 4 || attribute.elementSize == 8;
			const int size = known && attribute.size % attribute.elementSize == 0 ? attribute.elementSize : 1;
			for (int at = 0; at < attribute.size; at += size) {
				callback(offset + at, size);
			}
			offset += attribute.size;
		}
	}

	void appendBlock(const uint8_t* points, int64_t count, const Attributes& attributes, std::vector<uint8_t>& out) {
		const int64_t stride = attributes.bytes;
		thread_local std::vector<uint8_t> planes;
		planes.resize(count * stride);
		eachValue(attributes, [&](int64_t offset, int size) {
			uint8_t* target = planes.data() + offset * count;
			if (size == 8) split<uint64_t>(points + offset, stride, count, target);
			else if (size == 4) split<uint32_t>(points + offset, stride, count, target);
			else if (size == 2) split<uint16_t>(points + offset, stride, count, target);
			else split<uint8_t>(points + offset, stride, count, target);
		});

		const size_t start = out.size();
		size_t numBytes = BrotliEncoderMaxCompressedSize(planes.size());
		out.resize(start + sizeof(BlockHeader) + numBytes);
		if (!BrotliEncoderCompress(QUALITY, BROTLI_DEFAULT_WINDOW, BROTLI_MODE_GENERIC, planes.size(), planes.data(), &numBytes, out.data() + start + sizeof(BlockHeader))) {
			throw std::runtime_error("The temporary data could not be compressed.");
		}
		const BlockHeader header = { uint32_t(count), uint32_t(numBytes) };
		memcpy(out.data() + start, &header, sizeof(header));
		out.resize(start + sizeof(BlockHeader) + numBytes);
	}

	bool readBlock(const uint8_t* data, const BlockHeader& header, const Attributes& attributes, uint8_t* points) {
		const int64_t stride = attributes.bytes;
		const int64_t count = header.numPoints;
		thread_local std::vector<uint8_t> planes;
		planes.resize(count * stride);
		size_t size = planes.size();
		if (BrotliDecoderDecompress(header.numBytes, data, &size, planes.data()) != BROTLI_DECODER_RESULT_SUCCESS || size != planes.size()) {
			return false;
		}
		eachValue(attributes, [&](int64_t offset, int size) {
			const uint8_t* source = planes.data() + offset * count;
			if (size == 8) join<uint64_t>(source, stride, count, points + offset);
			else if (size == 4) join<uint32_t>(source, stride, count, points + offset);
			else if (size == 2) join<uint16_t>(source, stride, count, points + offset);
			else join<uint8_t>(source, stride, count, points + offset);
		});
		return true;
	}

}

namespace pointblocks {

	std::shared_ptr<Buffer> compress(const uint8_t* points, int64_t numPoints, const Attributes& attributes) {
		thread_local std::vector<uint8_t> out;
		out.clear();
		const int64_t step = blockPoints(attributes.bytes);
		for (int64_t first = 0; first < numPoints; first += step) {
			appendBlock(points + first * attributes.bytes, std::min(step, numPoints - first), attributes, out);
		}
		auto blocks = std::make_shared<Buffer>(out.size());
		memcpy(blocks->data, out.data(), out.size());
		return blocks;
	}

	std::shared_ptr<Buffer> read(const std::string& path, int64_t numPoints, const Attributes& attributes) {
		const auto damaged = [] { return std::runtime_error("The temporary data could not be read back from the browser's storage."); };
		const int64_t stride = attributes.bytes;
		auto points = std::make_shared<Buffer>(numPoints * stride);
		const std::unique_ptr<FILE, int (*)(FILE*)> file(fopen(path.c_str(), "rb"), fclose);
		if (!file) throw damaged();

		thread_local std::vector<uint8_t> data;
		int64_t done = 0;
		BlockHeader header;
		while (fread(&header, 1, sizeof(header), file.get()) == sizeof(header)) {
			if (header.numPoints == 0 || header.numPoints > MAX_BLOCK_POINTS || done + header.numPoints > numPoints) throw damaged();
			data.resize(header.numBytes);
			if (fread(data.data(), 1, data.size(), file.get()) != data.size()) throw damaged();
			if (!readBlock(data.data(), header, attributes, points->data_u8 + done * stride)) throw damaged();
			done += header.numPoints;
		}
		if (done != numPoints) throw damaged();
		return points;
	}

}
