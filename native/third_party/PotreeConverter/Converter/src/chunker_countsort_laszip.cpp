
#include <iostream>
#include <filesystem>
#include <unordered_map>
#include <thread>
#include <mutex>
#include <memory>
#include <atomic>

#include "chunker_countsort_laszip.h"

#include "Attributes.h"
#include "converter_utils.h"
#include "unsuck/unsuck.hpp"
#include "unsuck/TaskPool.hpp"
#include "Vector3.h"
#include "ConcurrentWriter.h"
#include "ChunkGrid.h"
#include "PointBlocks.h"
#include "indexer.h"

#include "json/json.hpp"
#include "laszip/laszip_api.h"
#include "LasLoader/LasLoader.h"
#include "PotreeConverter.h"
#include "logger.h"
#include "potree_runtime_config.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/console.h>
#endif

namespace {
	// Thread-safe log that bypasses C stdio (avoids FLOCK deadlock in pthreads).
	// emscripten_out reaches Module.print from any thread without it.
	inline void threadLog(const char* msg) {
#ifdef __EMSCRIPTEN__
		emscripten_out(msg);
#else
		fprintf(stderr, "%s\n", msg);
#endif
	}
	inline void threadLog(const std::string& msg) { threadLog(msg.c_str()); }
}

using json = nlohmann::json;

using std::cout;
using std::endl;
using std::unordered_map;
using std::thread;
using std::mutex;
using std::lock_guard;
using std::make_shared;
using std::shared_ptr;
using std::unique_ptr;
using std::atomic_int32_t;

namespace fs = std::filesystem;



namespace chunker_countsort_laszip {

	int numChunkerThreads() {
		return potree_runtime::getThreadCount();
	}

	int numSourceReaderThreads() {
		return potree_runtime::getThreadCount();
	}

	mutex mtx_attributes;

	struct Point {
		double x;
		double y;
		double z;
	};

	template<class T>
	double asDouble(uint8_t* data) {
		T value = reinterpret_cast<T*>(data)[0];

		return double(value);
	}


	// Integer coordinate of a value. Rounded: the sources' own coordinates are
	// whole steps, and truncating value/scale loses one step to rounding errors.
	/** Steps of the octree's grid from its corner, at most INT32_MAX: a larger number would not fit in an int32. */
	inline int32_t quantize(double value, double offset, double scale) {
		double steps = std::max(0.0, std::round((value - offset) / scale));
		return steps >= 2147483647.0 ? INT32_MAX : int32_t(steps);
	}

	/**
	 * Whether quantize() keeps the value as it is: an index from 0 to INT32_MAX. The scale leaves room for
	 * the header's box on each axis, not for the cube, and the grid starts two steps below the box.
	 */
	inline bool onGrid(double value, double offset, double scale) {
		double steps = std::round((value - offset) / scale);
		return steps >= 0.0 && steps <= 2147483647.0;
	}

	/** Where a point is in the cube. Both passes use it on the same numbers, so that they agree. */
	inline ChunkGrid::Place placeOf(const int32_t (&xyz)[3], Vector3 scale, Vector3 offset, Vector3 min, double cubeSize) {
		return ChunkGrid::Place::of(
			(double(xyz[0]) * scale.x + offset.x - min.x) / cubeSize,
			(double(xyz[1]) * scale.y + offset.y - min.y) / cubeSize,
			(double(xyz[2]) * scale.z + offset.z - min.z) / cubeSize);
	}

