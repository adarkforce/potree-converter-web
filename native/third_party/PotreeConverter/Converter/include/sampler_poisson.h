#pragma once

#include <algorithm>
#include <cstring>
#include <vector>

#include "structures.h"
#include "Attributes.h"
#include "PotreeConverter.h"

/**
 * Moves a sample of each node's points up into its parent, from the bottom:
 * the points nearest to the node's centre first, and none closer to another
 * than the spacing of the parent's level.
 */
struct SamplerPoisson : public Sampler {

	/** A node is this many spacings wide. */
	static constexpr int CELLS = 128;

	struct Candidate {
		double x;
		double y;
		double z;
	};

	struct Ranked {
		uint32_t distance;
		uint32_t index;
	};

	/** What a thread needs while it samples a node, kept for the next one. */
	struct Scratch {
		std::vector<Candidate> candidates;
		std::vector<Ranked> order;
		std::vector<Ranked> sorted;
		std::vector<uint8_t> accepted;
		/** The last accepted point of each cell of the node, with an empty cell all around. */
		std::vector<int32_t> cells = std::vector<int32_t>((CELLS + 2) * (CELLS + 2) * (CELLS + 2), -1);
		/** The accepted point before it in the same cell. */
		std::vector<int32_t> previous;
		std::vector<int32_t> touched;
	};

	void sample(Node* node, const Attributes& attributes, double baseSpacing,
		function<void(Node*)> onNodeCompleted,
		function<void(Node*)> onNodeDiscarded
	) override {
		for (auto& child : node->children) {
			if (child != nullptr && !child->sampled) {
				sample(child.get(), attributes, baseSpacing, onNodeCompleted, onNodeDiscarded);
			}
		}

		node->sampled = true;
		if (node->isLeaf()) return;

		thread_local Scratch scratch;
		collect(node, attributes, scratch);
		rankByDistance(node, scratch);
		choose(baseSpacing / pow(2.0, node->level()), scratch);
		moveUp(node, attributes, scratch, onNodeCompleted, onNodeDiscarded);
	}

private:

	/** The points of all children, from the node's corner. */
	static void collect(Node* node, const Attributes& attributes, Scratch& scratch) {
		const Vector3 scale = attributes.posScale;
		const Vector3 offset = attributes.posOffset;
		scratch.candidates.clear();
		for (int childIndex = 0; childIndex < 8; childIndex++) {
			const auto& child = node->children[childIndex];
			if (child == nullptr) continue;

			for (int64_t i = 0; i < child->numPoints; i++) {
				int32_t xyz[3];
				memcpy(xyz, child->points->data_u8 + i * attributes.bytes, sizeof(xyz));
				scratch.candidates.push_back({
					xyz[0] * scale.x + offset.x - node->min.x,
					xyz[1] * scale.y + offset.y - node->min.y,
					xyz[2] * scale.z + offset.z - node->min.z,
				});
			}
		}
	}

	/** Orders the candidates from the node's centre out: a radix sort of the distances' bits. */
	static void rankByDistance(Node* node, Scratch& scratch) {
		constexpr int DIGIT_BITS = 11;
		constexpr uint32_t DIGITS = 1 << DIGIT_BITS;
		const Vector3 centre = (node->max - node->min) * 0.5;
		const size_t count = scratch.candidates.size();
		scratch.order.resize(count);
		scratch.sorted.resize(count);

		for (size_t i = 0; i < count; i++) {
			const Candidate& point = scratch.candidates[i];
			const double dx = point.x - centre.x;
			const double dy = point.y - centre.y;
			const double dz = point.z - centre.z;
			const float squared = float(dx * dx + dy * dy + dz * dz);
			memcpy(&scratch.order[i].distance, &squared, 4);
			scratch.order[i].index = uint32_t(i);
		}
		for (int shift = 0; shift < 32; shift += DIGIT_BITS) {
			uint32_t starts[DIGITS + 1] = {};
			for (const Ranked& item : scratch.order) starts[((item.distance >> shift) & (DIGITS - 1)) + 1]++;
			for (uint32_t digit = 1; digit <= DIGITS; digit++) starts[digit] += starts[digit - 1];
			for (const Ranked& item : scratch.order) scratch.sorted[starts[(item.distance >> shift) & (DIGITS - 1)]++] = item;
			std::swap(scratch.order, scratch.sorted);
		}
	}

