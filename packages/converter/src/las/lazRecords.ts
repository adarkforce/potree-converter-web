import { BASE_RECORD_LENGTHS, VLR_HEADER_BYTES } from "./lasFormats.js";
import type { LasHeader } from "./lasHeader.js";
import { UnsupportedFileError } from "../errors.js";

const LASZIP_USER_ID = "laszip encoded";
const LASZIP_RECORD_ID = 22204;
const POINTWISE = 1;
const CHUNKED = 2;
const LAYERED = 3;
const VARIABLE_CHUNKS = 0xffffffff;
/** The LASzip record: compressor u16 at 0, chunk size u32 at 12, item count u16 at 32, then the items. */
const ITEMS_START = 34;
/** An item: type u16, size u16, version u16. */
const ITEM_BYTES = 6;
/** LASzip's arithmetic coder spends at least some 1/20,000 of a bit on a point: no file holds more than this. */
const MAX_POINTS_PER_BYTE = 2 ** 18;

/** LASzip's item types and sizes for each point format, without the extra bytes. */
const ITEMS_BY_FORMAT: readonly (readonly (readonly [
  type: number,
  size: number,
])[])[] = [
  [[6, 20]],
  [
    [6, 20],
    [7, 8],
  ],
  [
    [6, 20],
    [8, 6],
  ],
  [
    [6, 20],
    [7, 8],
    [8, 6],
  ],
  [
    [6, 20],
    [7, 8],
    [9, 29],
  ],
  [
    [6, 20],
    [7, 8],
    [8, 6],
    [9, 29],
  ],
  [[10, 30]],
  [
    [10, 30],
    [11, 6],
  ],
  [
    [10, 30],
    [12, 8],
  ],
];
const EXTRA_BYTES_ITEM = 0;
const EXTRA_BYTES_ITEM_LAYERED = 14;

const damaged = (reason: string) =>
  new UnsupportedFileError(
    "damaged-file",
    `This LAZ file is damaged: ${reason}.`,
  );

/**
 * Checks the record that says how the points are compressed. LASzip builds its
 * decompressors from it without comparing it to the point format.
 */
export function checkLazRecords(
  records: ArrayBuffer,
  header: LasHeader,
  fileSize: number,
): void {
  const laszip = findLaszip(new DataView(records));
  if (!laszip || laszip.byteLength < ITEMS_START)
    throw damaged("it does not say how its points are compressed");
  const compressor = laszip.getUint16(0, true);
  const chunkSize = laszip.getUint32(12, true);
  const layered = header.pointFormat >= 6;
  if (
    layered
      ? compressor !== LAYERED
      : compressor !== POINTWISE && compressor !== CHUNKED
  ) {
    throw damaged(
      `its compression does not match point format ${header.pointFormat}`,
    );
  }
  if (!itemsMatch(laszip, header, layered))
    throw damaged(
      `its compressed points do not match point format ${header.pointFormat}`,
    );

  const dataBytes = fileSize - header.pointDataOffset;
  const fixedChunks = compressor !== POINTWISE && chunkSize !== VARIABLE_CHUNKS;
  // Every chunk starts with a whole point.
  const limit = fixedChunks
    ? Math.ceil(dataBytes / header.recordLength) * chunkSize
    : dataBytes * MAX_POINTS_PER_BYTE;
  if (header.points > limit) {
    throw damaged(
      `its header announces ${header.points.toLocaleString("en-US")} points, more than it can hold`,
    );
  }
}

function itemsMatch(
  laszip: DataView,
  header: LasHeader,
  layered: boolean,
): boolean {
  const extraBytes =
    header.recordLength - (BASE_RECORD_LENGTHS[header.pointFormat] ?? 0);
  const extra = [
    layered ? EXTRA_BYTES_ITEM_LAYERED : EXTRA_BYTES_ITEM,
    extraBytes,
  ] as const;
  const expected = [
    ...(ITEMS_BY_FORMAT[header.pointFormat] ?? []),
    ...(extraBytes > 0 ? [extra] : []),
  ];
  if (
    laszip.getUint16(32, true) !== expected.length ||
    laszip.byteLength < ITEMS_START + expected.length * ITEM_BYTES
  )
    return false;
  return expected.every(([type, size], index) => {
    const item = ITEMS_START + index * ITEM_BYTES;
    const version = laszip.getUint16(item + 4, true);
    return (
      laszip.getUint16(item, true) === type &&
      laszip.getUint16(item + 2, true) === size &&
      (layered
        ? version === 3 || version === 4
        : version === 1 || version === 2)
    );
  });
}

/** The data of the LASzip record, or null. Files written in its compatibility mode have another record with the same number. */
function findLaszip(records: DataView): DataView | null {
  for (let start = 0; start + VLR_HEADER_BYTES <= records.byteLength;) {
    const length = records.getUint16(start + 20, true);
    const data = start + VLR_HEADER_BYTES;
    const isLaszip =
      records.getUint16(start + 18, true) === LASZIP_RECORD_ID &&
      userId(records, start) === LASZIP_USER_ID;
    if (isLaszip && data + length <= records.byteLength) {
      return new DataView(records.buffer, data, length);
    }
    start = data + length;
  }
  return null;
}

function userId(records: DataView, start: number): string {
  return String.fromCharCode(
    ...new Uint8Array(records.buffer, records.byteOffset + start + 2, 16),
  ).replace(/\0.*$/s, "");
}