	void countPoints(vector<Source> sources, Vector3 min, Vector3 max, ChunkGrid& grid, State& state, Attributes& outputAttributes, Monitor* monitor) {

		cout << endl;
		cout << "=======================================" << endl;
		cout << "=== COUNTING                           " << endl;
		cout << "=======================================" << endl;

		auto tStart = now();

		//Vector3 size = max - min;

		struct Task{
			string path;
			int64_t totalPoints = 0;
			int64_t firstPoint;
			int64_t firstByte;
			int64_t numBytes;
			int64_t numPoints;
			int64_t bpp;
			Vector3 scale;
			Vector3 offset;
			Vector3 min;
			Vector3 max;
		};

		std::atomic_int64_t pointsCounted = 0;
		auto processor = [&grid, &pointsCounted, tStart, &state, &outputAttributes, monitor](shared_ptr<Task> task){
			string path = task->path;
			int64_t numToRead = task->numPoints;
			//Vector3 scale = task->scale;
			//Vector3 offset = task->offset;
			Vector3 min = task->min;
			Vector3 max = task->max;

			{
				stringstream ss;
				ss << "counting " << fs::path(task->path).filename().string()
					<< ", first point: " << formatNumber(task->firstPoint)
					<< ", num points: " << formatNumber(task->numPoints);
				threadLog(ss.str());
			}
			
			

			laszip_POINTER laszip_reader;
			{
				laszip_BOOL is_compressed = iEndsWith(path, ".laz") ? 1 : 0;
				laszip_BOOL request_reader = 1;

				laszip_create(&laszip_reader);
				laszip_request_compatibility_mode(laszip_reader, request_reader);
				// Formats 6 and later keep each field in a layer of its own: only the coordinates are decoded here.
				requireLaszip(laszip_decompress_selective(laszip_reader, laszip_DECOMPRESS_SELECTIVE_CHANNEL_RETURNS_XY | laszip_DECOMPRESS_SELECTIVE_Z), laszip_reader, path);
				requireLaszip(laszip_open_reader(laszip_reader, path.c_str(), &is_compressed), laszip_reader, path);
				requireLaszip(laszip_seek_point(laszip_reader, task->firstPoint), laszip_reader, path);
			}

			laszip_header* header;
			requireLaszip(laszip_get_header_pointer(laszip_reader, &header), laszip_reader, path);
			double cubeSize = (max - min).max();

			double coordinates[3];

			auto posScale = outputAttributes.posScale;
			auto posOffset = outputAttributes.posOffset;

			for (int64_t i = 0; i < numToRead; i++) {
				requireLaszip(laszip_read_point(laszip_reader), laszip_reader, path);
				laszip_get_coordinates(laszip_reader, coordinates);

				{
					// transfer las integer coordinates to new scale/offset/box values
					double x = coordinates[0];
					double y = coordinates[1];
					double z = coordinates[2];

					const int32_t xyz[3] = {
						quantize(x, posOffset.x, posScale.x),
						quantize(y, posOffset.y, posScale.y),
						quantize(z, posOffset.z, posScale.z),
					};

					// One step and a half of the file's own grid as tolerance: headers often round their box
					// to fewer digits than the points. The grid starts two steps below the box, so these keep
					// their coordinates.
					auto inRange = [](double value, double low, double size, double step) {
						return value >= low - 1.5 * step && value <= low + size + 1.5 * step;
					};
					// The scale of each axis leaves room for the header's box on that axis: a point beyond
					// it on a short axis can still be in the cube, but its index may not fit in 31 bits.
					bool inBox = inRange(x, min.x, cubeSize, header->x_scale_factor)
						&& inRange(y, min.y, cubeSize, header->y_scale_factor)
						&& inRange(z, min.z, cubeSize, header->z_scale_factor)
						&& onGrid(x, posOffset.x, posScale.x) && onGrid(y, posOffset.y, posScale.y) && onGrid(z, posOffset.z, posScale.z);

					if (!inBox) {
						stringstream ss;
						ss << "A point at " << Vector3(x, y, z).toString() << " lies outside the bounding box written in the header of "
							<< fs::path(path).filename().string() << ", and the octree is built from that box. "
							<< "Either the file is damaged or its header is wrong. A wrong header can be repaired, for example with lasinfo -repair_bb.";
						logger::ERROR(ss.str());
						potree_runtime::failFile(ss.str());

						exit(123);
					}

					grid.count(placeOf(xyz, posScale, posOffset, min, cubeSize));
				}

			}

			laszip_close_reader(laszip_reader);
			laszip_destroy(laszip_reader);

			const int64_t pointsProcessed = pointsCounted += task->numPoints;
			potree_runtime::setProgress(0, pointsProcessed, state.pointsTotal);

			state.name = "COUNTING";
			state.pointsProcessed = pointsProcessed;
			state.duration = now() - tStart;

			{
				int pct = state.pointsTotal > 0
					? (int)(pointsProcessed * 100 / state.pointsTotal) : 0;
				threadLog("COUNTING: " + formatNumber(pointsProcessed) + " / " +
					formatNumber(state.pointsTotal.load()) + " points (" +
					std::to_string(pct) + "%)");
			}
		};

		// Assemble all tasks BEFORE creating the TaskPool.
		// OPFS FileSystemSyncAccessHandle is exclusive per file — if the
		// main thread holds the file open (for header reads) while a worker
		// thread tries to open it (for counting), both deadlock.
		vector<shared_ptr<Task>> pendingTasks;

		auto tStartTaskAssembly = now();

		for (auto source : sources) {

			laszip_POINTER laszip_reader;
			laszip_header* header;
			{
				laszip_create(&laszip_reader);

				laszip_BOOL request_reader = 1;
				laszip_BOOL is_compressed = iEndsWith(source.path, ".laz") ? 1 : 0;

				laszip_request_compatibility_mode(laszip_reader, request_reader);
				requireLaszip(laszip_open_reader(laszip_reader, source.path.c_str(), &is_compressed), laszip_reader, source.path);
				laszip_get_header_pointer(laszip_reader, &header);
			}

			int64_t bpp = header->point_data_record_length;
			int64_t numPoints = std::max(uint64_t(header->number_of_point_records), header->extended_number_of_point_records);

			int64_t pointsLeft = numPoints;
			int64_t batchSize = 1'000'000;
			int64_t numRead = 0;

			while (pointsLeft > 0) {

				int64_t numToRead;
				if (pointsLeft < batchSize) {
					numToRead = pointsLeft;
					pointsLeft = 0;
				} else {
					numToRead = batchSize;
					pointsLeft = pointsLeft - batchSize;
				}

				int64_t firstByte = header->offset_to_point_data + numRead * bpp;
				int64_t numBytes = numToRead * bpp;

				auto task = make_shared<Task>();
				task->path = source.path;
				task->totalPoints = numPoints;
				task->firstPoint = numRead;
				task->firstByte = firstByte;
				task->numBytes = numBytes;
				task->numPoints = numToRead;
				task->bpp = header->point_data_record_length;
				task->min = min;
				task->max = max;

				pendingTasks.push_back(task);

				numRead += batchSize;
			}

			laszip_close_reader(laszip_reader);
			laszip_destroy(laszip_reader);
		}

		printElapsedTime("tStartTaskAssembly", tStartTaskAssembly);

		// numSourceReaderThreads() returns 1 for WASM (OPFS serializes I/O).
		TaskPool<Task> pool(numSourceReaderThreads(), processor);
		for (auto& task : pendingTasks) {
			pool.addTask(task);
		}
		pool.waitTillEmpty();
		pool.close();

		printElapsedTime("countPointsInCells", tStart);

		double duration = now() - tStart;

		cout << "finished counting in " << formatNumber(duration) << "s" << endl;
		cout << "=======================================" << endl;

		{
			double duration = now() - tStart;
			state.values["duration(chunking-count)"] = formatNumber(duration, 3);
		}
	}

