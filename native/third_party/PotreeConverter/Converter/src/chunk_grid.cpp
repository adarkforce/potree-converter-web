#include "ChunkGrid.h"

#include <algorithm>
#include <atomic>

namespace {

	constexpr int PLACE_BITS = 30;
	constexpr int32_t UNMERGEABLE = -1;
	/** The counters stop here, with room for the threads that are adding one: a cell this full is split, and counted again. */
	constexpr int32_t ENOUGH = INT32_MAX - 1024;

	int64_t cellIndex(int levels, int64_t x, int64_t y, int64_t z) {
		return x + (y << levels) + (z << (2 * levels));
	}

	std::vector<int32_t> emptyGrid(int levels) {
		return std::vector<int32_t>(size_t(1) << (3 * levels));
	}

	/** "r", then the number of the child to take at each level. */
	std::string idOf(int level, int64_t x, int64_t y, int64_t z) {
		std::string id = "r";
		for (int bit = level - 1; bit >= 0; bit--) {
			id += char('0' + (((x >> bit) & 1) << 2 | ((y >> bit) & 1) << 1 | ((z >> bit) & 1)));
		}
		return id;
	}

	/** Finer grids for as many cells, in at most 256 MB up to 2,048 of them. */
	int levelsFor(size_t numCells) {
		if (numCells <= 8) return 7;
		if (numCells <= 64) return 6;
		return numCells <= 2048 ? 5 : 4;
	}

}

ChunkGrid::Place ChunkGrid::Place::of(double x, double y, double z) {
	constexpr double SIZE = double(int64_t(1) << PLACE_BITS);
	const auto toInt = [](double fraction) { return int32_t(std::clamp(SIZE * fraction, 0.0, SIZE - 1.0)); };
	return { toInt(x), toInt(y), toInt(z) };
}

int64_t ChunkGrid::Part::indexOf(const Place& place) const {
	const int shift = PLACE_BITS - level - levels;
	const int32_t mask = (1 << levels) - 1;
	return cellIndex(levels, (place.x >> shift) & mask, (place.y >> shift) & mask, (place.z >> shift) & mask);
}

ChunkGrid::ChunkGrid(int levels, const Limits& limits) : limits(limits) {
	parts.push_back({ 0, 0, 0, 0, levels, emptyGrid(levels) });
}

void ChunkGrid::count(const Place& place) {
	for (size_t i = 0;;) {
		Part& part = parts[i];
		int32_t& cell = part.cells[part.indexOf(place)];
		if (i >= firstCounting) {
			const std::atomic_ref<int32_t> counter(cell);
			if (counter.load(std::memory_order_relaxed) < ENOUGH) counter.fetch_add(1, std::memory_order_relaxed);
			return;
		}
		if (cell >= NOTHING) return;
		i = partOf(cell);
	}
}

int32_t ChunkGrid::chunkAt(const Place& place) const {
	for (size_t i = 0;;) {
		const Part& part = parts[i];
		const int32_t cell = part.cells[part.indexOf(place)];
		if (cell >= NOTHING) return cell;
		i = partOf(cell);
	}
}

bool ChunkGrid::split() {
	const size_t numParts = parts.size();
	std::vector<Full> full;
	for (size_t i = firstCounting; i < numParts; i++) {
		makeChunks(parts[i], numParts, full);
	}
	for (const Full& cell : full) {
		const int levels = std::min(levelsFor(full.size()), limits.maxLevel - cell.level);
		parts.push_back({ cell.level, cell.x, cell.y, cell.z, levels, emptyGrid(levels) });
	}
	firstCounting = numParts;
	return !full.empty();
}

/**
 * Merges the cells eight by eight, as long as there are few enough points in
 * them: what cannot be merged further is a chunk. Then the cells' counts are not
 * needed any more, and the chunks take their place.
 */
void ChunkGrid::makeChunks(Part& part, size_t firstNewPart, std::vector<Full>& full) {
	struct Box { int levels; int64_t x, y, z; int32_t value; };
	std::vector<Box> boxes;
	const auto finish = [&](int levels, int64_t x, int64_t y, int64_t z, int64_t numPoints) {
		if (numPoints <= 0) return;
		const int level = part.level + levels;
		const int64_t cubeX = (part.x << levels) + x, cubeY = (part.y << levels) + y, cubeZ = (part.z << levels) + z;
		if (levels == part.levels && numPoints > limits.splitAbove && level < limits.maxLevel) {
			boxes.push_back({ levels, x, y, z, asPart(firstNewPart + full.size()) });
			full.push_back({ level, cubeX, cubeY, cubeZ });
		} else {
			boxes.push_back({ levels, x, y, z, int32_t(allChunks.size()) });
			allChunks.push_back({ idOf(level, cubeX, cubeY, cubeZ), numPoints });
		}
	};

	std::vector<int32_t> merged;
	const std::vector<int32_t>* finer = &part.cells;
	for (int levels = part.levels - 1; levels >= 0; levels--) {
		std::vector<int32_t> coarser = emptyGrid(levels);
		const int64_t size = int64_t(1) << levels;
		for (int64_t z = 0; z < size; z++)
		for (int64_t y = 0; y < size; y++)
		for (int64_t x = 0; x < size; x++) {
			const auto child = [&](int i) { return (*finer)[cellIndex(levels + 1, 2 * x + (i >> 2 & 1), 2 * y + (i >> 1 & 1), 2 * z + (i & 1))]; };
			int64_t sum = 0;
			bool mergeable = true;
			for (int i = 0; i < 8; i++) {
				mergeable &= child(i) != UNMERGEABLE;
				sum += child(i);
			}
			mergeable &= sum <= limits.mergeUpTo;
			coarser[cellIndex(levels, x, y, z)] = mergeable ? int32_t(sum) : UNMERGEABLE;
			for (int i = 0; i < 8 && !mergeable; i++) {
				finish(levels + 1, 2 * x + (i >> 2 & 1), 2 * y + (i >> 1 & 1), 2 * z + (i & 1), child(i));
			}
		}
		merged = std::move(coarser);
		finer = &merged;
	}
	finish(0, 0, 0, 0, (*finer)[0]);

	std::fill(part.cells.begin(), part.cells.end(), NOTHING);
	for (const Box& box : boxes) {
		const int shift = part.levels - box.levels;
		const int64_t size = int64_t(1) << shift;
		for (int64_t z = 0; z < size; z++)
		for (int64_t y = 0; y < size; y++) {
			const auto row = part.cells.begin() + cellIndex(part.levels, box.x << shift, (box.y << shift) + y, (box.z << shift) + z);
			std::fill_n(row, size, box.value);
		}
	}
}
