
#pragma once

#include <execution>

#include "Vector3.h"
#include "LasLoader/LasLoader.h"

struct Dbg {

	bool isDebug = false;

	static Dbg* instance() {

		static Dbg* inst = new Dbg();

		return inst;
	}

};


struct ScaleOffset {
	Vector3 scale;
	Vector3 offset;
};


/**
 * The last position not above `min` where a source with this scale and offset
 * can have a coordinate. Counting steps from there keeps the source's own
 * coordinates: boxes in headers are not always on that grid.
 */
inline double alignToSource(double min, double sourceOffset, double scale) {
	double aligned = sourceOffset + std::floor((min - sourceOffset) / scale + 1e-3) * scale;
	bool same = std::abs(aligned - min) < 1e-3 * scale;
	return same || !std::isfinite(aligned) ? min : aligned;
}

/**
 * Whether every file's grid on one axis lies on a grid of this step that starts at the first file's offset:
 * each file's step is a whole number of steps, and its offset is a whole number of steps from the first.
 * Then counting steps from the first file's offset keeps the coordinates of all of them.
 */
inline bool gridsNest(const vector<std::pair<double, double>>& grids, double step) {
	auto whole = [](double value, double tolerance) { return std::abs(value - std::round(value)) <= tolerance; };
	for (auto [fileStep, fileOffset] : grids) {
		double steps = fileStep / step;
		if (steps < 0.5 || !whole(steps, 1e-6 * steps)) return false;
		if (!whole((fileOffset - grids[0].second) / step, 1e-3)) return false;
	}
	return !grids.empty();
}

inline ScaleOffset computeScaleOffset(Vector3 min, Vector3 max, Vector3 targetScale) {

	Vector3 center = (min + max) / 2.0;
	
	// using the center as the origin would be the "right" choice but 
	// it would lead to negative integer coordinates.
	// since the Potree 1.7 release mistakenly interprets the coordinates as uint values,
	// we can't do that and we use 0/0/0 as the bounding box minimum as the origin instead.
	//Vector3 offset = center;

	Vector3 offset = min;
	Vector3 scale = targetScale;
	Vector3 size = max - min;

	// we can only use 31 bits because of the int/uint mistake in Potree 1.7. Eight steps are kept: two
	// below the corner (computeOutputAttributes), one to align to the files' grid, 1.5 for a header's box
	// that is tighter than its points, and rounding. A coarser scale moves every point.
	constexpr double MAX_STEPS = 2147483648.0 - 8.0;
	double min_scale_x = size.x / MAX_STEPS;
	double min_scale_y = size.y / MAX_STEPS;
	double min_scale_z = size.z / MAX_STEPS;

	scale.x = std::max(scale.x, min_scale_x);
	scale.y = std::max(scale.y, min_scale_y);
	scale.z = std::max(scale.z, min_scale_z);

	//auto round = [](double number, double step) {
	//	double residue = fmod(number, step);
	//	double n = (step - abs(residue)) * (residue < 0 ? -1.0 : 1.0);

	//	return number + n;
	//};

	//Vector3 roundedOffset = {
	//	round(offset.x, scale.x),
	//	round(offset.y, scale.y),
	//	round(offset.z, scale.z),
	//};
	
	//cout << "offset: " << offset.toString() << endl;
	//cout << "roundedOffset: " << roundedOffset.toString() << endl;

	ScaleOffset scaleOffset;
	scaleOffset.scale = scale;
	scaleOffset.offset = offset;
	//scaleOffset.offset = roundedOffset;
	//scaleOffset.offset = { 0.0, 0.0, 0.0 };

	return scaleOffset;
}



/** Bytes of a record of this format, without extra bytes. */
inline int baseRecordLength(int format) {
	static const vector<int> lengths = { 20, 28, 26, 34, 57, 63, 30, 36, 38 };
	return format >= 0 && format < int(lengths.size()) ? lengths[format] : 0;
}

/**
 * The extra bytes of a record, as its VLR describes them. The file is not
 * trusted: descriptions past the end of the record are left out, and so is
 * everything after a type of unknown size. Names already used, by the LAS
 * attributes of any format or by another extra, get a suffix: attributes are
 * looked up by name. 64-bit integers are stored as doubles, because
 * potree-core has no decoder for them; they are exact up to 2^53.
 */
