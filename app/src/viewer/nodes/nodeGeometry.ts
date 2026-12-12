import * as THREE from "three";
import {
  CELLS_AT,
  CLASSES_AT,
  WORDS,
  WORDS_WITH_COLOUR,
  type Packed,
  type Vertices,
} from "../../points/decoder.js";
import { sampleOf } from "../../points/pointSample.js";
import type { Loaded } from "./nodePoints.js";

/** potree-core's shader reads these from the four numbers that the decoder makes of each point. */
const OTHERS = [
  "intensity",
  "classification",
  "returnNumber",
  "numberOfReturns",
];
/** With WebGPU the page keeps so many points of each node, and more of the first one, which stands for the whole cloud. */
const SAMPLE = 150;
const SAMPLE_OF_ALL = 20_000;
const CLASS_WORDS = CELLS_AT - CLASSES_AT;

type Kept = { readonly classes: Uint32Array; readonly every: number };

/** For WebGL: the GPU keeps all of it, and the page only the places, which picking needs. */
export function geometryOf(
  { pieces }: Loaded,
  coloured: boolean,
): THREE.BufferGeometry {
  const all = pieces.flatMap((piece) =>
    "vertices" in piece ? [piece.vertices] : [],
  );
  const joined = <K extends keyof Vertices>(
    name: K,
    Kind: new (length: number) => Vertices[K],
  ) => {
    if (all.length === 1) return all[0]![name];
    const result = new Kind(
      all.reduce((sum, vertices) => sum + vertices[name].length, 0),
    );
    let at = 0;
    for (const { [name]: part } of all) {
      result.set(part, at);
      at += part.length;
    }
    return result;
  };
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.BufferAttribute(joined("places", Float32Array), 3),
  );
  if (coloured)
    geometry.setAttribute(
      "rgba",
      keptOnGpuOnly(
        new THREE.BufferAttribute(
          new Uint8Array(joined("colours", Uint32Array).buffer),
          4,
          true,
        ),
      ),
    );
  const others = keptOnGpuOnly(
    new THREE.InterleavedBuffer(joined("others", Uint16Array), OTHERS.length),
  );
  OTHERS.forEach((name, column) =>
    geometry.setAttribute(
      name,
      new THREE.InterleavedBufferAttribute(others, 1, column),
    ),
  );
  return remember(geometry, pieces, 1);
}

/** For WebGPU: the points are on the GPU, and the page only has a sample. */
export function sampleGeometry(
  { pieces, frame }: Loaded,
  coloured: boolean,
  isFirst: boolean,
): THREE.BufferGeometry {
  const { places, intensities, every } = sampleOf(
    pieces,
    frame,
    coloured ? WORDS_WITH_COLOUR : WORDS,
    isFirst ? SAMPLE_OF_ALL : SAMPLE,
  );
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(places, 3));
  if (isFirst)
    geometry.setAttribute(
      "intensity",
      new THREE.BufferAttribute(intensities, 1),
    );
  return remember(geometry, pieces, every);
}

function remember(
  geometry: THREE.BufferGeometry,
  pieces: readonly Packed[],
  every: number,
): THREE.BufferGeometry {
  const classes = new Uint32Array(CLASS_WORDS);
  for (const { summary } of pieces)
    for (let i = 0; i < CLASS_WORDS; i++)
      classes[i]! |= summary[CLASSES_AT + i]!;
  geometry.userData = { classes, every } satisfies Kept;
  return geometry;
}

/** Each place that the page has of a node stands for so many points. */
export function pointsForEach(geometry: THREE.BufferGeometry): number {
  return (geometry.userData as Partial<Kept>).every ?? 1;
}

/** The classes among the points of some nodes, in order. */
export function classesOf(
  geometries: Iterable<THREE.BufferGeometry>,
): number[] {
  const all = new Uint32Array(CLASS_WORDS);
  for (const { userData } of geometries)
    (userData as Partial<Kept>).classes?.forEach((bits, i) => {
      all[i]! |= bits;
    });
  return Array.from({ length: CLASS_WORDS * 32 }, (_, value) => value).filter(
    (value) => (all[value >> 5]! >>> (value & 31)) & 1,
  );
}

/** The objects of a node and of the children that are known with it, of which 7 KB were measured, and the cells that say how dense it is. */
const NODE_BYTES = 8_000 + 10_000;

/** What a node takes: in the page for as long as it is kept, and with WebGL on the GPU once it has been drawn. */
export function bytesOf(geometry: THREE.BufferGeometry, onGpu = true): number {
  const position = geometry.getAttribute("position").array.byteLength;
  if (!onGpu) return NODE_BYTES + position;
  const buffers = new Set(
    Object.values(geometry.attributes).map((attribute) =>
      "isInterleavedBufferAttribute" in attribute ? attribute.data : attribute,
    ),
  );
  return [...buffers].reduce(
    (sum, { array }) => sum + array.byteLength,
    NODE_BYTES + position,
  );
}

function keptOnGpuOnly<
  T extends THREE.BufferAttribute | THREE.InterleavedBuffer,
>(buffer: T): T {
  const { constructor } = buffer.array;
  return buffer.onUpload(() => {
    buffer.array = new (constructor as Float32ArrayConstructor)(0);
  }) as T;
}
