import { BASE_RECORD_LENGTHS, VLR_HEADER_BYTES } from "./lasFormats.js";
import { checkLazRecords } from "./lazRecords.js";
import { UnsupportedFileError } from "../errors.js";

/** The fields of a LAS/LAZ header that decide whether, and how, a file can be converted. */
export type LasHeader = {
  /** "1.0" to "1.4". */
  readonly version: string;
  /** LAS point data record format, 0 to 10. */
  readonly pointFormat: number;
  readonly recordLength: number;
  readonly points: number;
  /** Where the header ends and the variable length records begin. */
  readonly headerSize: number;
  readonly pointDataOffset: number;
  /** LASzip compressed (LAZ). */
  readonly compressed: boolean;
};

const HEADER_BYTES = 375;
const MIN_HEADER_BYTES = 227;
/** "LASF", read as a big-endian u32. */
const SIGNATURE = 0x4c415346;
/** Where each field starts in the header, in bytes. The bounds go max x, min x, max y, and so on. */
const FIELD = {
  versionMajor: 24,
  versionMinor: 25,
  headerSize: 94,
  pointDataOffset: 96,
  recordCount: 100,
  pointFormat: 104,
  recordLength: 105,
  legacyPointCount: 107,
  scale: 131,
  offset: 155,
  maxX: 179,
  minX: 187,
  pointCount: 247,
} as const;
const MAX_POINT_FORMAT = BASE_RECORD_LENGTHS.length - 1;

/** LASzip finds a point by a number of 32 bits. */
const MAX_POINTS = 2 ** 32 - 1;

const damaged = (reason: string) =>
  new UnsupportedFileError("damaged-file", `This file is damaged: ${reason}.`);

/**
 * Reads and checks a header. The converter's C++ trusts these numbers to size
 * its memory, so a file whose header cannot be true is refused here.
 */
export async function readLasHeader(file: Blob): Promise<LasHeader> {
  const header = parseLasHeader(
    await file.slice(0, HEADER_BYTES).arrayBuffer(),
    file.size,
  );
  if (header.compressed) {
    checkLazRecords(
      await file.slice(header.headerSize, header.pointDataOffset).arrayBuffer(),
      header,
      file.size,
    );
  }
  if (header.points > MAX_POINTS) {
    throw new UnsupportedFileError(
      "too-many-points",
      `This file has ${header.points.toLocaleString("en-US")} points. Files of up to ${MAX_POINTS.toLocaleString("en-US")} points are supported.`,
    );
  }
  return header;
}

/**
 * Parses and checks a header from the first 375 bytes of a file, or fewer from
 * a LAS 1.0 to 1.3 file: for bytes that are not a Blob, such as the start of a
 * download. Pass `Infinity` as `fileSize` when it is not known yet. Throws
 * UnsupportedFileError before any expensive work starts.
 */
export function parseLasHeader(
  bytes: ArrayBuffer,
  fileSize: number,
): LasHeader {
  const view = new DataView(bytes);
  if (view.byteLength < MIN_HEADER_BYTES || view.getUint32(0) !== SIGNATURE) {
    throw new UnsupportedFileError("not-las", "This is not a LAS or LAZ file.");
  }
  const major = view.getUint8(FIELD.versionMajor);
  const minor = view.getUint8(FIELD.versionMinor);
  if (major !== 1 || minor > 4)
    throw new UnsupportedFileError(
      "las-version",
      `LAS ${major}.${minor} is not supported. Versions 1.0 to 1.4 are.`,
    );

  // LASzip marks a compressed file in the two high bits of the point format.
  const formatByte = view.getUint8(FIELD.pointFormat);
  const pointFormat = formatByte & 0x3f;
  if (pointFormat > MAX_POINT_FORMAT) {
    throw new UnsupportedFileError(
      "point-format",
      `LAS point format ${pointFormat} is not supported. Formats 0 to ${MAX_POINT_FORMAT} are.`,
    );
  }

  const extendedPoints =
    minor >= 4 && view.byteLength >= FIELD.pointCount + 8
      ? Number(view.getBigUint64(FIELD.pointCount, true))
      : 0;
  const header: LasHeader = {
    version: `${major}.${minor}`,
    pointFormat,
    recordLength: view.getUint16(FIELD.recordLength, true),
    points: Math.max(
      extendedPoints,
      view.getUint32(FIELD.legacyPointCount, true),
    ),
    headerSize: view.getUint16(FIELD.headerSize, true),
    pointDataOffset: view.getUint32(FIELD.pointDataOffset, true),
    compressed: (formatByte & 0xc0) !== 0,
  };
  if (header.points === 0)
    throw new UnsupportedFileError("no-points", "This file has no points.");
  checkLayout(header, view.getUint32(FIELD.recordCount, true), fileSize);
  checkCoordinates(view);
  return header;
}

function checkLayout(
  header: LasHeader,
  records: number,
  fileSize: number,
): void {
  const { headerSize, pointDataOffset, recordLength, pointFormat, points } =
    header;
  if (headerSize < MIN_HEADER_BYTES || pointDataOffset < headerSize)
    throw damaged("its header does not say where the points are");
  if (pointDataOffset >= fileSize)
    throw new UnsupportedFileError(
      "incomplete-file",
      "This file is incomplete: it ends before its points.",
    );
  if (records * VLR_HEADER_BYTES > pointDataOffset)
    throw damaged("its header announces more records than it has room for");
  if (recordLength < (BASE_RECORD_LENGTHS[pointFormat] ?? 0))
    throw damaged(`its points are too short for format ${pointFormat}`);
  if (
    !header.compressed &&
    pointDataOffset + points * recordLength > fileSize
  ) {
    const present = Math.floor((fileSize - pointDataOffset) / recordLength);
    throw new UnsupportedFileError(
      "incomplete-file",
      `This file is incomplete: its header announces ${points.toLocaleString("en-US")} points, ` +
        `but it holds only ${present.toLocaleString("en-US")}.`,
    );
  }
}

/** The scale, the offset and the bounding box, one axis after the other. */
function checkCoordinates(view: DataView): void {
  for (let axis = 0; axis < 3; axis++) {
    const scale = view.getFloat64(FIELD.scale + axis * 8, true);
    const offset = view.getFloat64(FIELD.offset + axis * 8, true);
    const max = view.getFloat64(FIELD.maxX + axis * 16, true);
    const min = view.getFloat64(FIELD.minX + axis * 16, true);
    if (scale < 0)
      throw new UnsupportedFileError(
        "damaged-file",
        "This file has a negative coordinate scale, which is not supported.",
      );
    // Coordinates are 32-bit integers times the scale, plus the offset.
    const reach = scale * 2 ** 32;
    if (!(scale > 0) || !Number.isFinite(reach + Math.abs(offset)))
      throw damaged("the scale or the offset of its coordinates is not valid");
    if (!(max >= min) || max - min > reach) {
      throw new UnsupportedFileError(
        "damaged-file",
        "The bounding box written in the header of this file is not valid, and the octree is built from that box. " +
          "It can be repaired, for example with lasinfo -repair_bb.",
      );
    }
  }
}