inline vector<Attribute> parseExtraAttributes(LasHeader& header) {

	vector<Attribute> attributes;

	unordered_map<string, bool> usedNames;
	for (auto name : { "position", "intensity", "returns", "return number", "number of returns", "classification",
		"scan angle rank", "scan angle", "user data", "point source id", "gps-time", "rgb", "NIR", "classification flags",
		"wave packet descriptor index", "byte offset to waveform data", "waveform packet size",
		"return point waveform location", "XYZ(t)" }) {
		usedNames[name] = true;
	}

	const int extraBytes = header.recordLength - baseRecordLength(header.pointDataFormat);
	int sourceOffset = 0;

	for (auto& vlr : header.vlrs) {
		if (vlr.recordID != 4 || strncmp(vlr.userID, "LASF_Spec", sizeof(vlr.userID)) != 0) continue;

		auto& extraData = vlr.data;
		constexpr int recordSize = 192;
		int numExtraAttributes = extraData.size() / recordSize;

		for (int i = 0; i < numExtraAttributes; i++) {

			int offset = i * recordSize;
			uint8_t type = extraData[offset + 2];
			uint8_t options = extraData[offset + 3];

			if (type == 0) {
				// bytes without a meaning: here the options are their number
				sourceOffset += options;
				continue;
			}

			auto text = [&extraData](int start) {
				auto chars = reinterpret_cast<const char*>(extraData.data() + start);
				return string(chars, strnlen(chars, 32));
			};
			auto vector3 = [&extraData](int start, double fallback) {
				double values[3];
				memcpy(values, extraData.data() + start, sizeof(values));
				for (double& value : values) if (!std::isfinite(value)) value = fallback;
				return Vector3(values[0], values[1], values[2]);
			};

			string name = text(offset + 4);
			auto info = lasTypeInfo(type);
			int elementSize = getAttributeTypeSize(info.type);
			int size = info.numElements * elementSize;

			if (size == 0 || sourceOffset + size > extraBytes) {
				logger::WARN("The description of the extra bytes does not match the records: \"" + name + "\" and what follows it are left out.");
				return attributes;
			}

			if (name.empty()) name = "extra";
			while (usedNames.count(name) > 0) name += " (extra)";
			usedNames[name] = true;

			bool isInt64 = info.type == AttributeType::INT64 || info.type == AttributeType::UINT64;
			Attribute attribute(name, size, info.numElements, elementSize, isInt64 ? AttributeType::DOUBLE : info.type);
			attribute.sourceType = info.type;
			attribute.description = text(offset + 160);
			if ((options & 0b01000) != 0) attribute.scale = vector3(offset + 112, 1.0);
			if ((options & 0b10000) != 0) attribute.offset = vector3(offset + 136, 0.0);
			attribute.sourceOffset = sourceOffset;
			attributes.push_back(attribute);

			sourceOffset += size;
		}
	}

	return attributes;
}


inline vector<Attribute> computeOutputAttributes(LasHeader& header) {
	auto format = header.pointDataFormat;

	Attribute xyz("position", 12, 3, 4, AttributeType::INT32);
	Attribute intensity("intensity", 2, 1, 2, AttributeType::UINT16);
	Attribute returns("returns", 1, 1, 1, AttributeType::UINT8);
	Attribute returnNumber("return number", 1, 1, 1, AttributeType::UINT8);
	Attribute numberOfReturns("number of returns", 1, 1, 1, AttributeType::UINT8);
	Attribute classification("classification", 1, 1, 1, AttributeType::UINT8);
	Attribute scanAngleRank("scan angle rank", 1, 1, 1, AttributeType::INT8);
	Attribute userData("user data", 1, 1, 1, AttributeType::UINT8);
	Attribute pointSourceId("point source id", 2, 1, 2, AttributeType::UINT16);
	Attribute gpsTime("gps-time", 8, 1, 8, AttributeType::DOUBLE);
	Attribute rgb("rgb", 6, 3, 2, AttributeType::UINT16);
	Attribute NIR("NIR", 2, 1, 2, AttributeType::UINT16);
	// LAS 1.4's byte of flags, in every format: see the handler in chunker_countsort_laszip.cpp.
	Attribute classificationFlags("classification flags", 1, 1, 1, AttributeType::UINT8);
	Attribute scanAngle("scan angle", 2, 1, 2, AttributeType::INT16);

	vector<Attribute> list;

	// The waveforms of formats 4 and 5 are in records or files of their own, which the octree leaves behind.
	if (format == 0) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classification, classificationFlags, scanAngleRank, userData, pointSourceId };
	} else if (format == 1) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classification, classificationFlags, scanAngleRank, userData, pointSourceId, gpsTime };
	} else if (format == 2) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classification, classificationFlags, scanAngleRank, userData, pointSourceId, rgb };
	} else if (format == 3) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classification, classificationFlags, scanAngleRank, userData, pointSourceId, gpsTime, rgb };
	} else if (format == 4) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classification, classificationFlags, scanAngleRank, userData, pointSourceId, gpsTime };
	} else if (format == 5) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classification, classificationFlags, scanAngleRank, userData, pointSourceId, gpsTime, rgb };
	} else if (format == 6) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classificationFlags, classification, userData, scanAngle, pointSourceId, gpsTime };
	} else if (format == 7) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classificationFlags, classification, userData, scanAngle, pointSourceId, gpsTime, rgb };
	} else if (format == 8) {
		list = { xyz, intensity, returnNumber, numberOfReturns, classificationFlags, classification, userData, scanAngle, pointSourceId, gpsTime, rgb, NIR };
	} else {
		logger::ERROR("LAS point format " + std::to_string(int(format)) + " is not supported.");

		exit(123);
	}

	vector<Attribute> extraAttributes = parseExtraAttributes(header);

	list.insert(list.end(), extraAttributes.begin(), extraAttributes.end());

	return list;
}

