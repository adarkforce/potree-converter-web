//! Points in the order of a curve that stays near itself (Morton's): a page of them on the card is then a small box
//! and not a sample of the whole node, and compact.ts makes them an eighth smaller.

use crate::copc::POINT_BYTES;

/// Of the cells along each side of the points' box: 1024. Closer points than that may be in any order.
const SIDE_BITS: u32 = 10;
const DIGIT_BITS: u32 = 10;
const DIGITS: usize = 1 << DIGIT_BITS;

pub fn sort(points: &[u8]) -> Vec<u8> {
    let place = |point: &[u8]| {
        [0, 4, 8]
            .map(|at| i32::from_le_bytes([point[at], point[at + 1], point[at + 2], point[at + 3]]))
    };
    let (mut min, mut max) = ([i32::MAX; 3], [i32::MIN; 3]);
    for point in points.chunks_exact(POINT_BYTES) {
        let at = place(point);
        for axis in 0..3 {
            min[axis] = min[axis].min(at[axis]);
            max[axis] = max[axis].max(at[axis]);
        }
    }
    let longest = (0..3)
        .map(|axis| max[axis].wrapping_sub(min[axis]) as u32)
        .max()
        .unwrap_or(0);
    let shift = (32 - longest.leading_zeros()).saturating_sub(SIDE_BITS);
    let mut keys: Vec<(u32, u32)> = points
        .chunks_exact(POINT_BYTES)
        .zip(0..)
        .map(|(point, i)| {
            let at = place(point);
            let cell =
                [0, 1, 2].map(|axis| spread(at[axis].wrapping_sub(min[axis]) as u32 >> shift));
            (cell[0] << 2 | cell[1] << 1 | cell[2], i)
        })
        .collect();
    let mut spare = vec![(0, 0); keys.len()];
    for digit in 0..3 {
        by_digit(&keys, &mut spare, digit * DIGIT_BITS);
        std::mem::swap(&mut keys, &mut spare);
    }
    let mut sorted = Vec::with_capacity(points.len());
    for (_, i) in keys {
        let from = i as usize * POINT_BYTES;
        sorted.extend_from_slice(&points[from..from + POINT_BYTES]);
    }
    sorted
}

/// Those that are equal stay in their order.
fn by_digit(from: &[(u32, u32)], to: &mut [(u32, u32)], shift: u32) {
    let digit = |key: u32| (key >> shift) as usize & (DIGITS - 1);
    let mut next = [0u32; DIGITS];
    for &(key, _) in from {
        next[digit(key)] += 1;
    }
    let mut before = 0;
    for count in &mut next {
        before += std::mem::replace(count, before);
    }
    for &pair in from {
        let at = &mut next[digit(pair.0)];
        to[*at as usize] = pair;
        *at += 1;
    }
}

/// Two zeros before each of the lowest ten bits.
fn spread(value: u32) -> u32 {
    let value = (value | value << 16) & 0x0300_00ff;
    let value = (value | value << 8) & 0x0300_f00f;
    let value = (value | value << 4) & 0x030c_30c3;
    (value | value << 2) & 0x0924_9249
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(place: [i32; 3], mark: u32) -> Vec<u8> {
        [place[0] as u32, place[1] as u32, place[2] as u32, mark]
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect()
    }

    /// A grid of 8 * 8 * 8 points, 1024 apart, in a shuffled order.
    fn grid() -> Vec<u8> {
        let places = (0..512).map(|i| {
            [i * 37 % 8, i * 37 / 8 % 8, i * 37 / 64 % 8].map(|value| value * 1024 - 4_000_000)
        });
        places
            .zip(0..)
            .flat_map(|(place, i)| record(place, i))
            .collect()
    }

    #[test]
    fn sorting_keeps_every_point_once() {
        let points = grid();
        let set = |points: &[u8]| {
            points
                .chunks_exact(POINT_BYTES)
                .map(<[u8]>::to_vec)
                .collect::<std::collections::BTreeSet<_>>()
        };
        assert_eq!(set(&sort(&points)), set(&points));
    }

    #[test]
    fn sorting_a_grid_puts_each_octant_in_64_points_next_to_each_other() {
        for octant in sort(&grid()).chunks_exact(64 * POINT_BYTES) {
            for at in [0, 4, 8] {
                let values: Vec<i32> = octant
                    .chunks_exact(POINT_BYTES)
                    .map(|point| i32::from_le_bytes(point[at..at + 4].try_into().unwrap()))
                    .collect();
                let half_the_side = 3 * 1024;
                assert!(
                    values.iter().max().unwrap() - values.iter().min().unwrap() <= half_the_side
                );
            }
        }
    }

    #[test]
    fn places_at_both_ends_of_the_numbers_go_from_lowest_to_highest() {
        let points: Vec<u8> = [[i32::MAX; 3], [i32::MIN; 3], [0; 3]]
            .iter()
            .zip(0..)
            .flat_map(|(&place, i)| record(place, i))
            .collect();
        let marks: Vec<u8> = sort(&points)
            .chunks_exact(POINT_BYTES)
            .map(|point| point[12])
            .collect();
        assert_eq!(marks, [1, 2, 0]);
    }

    #[test]
    fn sorting_no_points_gives_none() {
        assert_eq!(sort(&[]), Vec::<u8>::new());
    }
}
