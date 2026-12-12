#pragma once

#include <memory>

#include "Attributes.h"
#include "structures.h"

/**
 * A node's points in Potree 2's BROTLI encoding: in Morton order, one attribute
 * after the other, with the positions and the colours as Morton codes.
 */
std::shared_ptr<Buffer> encodeNode(const Node& node, const Attributes& attributes);

/** Of a point in the MESHOPT encoding. */
constexpr int MESHOPT_MOST_BYTES = 256;

/**
 * A node's points as an uncompressed octree has them, filled up to a multiple of
 * four bytes each, in Morton order, encoded as meshoptimizer's vertex buffers
 * (version 1). Potree cannot read it: whoever reads this octree needs
 * `meshopt_decodeVertexBuffer`, which is some twenty times as fast as Brotli.
 */
std::shared_ptr<Buffer> encodeNodeForMeshopt(const Node& node, const Attributes& attributes);