	/** Accepts each point that has no accepted one closer than `spacing`: those can only be in the cells around its own. */
	static void choose(double spacing, Scratch& scratch) {
		constexpr int ROW = CELLS + 2;
		constexpr int LAYER = ROW * ROW;
		const double squaredSpacing = spacing * spacing;
		const auto cellOf = [spacing](double value) { return std::clamp(int(value / spacing), 0, CELLS - 1) + 1; };
		const auto& candidates = scratch.candidates;
		scratch.accepted.assign(candidates.size(), 0);
		scratch.previous.resize(candidates.size());
		scratch.touched.clear();

		const auto isFree = [&](const Candidate& point, int cell) {
			for (int32_t other = scratch.cells[cell]; other >= 0; other = scratch.previous[other]) {
				const double dx = candidates[other].x - point.x;
				const double dy = candidates[other].y - point.y;
				const double dz = candidates[other].z - point.z;
				if (dx * dx + dy * dy + dz * dz < squaredSpacing) return false;
			}
			return true;
		};
		const auto isFreeAround = [&](const Candidate& point, int cell) {
			if (!isFree(point, cell)) return false; // the likeliest place
			for (int layer = -LAYER; layer <= LAYER; layer += LAYER) {
				for (int row = -ROW; row <= ROW; row += ROW) {
					for (int step = -1; step <= 1; step++) {
						const int offset = layer + row + step;
						if (offset != 0 && !isFree(point, cell + offset)) return false;
					}
				}
			}
			return true;
		};

		for (const Ranked& item : scratch.order) {
			const Candidate& point = candidates[item.index];
			const int cell = cellOf(point.x) + cellOf(point.y) * ROW + cellOf(point.z) * LAYER;
			if (!isFreeAround(point, cell)) continue;

			scratch.accepted[item.index] = 1;
			scratch.previous[item.index] = scratch.cells[cell];
			scratch.cells[cell] = int32_t(item.index);
			scratch.touched.push_back(cell);
		}
		for (const int32_t cell : scratch.touched) scratch.cells[cell] = -1;
	}

	static void moveUp(Node* node, const Attributes& attributes, const Scratch& scratch, function<void(Node*)>& onNodeCompleted, function<void(Node*)>& onNodeDiscarded) {
		const int64_t bpp = attributes.bytes;
		const int64_t numAccepted = int64_t(scratch.touched.size());
		auto accepted = make_shared<Buffer>(numAccepted * bpp);

		const uint8_t* isAccepted = scratch.accepted.data();
		for (int childIndex = 0; childIndex < 8; childIndex++) {
			auto child = node->children[childIndex];
			if (child == nullptr) continue;

			const int64_t numTaken = std::count(isAccepted, isAccepted + child->numPoints, 1);
			const int64_t numRejected = child->numPoints - numTaken;
			auto rejected = make_shared<Buffer>(numRejected * bpp);
			for (int64_t i = 0; i < child->numPoints; i++) {
				(isAccepted[i] ? accepted : rejected)->write(child->points->data_u8 + i * bpp, bpp);
			}
			isAccepted += child->numPoints;

			if (numRejected == 0 && child->isLeaf() && !child->childrenWritten) {
				onNodeDiscarded(child.get());
				node->children[childIndex] = nullptr;
				continue;
			}
			// Where the parent has taken all points of an inner node, that node stays, empty.
			// Otherwise the hierarchy claims points whose bytes do not exist.
			// https://github.com/potree/potree/issues/1125
			child->points = numRejected > 0 ? rejected : nullptr;
			child->numPoints = numRejected;
			onNodeCompleted(child.get());
		}

		node->points = accepted;
		node->numPoints = numAccepted;
	}

};