	vector<function<void(int64_t)>> createAttributeHandlers(laszip_header* header, uint8_t* data, laszip_point* point, Attributes& inputAttributes, Attributes& outputAttributes) {

		vector<function<void(int64_t)>> handlers;
		int attributeOffset = 0;

		// reset min/max, we're writing the values to a per-thread copy anyway
		for (auto& attribute : outputAttributes.list) {
			attribute.min = { Infinity, Infinity, Infinity };
			attribute.max = { -Infinity, -Infinity, -Infinity };
		}

		{ // STANDARD LAS ATTRIBUTES

			int offsetRGB = outputAttributes.getOffset("rgb");
			Attribute* attributeRGB = outputAttributes.get("rgb");
			auto rgb = [data, point, header, offsetRGB, attributeRGB](int64_t offset) {
				if (offsetRGB >= 0) {

					uint16_t rgb[] = { 0, 0, 0 };
					memcpy(rgb, &point->rgb, 6);
					memcpy(data + offset + offsetRGB, rgb, 6);
					
					attributeRGB->min.x = std::min(attributeRGB->min.x, double(rgb[0]));
					attributeRGB->min.y = std::min(attributeRGB->min.y, double(rgb[1]));
					attributeRGB->min.z = std::min(attributeRGB->min.z, double(rgb[2]));

					attributeRGB->max.x = std::max(attributeRGB->max.x, double(rgb[0]));
					attributeRGB->max.y = std::max(attributeRGB->max.y, double(rgb[1]));
					attributeRGB->max.z = std::max(attributeRGB->max.z, double(rgb[2]));
				}
			};

			int offsetIntensity = outputAttributes.getOffset("intensity");
			Attribute* attributeIntensity = outputAttributes.get("intensity");
			auto intensity = [data, point, header, offsetIntensity, attributeIntensity](int64_t offset) {
				memcpy(data + offset + offsetIntensity, &point->intensity, 2);

				attributeIntensity->min.x = std::min(attributeIntensity->min.x, double(point->intensity));
				attributeIntensity->max.x = std::max(attributeIntensity->max.x, double(point->intensity));
			};

			int offsetReturnNumber = outputAttributes.getOffset("return number");
			Attribute* attributeReturnNumber = outputAttributes.get("return number");
			auto returnNumber = [data, point, header, offsetReturnNumber, attributeReturnNumber](int64_t offset) {
				// Formats 6 and later count up to 15 returns, the older field up to 7.
				uint8_t value = point->extended_point_type ? point->extended_return_number : point->return_number;

				memcpy(data + offset + offsetReturnNumber, &value, 1);

				attributeReturnNumber->min.x = std::min(attributeReturnNumber->min.x, double(value));
				attributeReturnNumber->max.x = std::max(attributeReturnNumber->max.x, double(value));
			};

			int offsetNumberOfReturns = outputAttributes.getOffset("number of returns");
			Attribute* attributeNumberOfReturns = outputAttributes.get("number of returns");
			auto numberOfReturns = [data, point, header, offsetNumberOfReturns, attributeNumberOfReturns](int64_t offset) {
				uint8_t value = point->extended_point_type ? point->extended_number_of_returns : point->number_of_returns;

				memcpy(data + offset + offsetNumberOfReturns, &value, 1);

				attributeNumberOfReturns->min.x = std::min(attributeNumberOfReturns->min.x, double(value));
				attributeNumberOfReturns->max.x = std::max(attributeNumberOfReturns->max.x, double(value));
			};

			int offsetScanAngleRank = outputAttributes.getOffset("scan angle rank");
			Attribute* attributeScanAngleRank = outputAttributes.get("scan angle rank");
			auto scanAngleRank = [data, point, header, offsetScanAngleRank, attributeScanAngleRank](int64_t offset) {
				memcpy(data + offset + offsetScanAngleRank, &point->scan_angle_rank, 1);

				attributeScanAngleRank->min.x = std::min(attributeScanAngleRank->min.x, double(point->scan_angle_rank));
				attributeScanAngleRank->max.x = std::max(attributeScanAngleRank->max.x, double(point->scan_angle_rank));
			};

			int offsetScanAngle= outputAttributes.getOffset("scan angle");
			Attribute* attributeScanAngle = outputAttributes.get("scan angle");
			auto scanAngle = [data, point, header, offsetScanAngle, attributeScanAngle](int64_t offset) {
				memcpy(data + offset + offsetScanAngle, &point->extended_scan_angle, 2);

				attributeScanAngle->min.x = std::min(attributeScanAngle->min.x, double(point->extended_scan_angle));
				attributeScanAngle->max.x = std::max(attributeScanAngle->max.x, double(point->extended_scan_angle));
			};

			int offsetUserData = outputAttributes.getOffset("user data");
			Attribute* attributeUserData = outputAttributes.get("user data");
			auto userData = [data, point, header, offsetUserData, attributeUserData](int64_t offset) {
				memcpy(data + offset + offsetUserData, &point->user_data, 1);

				attributeUserData->min.x = std::min(attributeUserData->min.x, double(point->user_data));
				attributeUserData->max.x = std::max(attributeUserData->max.x, double(point->user_data));
			};

			int offsetClassification = outputAttributes.getOffset("classification");
			Attribute* attributeClassification = outputAttributes.get("classification");
			auto classification = [data, point, header, offsetClassification, attributeClassification](int64_t offset) {
				
				uint8_t value = 0;
				if (point->extended_classification > 31){
					value = point->extended_classification;
				}else{
					value = point->classification;
				}

				data[offset + offsetClassification] = value;
				attributeClassification->histogram[value]++;

				attributeClassification->min.x = std::min(attributeClassification->min.x, double(value));
				attributeClassification->max.x = std::max(attributeClassification->max.x, double(value));
			};

			int offsetSourceId = outputAttributes.getOffset("point source id");
			Attribute* attributePointSourceId = outputAttributes.get("point source id");
			auto pointSourceId = [data, point, header, offsetSourceId, attributePointSourceId](int64_t offset) {
				memcpy(data + offset + offsetSourceId, &point->point_source_ID, 2);

				attributePointSourceId->min.x = std::min(attributePointSourceId->min.x, double(point->point_source_ID));
				attributePointSourceId->max.x = std::max(attributePointSourceId->max.x, double(point->point_source_ID));
			};

			int offsetGpsTime= outputAttributes.getOffset("gps-time");
			Attribute* attributeGpsTime = outputAttributes.get("gps-time");
			auto gpsTime = [data, point, header, offsetGpsTime, attributeGpsTime](int64_t offset) {
				memcpy(data + offset + offsetGpsTime, &point->gps_time, 8);

				attributeGpsTime->min.x = std::min(attributeGpsTime->min.x, point->gps_time);
				attributeGpsTime->max.x = std::max(attributeGpsTime->max.x, point->gps_time);
			};

			int offsetClassificationFlags = outputAttributes.getOffset("classification flags");
			Attribute* attributeClassificationFlags = outputAttributes.get("classification flags");
			// The byte of LAS 1.4's formats 6 to 10, for every format: synthetic, key-point, withheld and
			// overlap in bits 0 to 3, the scanner channel in 4 and 5, the scan direction in 6, the edge of
			// the flight line in 7. LASzip fills the first three and the last two for every format, and
			// overlap and channel only for formats 6 and later.
			auto classificationFlags = [data, point, header, offsetClassificationFlags, attributeClassificationFlags](int64_t offset) {
				uint8_t value = uint8_t(point->synthetic_flag | (point->keypoint_flag << 1) | (point->withheld_flag << 2)
					| (point->extended_classification_flags & 0x08) | (point->extended_scanner_channel << 4)
					| (point->scan_direction_flag << 6) | (point->edge_of_flight_line << 7));

				data[offset + offsetClassificationFlags] = value;

				attributeClassificationFlags->min.x = std::min(attributeClassificationFlags->min.x, double(value));
				attributeClassificationFlags->max.x = std::max(attributeClassificationFlags->max.x, double(value));
			};

			int offsetNIR = outputAttributes.getOffset("NIR");
			Attribute* attributeNIR = outputAttributes.get("NIR");
			auto nir = [data, point, header, offsetNIR, attributeNIR](int64_t offset) {
				uint16_t value = point->rgb[3];

				memcpy(data + offset + offsetNIR, &value, 2);

				attributeNIR->min.x = std::min(attributeNIR->min.x, double(value));
				attributeNIR->max.x = std::max(attributeNIR->max.x, double(value));
			};

			unordered_map<string, function<void(int64_t)>> mapping = {
				{"rgb", rgb},
				{"intensity", intensity},
				{"return number", returnNumber},
				{"number of returns", numberOfReturns},
				{"classification", classification},
				{"scan angle rank", scanAngleRank},
				{"scan angle", scanAngle},
				{"user data", userData},
				{"point source id", pointSourceId},
				{"gps-time", gpsTime},
				{"classification flags", classificationFlags},
				{"NIR", nir},
			};

			for (auto& attribute : inputAttributes.list) {

				attributeOffset += attribute.size;

				if (attribute.name == "position") {
					continue;
				}

				bool standardMappingExists = mapping.find(attribute.name) != mapping.end();
				bool isIncludedInOutput = outputAttributes.get(attribute.name) != nullptr;
				if (standardMappingExists && isIncludedInOutput) {
					handlers.push_back(mapping[attribute.name]);
				}
			}
		}

		{ // EXTRA ATTRIBUTES

			// mapping from las format to index of first extra attribute
			// +1 for all formats with returns, which is split into return number and number of returns,
			// and +1 for formats 0 to 5, which have classification flags here too (computeOutputAttributes)
			unordered_map<int, int> formatToExtraIndex = {
				{0, 9},
				{1, 10},
				{2, 10},
				{3, 11},
				{4, 10},
				{5, 11},
				{6, 10},
				{7, 11},
				{8, 12},
			};

			bool noMapping = formatToExtraIndex.find(header->point_data_format) == formatToExtraIndex.end();
			if (noMapping) {
				string msg = "ERROR: las format not supported: " + formatNumber(header->point_data_format);
				threadLog(msg);

				exit(123);
			}

			// handle extra bytes individually to compute per-attribute information
			int firstExtraIndex = formatToExtraIndex[header->point_data_format];

			for (int i = firstExtraIndex; i < inputAttributes.list.size(); i++) {
				Attribute& inputAttribute = inputAttributes.list[i];
				Attribute* attribute = outputAttributes.get(inputAttribute.name);
				int targetOffset = outputAttributes.getOffset(inputAttribute.name);

				int attributeSize = inputAttribute.size;
				int sourceOffset = inputAttribute.sourceOffset;
				AttributeType sourceType = inputAttribute.sourceType;

				if (attribute != nullptr) {
					auto handleAttribute = [data, point, header, attributeSize, targetOffset, sourceOffset, sourceType, attribute](int64_t offset) {
						uint8_t* source = point->extra_bytes + sourceOffset;
						uint8_t* target = data + offset + targetOffset;

						if (sourceType == AttributeType::INT64 || sourceType == AttributeType::UINT64) {
							for (int i = 0; i < attribute->numElements; i++) {
								double value = sourceType == AttributeType::INT64 ? asDouble<int64_t>(source + 8 * i) : asDouble<uint64_t>(source + 8 * i);
								memcpy(target + 8 * i, &value, 8);
							}
						} else {
							memcpy(target, source, attributeSize);
						}

						std::function<double(uint8_t*)> f;

						if (attribute->type == AttributeType::INT8) {
							f = asDouble<int8_t>;
						} else if (attribute->type == AttributeType::INT16) {
							f = asDouble<int16_t>;
						} else if (attribute->type == AttributeType::INT32) {
							f = asDouble<int32_t>;
						} else if (attribute->type == AttributeType::UINT8) {
							f = asDouble<uint8_t>;
						} else if (attribute->type == AttributeType::UINT16) {
							f = asDouble<uint16_t>;
						} else if (attribute->type == AttributeType::UINT32) {
							f = asDouble<uint32_t>;
						} else if (attribute->type == AttributeType::FLOAT) {
							f = asDouble<float>;
						} else if (attribute->type == AttributeType::DOUBLE) {
							f = asDouble<double>;
						}

						if (attribute->numElements == 1) {
							double x = f(target);

							attribute->min.x = std::min(attribute->min.x, x);
							attribute->max.x = std::max(attribute->max.x, x);
						} else if (attribute->numElements == 2) {
							double x = f(target + 0 * attribute->elementSize);
							double y = f(target + 1 * attribute->elementSize);

							attribute->min.x = std::min(attribute->min.x, x);
							attribute->min.y = std::min(attribute->min.y, y);
							attribute->max.x = std::max(attribute->max.x, x);
							attribute->max.y = std::max(attribute->max.y, y);

						} else if (attribute->numElements == 3) {
							double x = f(target + 0 * attribute->elementSize);
							double y = f(target + 1 * attribute->elementSize);
							double z = f(target + 2 * attribute->elementSize);

							attribute->min.x = std::min(attribute->min.x, x);
							attribute->min.y = std::min(attribute->min.y, y);
							attribute->min.z = std::min(attribute->min.z, z);
							attribute->max.x = std::max(attribute->max.x, x);
							attribute->max.y = std::max(attribute->max.y, y);
							attribute->max.z = std::max(attribute->max.z, z);
						}


					};

					handlers.push_back(handleAttribute);
				}

			}

		}


		return handlers;

	}