inline Attributes computeOutputAttributes(vector<Source>& sources, vector<string> requestedAttributes, double coordinateStep = 0.0) {
	// TODO: a bit wasteful to iterate over source files and load headers twice

	Vector3 scaleMin = { Infinity, Infinity, Infinity };
	//Vector3 offset = { Infinity, Infinity, Infinity};
	Vector3 min = { Infinity, Infinity, Infinity };
	Vector3 max = { -Infinity, -Infinity, -Infinity };
	Vector3 scale, offset;
	// The step and offset of each file, by axis.
	vector<std::pair<double, double>> gridsX, gridsY, gridsZ;

	vector<Attribute> fullAttributeList;
	unordered_map<string, int> acceptedAttributeNames;

	// compute scale and offset from all sources
	{
		mutex mtx;
		for_each(sources.begin(), sources.end(), [&mtx, &sources, &scaleMin, &gridsX, &gridsY, &gridsZ, &min, &max, requestedAttributes, &fullAttributeList, &acceptedAttributeNames](Source source) {

			auto header = loadLasHeader(source.path);

			vector<Attribute> attributes = computeOutputAttributes(header);

			mtx.lock();

			for (auto& attribute : attributes) {
				bool alreadyAdded = acceptedAttributeNames.find(attribute.name) != acceptedAttributeNames.end();

				if (!alreadyAdded) {
					fullAttributeList.push_back(attribute);
					acceptedAttributeNames[attribute.name] = 1;
				}
			}

			gridsX.push_back({ header.scale.x, header.offset.x });
			gridsY.push_back({ header.scale.y, header.offset.y });
			gridsZ.push_back({ header.scale.z, header.offset.z });

			scaleMin.x = std::min(scaleMin.x, header.scale.x);
			scaleMin.y = std::min(scaleMin.y, header.scale.y);
			scaleMin.z = std::min(scaleMin.z, header.scale.z);

			min.x = std::min(min.x, header.min.x);
			min.y = std::min(min.y, header.min.y);
			min.z = std::min(min.z, header.min.z);

			max.x = std::max(max.x, header.max.x);
			max.y = std::max(max.y, header.max.y);
			max.z = std::max(max.z, header.max.z);

			mtx.unlock();
			});

		const Vector3 scaleOfFiles = scaleMin;
		scaleMin.x = std::max(scaleMin.x, coordinateStep);
		scaleMin.y = std::max(scaleMin.y, coordinateStep);
		scaleMin.z = std::max(scaleMin.z, coordinateStep);

		auto scaleOffset = computeScaleOffset(min, max, scaleMin);
		scale = scaleOffset.scale;
		offset = scaleOffset.offset;

		// Not a coarser grid: it begins at the corner of the octree, so that no place is outside.
		// Files whose grids do not nest (feet and metres, offsets a fraction of a step apart) cannot all
		// keep their coordinates: the grid then begins at the corner, and points move by up to half a step.
		if (scale.x == scaleOfFiles.x && gridsNest(gridsX, scale.x)) offset.x = alignToSource(min.x, gridsX[0].second, scale.x);
		if (scale.y == scaleOfFiles.y && gridsNest(gridsY, scale.y)) offset.y = alignToSource(min.y, gridsY[0].second, scale.y);
		if (scale.z == scaleOfFiles.z && gridsNest(gridsZ, scale.z)) offset.z = alignToSource(min.z, gridsZ[0].second, scale.z);
		bool nest = (scale.x != scaleOfFiles.x || gridsNest(gridsX, scale.x))
			&& (scale.y != scaleOfFiles.y || gridsNest(gridsY, scale.y))
			&& (scale.z != scaleOfFiles.z || gridsNest(gridsZ, scale.z));
		if (sources.size() > 1 && !nest) {
			logger::WARN("The files' grids of coordinates do not nest: points can move by up to half a step of " + scale.toString());
		}

		// The grid is numbered from below the corner, by whole steps of its own, at least two and at least
		// two steps of the coarsest file: a point that a header's box leaves out by up to 1.5 steps of its
		// file (boxes rounded to fewer digits) keeps its coordinates and an index of at least 0. Only the
		// numbering moves, not the grid. With one file these are two steps; with files much coarser than the
		// finest, a cloud near 2^31 steps can then have points whose index does not fit, which are reported.
		auto stepsBelow = [](const vector<std::pair<double, double>>& grids, double step) {
			double coarsest = 0.0;
			for (auto [fileStep, fileOffset] : grids) coarsest = std::max(coarsest, fileStep);
			return std::max(2.0, std::ceil(2.0 * coarsest / step - 1e-9));
		};
		offset.x -= stepsBelow(gridsX, scale.x) * scale.x;
		offset.y -= stepsBelow(gridsY, scale.y) * scale.y;
		offset.z -= stepsBelow(gridsZ, scale.z) * scale.z;

		if (scaleMin.x != scale.x || scaleMin.y != scale.y || scaleMin.z != scale.z) {
			GENERATE_WARN_MESSAGE << "scale/offset/bounding box were adjusted. "
				<< "new scale: " << scale.toString() << ", "
				<< "new offset: " << offset.toString() << endl;
		}
	}

	// filter down to optionally specified attributes
	vector<Attribute> filteredAttributeList = fullAttributeList;
	if (requestedAttributes.size() > 0) {
		auto should = requestedAttributes;
		auto is = fullAttributeList;

		// always add position
		should.insert(should.begin(), { "position" });

		vector<Attribute> filtered;

		for (string name : should) {
			auto it = find_if(is.begin(), is.end(), [name](auto& value) {
				return value.name == name;
				});

			if (it != is.end()) {
				filtered.push_back(*it);
			}
		}

		filteredAttributeList = filtered;
	}

	auto attributes = Attributes(filteredAttributeList);
	attributes.posScale = scale;
	attributes.posOffset = offset;



	// { // print infos

	// 	cout << endl << "output attributes: " << endl;

	// 	int c0 = 30;
	// 	int c1 = 10;
	// 	int c2 = 8;
	// 	int ct = c0 + c1 + c2;

	// 	cout << rightPad("name", c0) << leftPad("offset", c1) << leftPad("size", c2) << endl;
	// 	cout << string(ct, '=') << endl;

	// 	int offset = 0;
	// 	for (auto attribute : attributes.list) {
	// 		cout << rightPad(attribute.name, c0)
	// 			<< leftPad(formatNumber(offset), c1)
	// 			<< leftPad(formatNumber(attribute.size), c2)
	// 			<< endl;

	// 		offset += attribute.size;
	// 	}
	// 	cout << string(ct, '=') << endl;

	// 	//cout << "bytes per point: " << attributes.bytes << endl;
	// 	cout << leftPad(formatNumber(attributes.bytes), ct) << endl;
	// 	cout << string(ct, '=') << endl;

	// 	//exit(1234);
	// }

	return attributes;
}

inline string toString(Attributes& attributes){

	stringstream ss;

	ss << endl << "output attributes: " << endl;

	int c0 = 30;
	int c1 = 10;
	int c2 = 8;
	int ct = c0 + c1 + c2;

	ss << rightPad("name", c0) << leftPad("offset", c1) << leftPad("size", c2) << endl;
	ss << string(ct, '=') << endl;

	int offset = 0;
	for (auto attribute : attributes.list) {
		ss << rightPad(attribute.name, c0)
			<< leftPad(formatNumber(offset), c1)
			<< leftPad(formatNumber(attribute.size), c2)
			<< endl;

		offset += attribute.size;
	}
	ss << string(ct, '=') << endl;

	//cout << "bytes per point: " << attributes.bytes << endl;
	ss << leftPad(formatNumber(attributes.bytes), ct) << endl;
	ss << string(ct, '=') << endl;

	return ss.str();
}



