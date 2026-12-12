//! What a point becomes: a place in steps along a box, and its attributes, in three or four words of 32 bits.
//! The shaders of app/src/viewer/gpu read them.

/// Steps of a coordinate along the box: 21 bits.
const LAST_STEP: f64 = 2_097_151.0;
/// Cells along the node's side, in which points are counted.
const CELLS: f32 = 32.0;
const ALL_CELLS: usize = 32 * 32 * 32;

/// How whole numbers in a file become steps, and steps become cells.
#[derive(Clone, Copy)]
pub struct Frame {
    /// Of the file's numbers: steps = number * scale + shift.
    pub scale: [f64; 3],
    pub shift: [f64; 3],
    /// Of the steps: cell = step * per_step + first.
    pub per_step: [f32; 3],
    pub first: [f32; 3],
}

impl Frame {
    /// The steps, the cell's number in Morton order, and whether the point was outside the frame. What is outside goes to the edge.
    #[cfg(not(target_feature = "simd128"))]
    #[inline(always)]
    fn locate(&self, place: [i32; 3]) -> ([u32; 3], usize, bool) {
        let mut steps = [0u32; 3];
        let mut cell = 0usize;
        let mut outside = false;
        for axis in 0..3 {
            let value = f64::from(place[axis]) * self.scale[axis] + self.shift[axis] + 0.5;
            outside |= !(value >= 0.0 && value < LAST_STEP + 1.0);
            steps[axis] = value.max(0.0).min(LAST_STEP) as u32;
            let at = (steps[axis] as f32 * self.per_step[axis] + self.first[axis])
                .max(0.0)
                .min(CELLS - 1.0) as usize;
            cell |= usize::from(SPREAD[at & 31]) << (2 - axis);
        }
        (steps, cell, outside)
    }

    #[cfg(target_feature = "simd128")]
    #[inline(always)]
    fn locate(&self, [x, y, z]: [i32; 3]) -> ([u32; 3], usize, bool) {
        use core::arch::wasm32::*;
        let steps_of = |places, scale: [f64; 2], shift: [f64; 2]| {
            let value = f64x2_add(
                f64x2_mul(f64x2_convert_low_i32x4(places), f64x2(scale[0], scale[1])),
                f64x2(shift[0] + 0.5, shift[1] + 0.5),
            );
            // Not inside: below the first step, past the last, or not a number.
            let inside = v128_and(
                f64x2_ge(value, f64x2_splat(0.0)),
                f64x2_lt(value, f64x2_splat(LAST_STEP + 1.0)),
            );
            (
                u32x4_trunc_sat_f64x2_zero(f64x2_pmin(f64x2_splat(LAST_STEP), value)),
                inside,
            )
        };
        let [(first, inside_first), (last, inside_last)] = [
            steps_of(
                i32x4(x, y, 0, 0),
                [self.scale[0], self.scale[1]],
                [self.shift[0], self.shift[1]],
            ),
            steps_of(
                i32x4(z, 0, 0, 0),
                [self.scale[2], 0.0],
                [self.shift[2], 0.0],
            ),
        ];
        let outside = !i64x2_all_true(v128_and(inside_first, inside_last));
        let steps = i64x2_shuffle::<0, 2>(first, last);
        let (per, start) = (self.per_step, self.first);
        let cells = f32x4_add(
            f32x4_mul(
                f32x4_convert_u32x4(steps),
                f32x4(per[0], per[1], per[2], 0.0),
            ),
            f32x4(start[0], start[1], start[2], 0.0),
        );
        let cells = u32x4_trunc_sat_f32x4(f32x4_pmin(f32x4_splat(CELLS - 1.0), cells));
        let spread = |at: u32| usize::from(SPREAD[(at & 31) as usize]);
        let cell = spread(u32x4_extract_lane::<0>(cells)) << 2
            | spread(u32x4_extract_lane::<1>(cells)) << 1
            | spread(u32x4_extract_lane::<2>(cells));
        (
            [
                u32x4_extract_lane::<0>(steps),
                u32x4_extract_lane::<1>(steps),
                u32x4_extract_lane::<2>(steps),
            ],
            cell,
            outside,
        )
    }
}

#[derive(Clone, Copy, Default)]
/// Of a point, besides its place.
pub struct Attributes {
    pub intensity: u16,
    pub class: u8,
    pub number: u8,
    pub of: u8,
}

/// Points of one node, or of a part of it.
pub struct Packed {
    frame: Frame,
    coloured: bool,
    pub words: Vec<u32>,
    /// A bit for each cell that has a point, in Morton order: each octant is a part of it, and eight that are one larger cell are a byte.
    cells: Vec<u8>,
    counts: [u32; 8],
    classes: [u32; 8],
    /// Points that were outside the frame, and were put on its faces.
    outside: u32,
    pub summary: Vec<u32>,
}

/// Two zeros before each of the five bits of a cell's place along one axis: that axis's share of the cell's Morton number.
const fn spread(value: u32) -> u16 {
    ((value & 1) | (value & 2) << 2 | (value & 4) << 4 | (value & 8) << 6 | (value & 16) << 8)
        as u16
}

const SPREAD: [u16; 32] = {
    let mut table = [0; 32];
    let mut i = 0;
    while i < 32 {
        table[i] = spread(i as u32);
        i += 1;
    }
    table
};

impl Packed {
    pub fn new(frame: Frame, coloured: bool, points: usize) -> Packed {
        Packed {
            frame,
            coloured,
            words: Vec::with_capacity(points * if coloured { 4 } else { 3 }),
            cells: vec![0; ALL_CELLS / 8],
            counts: [0; 8],
            classes: [0; 8],
            outside: 0,
            summary: Vec::new(),
        }
    }

    pub fn stride(&self) -> usize {
        if self.coloured { 4 } else { 3 }
    }

    #[inline(always)]
    pub fn push(&mut self, place: [i32; 3], attributes: Attributes, colour: u32) {
        let (steps, cell, outside) = self.frame.locate(place);
        self.outside += u32::from(outside);
        let [x, y, z] = steps;
        self.cells[cell >> 3] |= 1 << (cell & 7);
        self.counts[cell >> 12] += 1;
        self.classes[usize::from(attributes.class >> 5)] |= 1 << (attributes.class & 31);
        let rest = u32::from(attributes.intensity)
            | u32::from(attributes.class) << 16
            | u32::from(attributes.number.min(15)) << 24
            | u32::from(attributes.of.min(15)) << 28;
        if self.coloured {
            self.words
                .extend_from_slice(&[x | y << 21, y >> 11 | z << 10, rest, colour]);
        } else {
            self.words
                .extend_from_slice(&[x | y << 21, y >> 11 | z << 10, rest]);
        }
    }

    /// The points in each octant, a bit for each class, the cells, and how many points were outside the frame.
    pub fn summarize(&mut self) {
        self.summary.clear();
        self.summary.extend_from_slice(&self.counts);
        self.summary.extend_from_slice(&self.classes);
        self.summary.extend(
            self.cells
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&bytes| u32::from_le_bytes(bytes)),
        );
        self.summary.push(self.outside);
    }
}
