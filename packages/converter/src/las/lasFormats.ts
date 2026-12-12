/** Bytes of a record of LAS point formats 0 to 8, without extra bytes. */
export const BASE_RECORD_LENGTHS: readonly number[] = [
  20, 28, 26, 34, 57, 63, 30, 36, 38,
];
/** Of a variable length record, without its data. */
export const VLR_HEADER_BYTES = 54;