	void distributePoints(vector<Source> sources, Vector3 min, Vector3 max, string targetDir, const ChunkGrid& grid, State& state, Attributes& outputAttributes, Monitor* monitor) {

		cout << endl;
		cout << "=======================================" << endl;
		cout << "=== CREATING CHUNKS                    " << endl;
		cout << "=======================================" << endl;

		auto tStart = now();

		state.pointsProcessed = 0;
		state.bytesProcessed = 0;
		state.duration = 0;

		ConcurrentWriter writer(std::clamp<int64_t>(potree_runtime::memoryLimitBytes() / 4, 64 << 20, 256 << 20));

		printElapsedTime("distributePoints0", tStart);

		struct Task {
			string path;
			int64_t maxBatchSize;
			int64_t batchSize;
			int64_t firstPoint;
			Vector3 scale;
			Vector3 offset;
			Vector3 min;
			Vector3 max;
			Attributes inputAttributes;
		};

		printElapsedTime("distributePoints1", tStart);

		auto processor = [targetDir, &grid, &writer, &state, tStart, &outputAttributes](shared_ptr<Task> task) {

			auto path = task->path;
			auto batchSize = task->batchSize;
			auto bpp = outputAttributes.bytes;
			auto numBytes = bpp * batchSize;
			Vector3 scale = task->scale;
			Vector3 offset = task->offset;
			Vector3 min = task->min;
			Vector3 max = task->max;
			Attributes inputAttributes = task->inputAttributes;


			thread_local unique_ptr<void, void(*)(void*)> buffer(nullptr, free);
			thread_local int64_t bufferSize = -1;

			{ // sanity checks
				if(numBytes < 0){
					logger::ERROR("invalid malloc size: " + formatNumber(numBytes));

				}
			}

			if (bufferSize < numBytes) {
				buffer.reset(malloc(numBytes));
				if (!buffer) {
					bufferSize = -1;
					throw std::bad_alloc();
				}
				bufferSize = numBytes;
			}

			uint8_t* data = reinterpret_cast<uint8_t*>(buffer.get());
			// memset necessary if attribute handlers don't set all values. 
			// previous handlers from input with different point formats
			// may have set the values before.
			memset(data, 0, bufferSize); 

			int pointFormat = -1;
			// per-thread copy of outputAttributes to compute min/max in a thread-safe way
			// will be merged to global outputAttributes instance at the end of this function
			Attributes outputAttributesCopy = outputAttributes;
			
			for(auto& attribute: outputAttributesCopy.list){
				if(attribute.name == "classification"){
					for(int i = 0; i < attribute.histogram.size(); i++){
						attribute.histogram[i] = 0;
					}
				}
			}

			{
				laszip_POINTER laszip_reader;
				laszip_header* header;
				laszip_point* point;

				laszip_BOOL request_reader = 1;
				laszip_BOOL is_compressed = iEndsWith(path, ".laz") ? 1 : 0;

				laszip_create(&laszip_reader);
				laszip_request_compatibility_mode(laszip_reader, request_reader);
				requireLaszip(laszip_open_reader(laszip_reader, path.c_str(), &is_compressed), laszip_reader, path);
				laszip_get_header_pointer(laszip_reader, &header);
				laszip_get_point_pointer(laszip_reader, &point);

				requireLaszip(laszip_seek_point(laszip_reader, task->firstPoint), laszip_reader, path);
				
				auto attributeHandlers = createAttributeHandlers(header, data, point, inputAttributes, outputAttributesCopy);

				double coordinates[3];
				auto aPosition = outputAttributesCopy.get("position");

				for (int64_t i = 0; i < batchSize; i++) {
					requireLaszip(laszip_read_point(laszip_reader), laszip_reader, path);
					laszip_get_coordinates(laszip_reader, coordinates);

					int64_t offset = i * outputAttributes.bytes;

					{ // copy position
						double x = coordinates[0];
						double y = coordinates[1];
						double z = coordinates[2];

						int32_t X = quantize(x, outputAttributes.posOffset.x, scale.x);
						int32_t Y = quantize(y, outputAttributes.posOffset.y, scale.y);
						int32_t Z = quantize(z, outputAttributes.posOffset.z, scale.z);

						memcpy(data + offset + 0, &X, 4);
						memcpy(data + offset + 4, &Y, 4);
						memcpy(data + offset + 8, &Z, 4);

						aPosition->min.x = std::min(aPosition->min.x, x);
						aPosition->min.y = std::min(aPosition->min.y, y);
						aPosition->min.z = std::min(aPosition->min.z, z);

						aPosition->max.x = std::max(aPosition->max.x, x);
						aPosition->max.y = std::max(aPosition->max.y, y);
						aPosition->max.z = std::max(aPosition->max.z, z);
					}

					// copy other attributes
					for (auto& handler : attributeHandlers) {
						handler(offset);
					}

				}

				pointFormat = header->point_data_format;

				laszip_close_reader(laszip_reader);
				laszip_destroy(laszip_reader);
			}

			const double cubeSize = (max - min).max();
			const auto& chunks = grid.chunks();

			// COUNT POINTS PER CHUNK
			thread_local vector<int32_t> chunkOf;
			chunkOf.resize(batchSize);
			vector<int64_t> counts(chunks.size(), 0);
			for (int64_t i = 0; i < batchSize; i++) {
				int32_t xyz[3];
				memcpy(xyz, data + i * bpp, sizeof(xyz));
				chunkOf[i] = grid.chunkAt(placeOf(xyz, scale, outputAttributes.posOffset, min, cubeSize));
				if (chunkOf[i] < 0) {
					throw std::runtime_error("A point of " + fs::path(path).filename().string() + " has no chunk: the file changed while it was read.");
				}
				counts[chunkOf[i]]++;
			}

			// SORT THE POINTS BY CHUNK
			vector<int64_t> starts(chunks.size() + 1, 0);
			for (size_t i = 0; i < chunks.size(); i++) {
				starts[i + 1] = starts[i] + counts[i];
			}
			thread_local vector<uint8_t> sorted;
			sorted.resize(numBytes);
			{
				vector<int64_t> next(starts.begin(), starts.end() - 1);
				for (int64_t i = 0; i < batchSize; i++) {
					const int64_t target = next[chunkOf[i]]++;
					memcpy(sorted.data() + target * bpp, data + i * bpp, bpp);
				}
			}

			state.pointsProcessed += batchSize;
			potree_runtime::setProgress(1, state.pointsProcessed, state.pointsTotal);
			state.bytesProcessed += numBytes;
			state.duration = now() - tStart;

			{
				int64_t processed = state.pointsProcessed.load();
				int pct = state.pointsTotal > 0
					? (int)(processed * 100 / state.pointsTotal) : 0;
				threadLog("DISTRIBUTING: " + formatNumber(processed) + " / " +
					formatNumber(state.pointsTotal.load()) + " points (" +
					std::to_string(pct) + "%)");
			}

			for (size_t i = 0; i < chunks.size(); i++) {
				if (counts[i] == 0) continue;
				writer.write(targetDir + "/chunks/" + chunks[i].id + ".bin", pointblocks::compress(sorted.data() + starts[i] * bpp, counts[i], outputAttributes));
			}

			// merge attribute metadata of this batch into global attribute metadata
			for (int i = 0; i < outputAttributesCopy.list.size(); i++) {
				Attribute& source = outputAttributesCopy.list[i];
				Attribute& target = outputAttributes.list[i];

				lock_guard<mutex> lock(mtx_attributes);
				target.min.x = std::min(target.min.x, source.min.x);
				target.min.y = std::min(target.min.y, source.min.y);
				target.min.z = std::min(target.min.z, source.min.z);

				target.max.x = std::max(target.max.x, source.max.x);
				target.max.y = std::max(target.max.y, source.max.y);
				target.max.z = std::max(target.max.z, source.max.z);

				// target.mask = target.mask | source.mask;
				
				for(int j = 0; j < target.histogram.size(); j++){
					target.histogram[j] = target.histogram[j] + source.histogram[j];
				}
			}


		};

		// Assemble all tasks BEFORE creating the TaskPool (same OPFS
		// exclusive-handle issue as counting phase).
		vector<shared_ptr<Task>> pendingTasks;

		for (auto source: sources) {

			laszip_POINTER laszip_reader;
			laszip_header* header;
			{
				laszip_BOOL request_reader = 1;
				laszip_BOOL is_compressed = iEndsWith(source.path, ".laz") ? 1 : 0;

				laszip_create(&laszip_reader);
				laszip_request_compatibility_mode(laszip_reader, request_reader);
				requireLaszip(laszip_open_reader(laszip_reader, source.path.c_str(), &is_compressed), laszip_reader, source.path);
				laszip_get_header_pointer(laszip_reader, &header);
			}

			int64_t numPoints = std::max(uint64_t(header->number_of_point_records), header->extended_number_of_point_records);
			int64_t pointsLeft = numPoints;
			// A batch is held in memory: records with many extra bytes come in smaller ones.
			constexpr int64_t MAX_BATCH_BYTES = 32 * 1024 * 1024;
			int64_t maxBatchSize = std::clamp<int64_t>(MAX_BATCH_BYTES / std::max(1, outputAttributes.bytes), 1, 500'000);
			int64_t numRead = 0;

			vector<Source> tmpSources = { source };
			Attributes inputAttributes = computeOutputAttributes(tmpSources, {});

			while (pointsLeft > 0) {

				int64_t numToRead;
				if (pointsLeft < maxBatchSize) {
					numToRead = pointsLeft;
					pointsLeft = 0;
				} else {
					numToRead = maxBatchSize;
					pointsLeft = pointsLeft - maxBatchSize;
				}

				auto task = make_shared<Task>();
				task->maxBatchSize = maxBatchSize;
				task->batchSize = numToRead;
				task->firstPoint = numRead;
				task->path = source.path;
				task->scale = outputAttributes.posScale;
				task->offset = outputAttributes.posOffset;
				task->min = min;
				task->max = max;
				task->inputAttributes = inputAttributes;

				pendingTasks.push_back(task);

				numRead += numToRead;
			}

			laszip_close_reader(laszip_reader);
			laszip_destroy(laszip_reader);

		}

		// File is now closed — safe to process.
		TaskPool<Task> pool(numSourceReaderThreads(), processor);
		for (auto& task : pendingTasks) {
			pool.addTask(task);
		}
		pool.close();
		writer.join();

		auto duration = now() - tStart;
		cout << "finished creating chunks in " << formatNumber(duration) << "s" << endl;
		cout << "=======================================" << endl;
	}

	void writeMetadata(string path, Vector3 min, Vector3 max, Attributes& attributes, const ChunkGrid& grid) {
		json js;
		// JSON has no infinity: an attribute without any valid value, such as normals that are all NaN
		auto finite = [](double value) { return std::isfinite(value) ? value : 0.0; };

		js["min"] = { min.x, min.y, min.z };
		js["max"] = { max.x, max.y, max.z };

		js["attributes"] = {};
		for (auto attribute : attributes.list) {

			json jsAttribute;
			jsAttribute["name"] = attribute.name;
			jsAttribute["size"] = attribute.size;
			jsAttribute["numElements"] = attribute.numElements;
			jsAttribute["elementSize"] = attribute.elementSize;
			jsAttribute["description"] = attribute.description;
			jsAttribute["type"] = getAttributeTypename(attribute.type);

			if (attribute.numElements == 1) {
				jsAttribute["min"] = vector<double>{ finite(attribute.min.x) };
				jsAttribute["max"] = vector<double>{ finite(attribute.max.x) };
				jsAttribute["scale"] = vector<double>{ attribute.scale.x };
				jsAttribute["offset"] = vector<double>{ attribute.offset.x };
			} else if (attribute.numElements == 2) {
				jsAttribute["min"] = vector<double>{ finite(attribute.min.x), finite(attribute.min.y)};
				jsAttribute["max"] = vector<double>{ finite(attribute.max.x), finite(attribute.max.y)};
				jsAttribute["scale"] = vector<double>{ attribute.scale.x, attribute.scale.y};
				jsAttribute["offset"] = vector<double>{ attribute.offset.x, attribute.offset.y};
			} else if (attribute.numElements == 3) {
				jsAttribute["min"] = vector<double>{ finite(attribute.min.x), finite(attribute.min.y), finite(attribute.min.z) };
				jsAttribute["max"] = vector<double>{ finite(attribute.max.x), finite(attribute.max.y), finite(attribute.max.z) };
				jsAttribute["scale"] = vector<double>{ attribute.scale.x, attribute.scale.y, attribute.scale.z };
				jsAttribute["offset"] = vector<double>{ attribute.offset.x, attribute.offset.y, attribute.offset.z };
			}

			bool emptyHistogram = true;
			for(int i = 0; i < attribute.histogram.size(); i++){
				if(attribute.histogram[i] != 0){
					emptyHistogram = false;
				}
			}

			if(attribute.size == 1 && !emptyHistogram){
				json jsHistogram = attribute.histogram;

				jsAttribute["histogram"] = jsHistogram;
			}

			js["attributes"].push_back(jsAttribute);
		}

		js["scale"] = vector<double>({
			attributes.posScale.x, 
			attributes.posScale.y, 
			attributes.posScale.z});

		js["offset"] = vector<double>({
			attributes.posOffset.x,
			attributes.posOffset.y,
			attributes.posOffset.z });

		// the files are compressed: their size does not tell
		json jsChunks = json::object();
		for (const ChunkGrid::Chunk& chunk : grid.chunks()) {
			jsChunks[chunk.id] = chunk.numPoints;
		}
		js["chunks"] = jsChunks;

		// names from the file's VLRs may not be UTF-8
		string content = js.dump(4, ' ', false, json::error_handler_t::replace);

		writeFile(path, content);
	}

	/** How the cloud is split, so that each thread of the indexer can hold a chunk within the memory limit. */
	ChunkGrid makeGrid(int64_t numPoints, double cubeSize, const Attributes& attributes) {
		const int64_t limit = potree_runtime::memoryLimitBytes();
		const int64_t fits = std::max<int64_t>(1, limit / indexer::memoryToIndex(1, attributes));
		const double step = std::min({ attributes.posScale.x, attributes.posScale.y, attributes.posScale.z });
		const int levels = numPoints < 100'000'000 ? 7 : numPoints < 500'000'000 || limit < (1 << 30) ? 8 : 9;
		return ChunkGrid(levels, {
			// so that no thread waits for memory, but not so small that the files become many
			.mergeUpTo = std::min({ numPoints / 20, int64_t(2'000'000), std::max(fits / potree_runtime::getThreadCount(), std::min(fits / 2, int64_t(200'000))) }),
			.splitAbove = std::min(fits, int64_t(10'000'000)),
			.maxLevel = std::clamp(int(std::ceil(std::log2(cubeSize / step))), levels, 28),
		});
	}

	void doChunking(vector<Source> sources, string targetDir, Vector3 min, Vector3 max, State& state, Attributes outputAttributes, Monitor* monitor) {

		auto tStart = now();

		state.currentPass = 1;

		{ // prepare/clean target directories
			string dir = targetDir + "/chunks";
			fs::create_directories(dir);

			for (const auto& entry : std::filesystem::directory_iterator(dir)) {
				std::filesystem::remove(entry);
			}
		}

		// COUNT
		ChunkGrid grid = makeGrid(state.pointsTotal, (max - min).max(), outputAttributes);
		do {
			countPoints(sources, min, max, grid, state, outputAttributes, monitor);
		} while (grid.split());
		int64_t largest = 0;
		for (const auto& chunk : grid.chunks()) {
			largest = std::max(largest, chunk.numPoints);
		}
		threadLog(formatNumber(int64_t(grid.chunks().size())) + " chunks, the largest of " + formatNumber(largest) + " points");

		{ // DISTIRBUTE
			auto tStartDistribute = now();

			state.currentPass = 2;
			distributePoints(sources, min, max, targetDir, grid, state, outputAttributes, monitor);

			{
				double duration = now() - tStartDistribute;
				state.values["duration(chunking-distribute)"] = formatNumber(duration, 3);
			}
		}
		

		string metadataPath = targetDir + "/chunks/metadata.json";
		double cubeSize = (max - min).max();
		Vector3 size = { cubeSize, cubeSize, cubeSize };
		max = min + cubeSize;

		writeMetadata(metadataPath, min, max, outputAttributes, grid);

		double duration = now() - tStart;
		state.values["duration(chunking-total)"] = formatNumber(duration, 3);

	}


}
