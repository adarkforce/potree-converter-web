#pragma once

#include <cstdint>
#include <memory>
#include <string>

#include "Attributes.h"
#include "unsuck/unsuck.hpp"

/**
 * The points of the temporary chunks, compressed: raw, they take as much disk
 * as the uncompressed octree. A chunk is a list of blocks, each with its number
 * of points and of bytes before it.
 */
namespace pointblocks {

	/** The points as blocks, to be appended to a chunk. */
	std::shared_ptr<Buffer> compress(const uint8_t* points, int64_t numPoints, const Attributes& attributes);

	/** All the points of a chunk. Throws unless there are as many as expected. */
	std::shared_ptr<Buffer> read(const std::string& path, int64_t numPoints, const Attributes& attributes);

}
