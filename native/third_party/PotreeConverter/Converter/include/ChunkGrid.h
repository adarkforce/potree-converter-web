#pragma once

#include <cstdint>
#include <string>
#include <vector>

/**
 * Splits the cube around a cloud into chunks that are small enough to hold in
 * memory, from how many points there are in each cell of a grid.
 *
 * A cell of the grid can hold more than that: a single stray point far away is
 * enough to put a whole city into a few cells. Such a cell gets a finer grid of
 * its own, and the points are counted again.
 *
 *   do { count() every point } while (grid.split());
 *   chunkAt() of every point
 */
class ChunkGrid {
public:
	struct Chunk {
		std::string id;
		int64_t numPoints;
	};

	struct Limits {
		/** Cells are merged into chunks of up to this many points. */
		int64_t mergeUpTo;
		/** Cells with more than this get a finer grid. */
		int64_t splitAbove;
		/** A finer grid than 2^maxLevel cells a side would not tell the points apart. */
		int maxLevel;
	};

	/** A position in the cube, from 0 to 2^30 on each axis. */
	struct Place {
		int32_t x, y, z;
		/** From fractions of the cube's side. What is outside goes to the edge. */
		static Place of(double x, double y, double z);
	};

	/** Starts with 2^levels cells a side. */
	ChunkGrid(int levels, const Limits& limits);

	/** Any thread may call it at any time before split(). */
	void count(const Place& place);

	/** Makes the counted cells into chunks. True when some were too full: every point has to be counted again. */
	bool split();

	/** The index in chunks() of the chunk of a place, or -1. */
	int32_t chunkAt(const Place& place) const;

	const std::vector<Chunk>& chunks() const { return allChunks; }

private:
	/**
	 * The grid of one cell of another, or of the whole cube. A cell holds the
	 * number of its points while these are counted, then the index of its chunk,
	 * or NOTHING, or what `asPart` makes of the index of its own grid.
	 */
	struct Part {
		int level;
		int64_t x, y, z;
		int levels;
		std::vector<int32_t> cells;

		int64_t indexOf(const Place& place) const;
	};
	struct Full { int level; int64_t x, y, z; };

	static constexpr int32_t NOTHING = -1;
	static int32_t asPart(size_t index) { return -2 - int32_t(index); }
	static size_t partOf(int32_t cell) { return size_t(-2 - int64_t(cell)); }

	void makeChunks(Part& part, size_t firstNewPart, std::vector<Full>& full);

	const Limits limits;
	std::vector<Part> parts;
	/** Parts from this one on are being counted. */
	size_t firstCounting = 0;
	std::vector<Chunk> allChunks;
};
