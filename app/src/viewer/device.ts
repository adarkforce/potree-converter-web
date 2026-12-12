export type Device = {
  /** In GB. Only Chrome and Edge tell. */
  readonly memory: number | undefined;
  readonly cores: number;
  /** A phone or a tablet. */
  readonly touch: boolean;
};

/** What the viewer may take from the device, however large the cloud. */
export type Limits = {
  /** Points drawn at once, when the viewer decides. */
  readonly points: {
    readonly least: number;
    readonly first: number;
    readonly most: number;
  };
  /** Of all nodes in memory, the page's and the GPU's together. */
  readonly bytes: number;
  /** Of the picture. Each takes about 30 bytes of the GPU. */
  readonly pixels: number;
  readonly decoders: number;
  /** Nodes on their way at the same time. */
  readonly requests: number;
};

/** Twice the positions (here and on the GPU), the colour and the other attributes, and something for the nodes themselves. */
const BYTES_PER_POINT = 40;
/** However little the device has, or however often its GPU has given up: a small window is still drawn sharp, with 600,000 points. */
const LEAST_BYTES = 48e6;
const LEAST_PIXELS = 1.5e6;
/** Of the nodes in memory, the part that may be on screen. The others are around it, or where the camera was. */
const SHOWN_PART = 0.5;

export function thisDevice(): Device {
  return {
    memory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    cores: navigator.hardwareConcurrency || 4,
    touch: matchMedia("(pointer: coarse)").matches,
  };
}

/** Of memory: what the browser says, or a usual amount for the kind of device. */
function gigabytesOf({ memory, touch }: Device): number {
  return memory ?? (touch ? 4 : 8);
}

/** Careful values to begin with. How fast the device really draws is seen while it does. */
export function limitsOf(device: Device): Limits {
  const { cores, touch } = device;
  const gigabytes = gigabytesOf(device);
  const bytes = Math.min(
    800e6,
    Math.max(LEAST_BYTES, gigabytes * (touch ? 48e6 : 100e6)),
  );
  const most = (bytes * SHOWN_PART) / BYTES_PER_POINT;
  const first = touch ? 600_000 : cores >= 8 ? 2_000_000 : 1_000_000;
  return {
    points: { least: 250_000, first: Math.min(first, most), most },
    bytes,
    pixels: touch || gigabytes <= 4 ? 3e6 : 10e6,
    decoders: Math.min(6, Math.max(1, Math.floor(cores / 2))),
    requests: touch || cores < 8 ? 8 : 12,
  };
}

/**
 * With WebGPU the GPU keeps 12 to 16 bytes a point, in whole pages. The page keeps a few kilobytes of each node, which are many where nodes are small.
 * At least this much: measured, 13 to 17 in a country, 23 to 29 in a file of 2 million points converted here, 33 in the endless octree.
 */
const GPU_BYTES_PER_POINT = 20;
const GPU_SHOWN_PART = 0.55;
const MOST_POINTS = 50e6;

/** The person, or their line, asks for few downloads. */
export function isFrugal(): boolean {
  const { connection } = navigator as Navigator & {
    connection?: { readonly saveData?: boolean; readonly type?: string };
  };
  return connection?.saveData === true || connection?.type === "cellular";
}

/** More than a screen can show, when the view is full. What the view does not need is not loaded, whatever the number. */
export function gpuLimitsOf(device: Device): Limits {
  const { touch } = device;
  const limits = limitsOf(device);
  const bytes = Math.max(
    LEAST_BYTES,
    Math.min(2e9, gigabytesOf(device) * (touch ? 30e6 : 80e6)),
  );
  const most = Math.min(
    MOST_POINTS,
    (bytes * GPU_SHOWN_PART) / GPU_BYTES_PER_POINT,
  );
  return {
    ...limits,
    bytes,
    requests: touch || device.cores < 8 ? 12 : 32,
    points: { least: limits.points.least, first: most, most },
  };
}

/** How many points a moving frame on the GPU has before its time is measured: the careful number, halved with everything else after the GPU has given up. */
export function gpuStartOf(limits: Limits, device: Device): number {
  const { least, first } = limitsOf(device).points;
  return Math.max(
    least,
    first * Math.min(1, limits.bytes / gpuLimitsOf(device).bytes),
  );
}

/** The bytes that so many points on screen need, with those around them. `measured`: what a point of this cloud takes so far, 0 when not known. */
export function bytesFor(points: number, measured = 0): number {
  return (points * Math.max(GPU_BYTES_PER_POINT, measured)) / GPU_SHOWN_PART;
}

export function pointsFor(bytes: number, measured = 0): number {
  return (bytes * GPU_SHOWN_PART) / Math.max(GPU_BYTES_PER_POINT, measured);
}

/** After the GPU has given up: half of everything, down to what any device has. */
export function halved(limits: Limits): Limits {
  const { least, first, most } = limits.points;
  const bytes = Math.max(LEAST_BYTES, limits.bytes / 2);
  return {
    ...limits,
    bytes,
    pixels: Math.max(LEAST_PIXELS, limits.pixels / 2),
    points: {
      least,
      first: Math.max(least, first / 2),
      most: most * (bytes / limits.bytes),
    },
  };
}
