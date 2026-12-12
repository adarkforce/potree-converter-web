//! Nodes of Potree 2 octrees, plain and compressed.

use crate::frame::{Attributes, Packed};
use std::io::Read;

/// Where the values of an attribute are: the first one, and how many bytes the next one is further on.
#[derive(Clone, Copy)]
pub struct Column {
    pub kind: Kind,
    pub at: usize,
    pub stride: usize,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Absent,
    Morton,
    Double,
    Float,
    Int8,
    Uint8,
    Int16,
    Uint16,
    Int32,
    Uint32,
    Int64,
    Uint64,
}

impl Kind {
    /// By its number in the list of app/src/points/attributeLayout.ts.
    pub fn of(number: i32) -> Kind {
        use Kind::*;
        [
            Absent, Morton, Double, Float, Int8, Uint8, Int16, Uint16, Int32, Uint32, Int64, Uint64,
        ]
        .get(number as usize)
        .copied()
        .unwrap_or(Absent)
    }

    fn bytes(self) -> usize {
        match self {
            Kind::Absent => 0,
            Kind::Int8 | Kind::Uint8 => 1,
            Kind::Int16 | Kind::Uint16 => 2,
            Kind::Float | Kind::Int32 | Kind::Uint32 => 4,
            Kind::Morton | Kind::Double | Kind::Int64 | Kind::Uint64 => 8,
        }
    }
}

pub struct Columns {
    pub position: Column,
    pub colour: Column,
    pub intensity: Column,
    pub class: Column,
    pub number: Column,
    pub of: Column,
    /// 16 bits in the whole cloud, or in none of it: a dark point has small values too.
    pub wide: bool,
    /// An intensity becomes (value - from) * scale.
    pub intensity_from: f64,
    pub intensity_scale: f64,
}

/// The first so many bytes: what comes after the last attribute in use is not worth the time. None: there are not as many.
pub fn decompress(bytes: &[u8], needed: usize) -> Option<Vec<u8>> {
    let mut result = vec![0; needed];
    brotli_decompressor::Decompressor::new(bytes, 64 * 1024)
        .read_exact(&mut result)
        .ok()?;
    Some(result)
}

/// None: there are fewer bytes than points.
pub fn pack(bytes: &[u8], points: usize, columns: &Columns, to: &mut Packed) -> Option<()> {
    // Three numbers of 4 bytes, or a Morton code of 16; three numbers, or a Morton code of 8.
    let position_bytes = if columns.position.kind == Kind::Morton {
        16
    } else {
        12
    };
    let colour_bytes = match columns.colour.kind {
        Kind::Morton => 8,
        kind => 3 * kind.bytes(),
    };
    let value_bytes = [
        (columns.position, position_bytes),
        (columns.colour, colour_bytes),
        (columns.intensity, columns.intensity.kind.bytes()),
        (columns.class, columns.class.kind.bytes()),
        (columns.number, columns.number.kind.bytes()),
        (columns.of, columns.of.kind.bytes()),
    ];
    for (column, size) in value_bytes
        .into_iter()
        .filter(|(column, _)| column.kind != Kind::Absent)
    {
        let end = points.checked_sub(1).map_or(Some(0), |last| {
            last.checked_mul(column.stride)?
                .checked_add(column.at + size)
        })?;
        if end > bytes.len() {
            return None;
        }
    }
    for i in 0..points {
        let place = place_at(bytes, columns.position, i);
        let intensity = (value_at(bytes, columns.intensity, i) - columns.intensity_from)
            * columns.intensity_scale;
        let small = |column| value_at(bytes, column, i) as u8;
        let attributes = Attributes {
            intensity: (intensity + 0.5) as u16,
            class: small(columns.class),
            number: small(columns.number),
            of: small(columns.of),
        };
        to.push(
            place,
            attributes,
            if to.stride() == 4 {
                colour_at(bytes, columns.colour, columns.wide, i)
            } else {
                0
            },
        );
    }
    Some(())
}

#[inline(always)]
fn bytes_at<const N: usize>(bytes: &[u8], at: usize) -> [u8; N] {
    let mut result = [0; N];
    result.copy_from_slice(&bytes[at..at + N]);
    result
}

#[inline(always)]
fn value_at(bytes: &[u8], Column { kind, at, stride }: Column, i: usize) -> f64 {
    let at = at + i * stride;
    match kind {
        Kind::Absent | Kind::Morton => 0.0,
        Kind::Uint8 => f64::from(bytes[at]),
        Kind::Int8 => f64::from(bytes[at] as i8),
        Kind::Uint16 => f64::from(u16::from_le_bytes(bytes_at(bytes, at))),
        Kind::Int16 => f64::from(i16::from_le_bytes(bytes_at(bytes, at))),
        Kind::Uint32 => f64::from(u32::from_le_bytes(bytes_at(bytes, at))),
        Kind::Int32 => f64::from(i32::from_le_bytes(bytes_at(bytes, at))),
        Kind::Float => f64::from(f32::from_le_bytes(bytes_at(bytes, at))),
        Kind::Double => f64::from_le_bytes(bytes_at(bytes, at)),
        Kind::Int64 => i64::from_le_bytes(bytes_at(bytes, at)) as f64,
        Kind::Uint64 => u64::from_le_bytes(bytes_at(bytes, at)) as f64,
    }
}

#[inline(always)]
fn place_at(bytes: &[u8], Column { kind, at, stride }: Column, i: usize) -> [i32; 3] {
    let at = at + i * stride;
    if kind != Kind::Morton {
        return [0, 4, 8].map(|axis| i32::from_le_bytes(bytes_at(bytes, at + axis)));
    }
    let code: [u8; 16] = bytes_at(bytes, at);
    [0, 1, 2].map(|axis| both_halves(&code, axis) as i32)
}

/// Every third bit of the high half and of the low one, at once.
#[cfg(target_feature = "simd128")]
#[inline(always)]
fn both_halves(code: &[u8; 16], axis: u32) -> u32 {
    use core::arch::wasm32::*;
    let code = u64x2(
        u64::from_le_bytes(bytes_at(code, 0)),
        u64::from_le_bytes(bytes_at(code, 8)),
    );
    let closer = |bits, by, mask| v128_and(v128_or(bits, u64x2_shr(bits, by)), u64x2_splat(mask));
    let bits = v128_and(u64x2_shr(code, axis), u64x2_splat(0x2492_4924_9249));
    let bits = closer(bits, 2, 0x0c30_c30c_30c3);
    let bits = closer(bits, 4, 0x00f0_0f00_f00f);
    let bits = closer(bits, 8, 0xff00_00ff);
    let bits = closer(bits, 16, 0xffff);
    u32x4_extract_lane::<0>(bits) << 16 | u32x4_extract_lane::<2>(bits)
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
fn both_halves(code: &[u8; 16], axis: u32) -> u32 {
    let half = |at| every_third(u64::from_le_bytes(bytes_at(code, at)) >> axis);
    half(0) << 16 | half(8)
}

/// Red in the lowest byte, then green and blue.
#[inline(always)]
fn colour_at(bytes: &[u8], Column { kind, at, stride }: Column, wide: bool, i: usize) -> u32 {
    let at = at + i * stride;
    let colours = match kind {
        Kind::Morton => {
            let code = u64::from_le_bytes(bytes_at(bytes, at));
            [0, 1, 2].map(|colour| every_third(code >> colour))
        }
        Kind::Uint16 => {
            [0, 2, 4].map(|colour| u32::from(u16::from_le_bytes(bytes_at(bytes, at + colour))))
        }
        Kind::Uint8 => [0, 1, 2].map(|colour| u32::from(bytes[at + colour])),
        _ => [0; 3],
    };
    let byte = |value: u32| {
        if wide || value > 255 {
            value >> 8
        } else {
            value
        }
    };
    byte(colours[0]) | byte(colours[1]) << 8 | byte(colours[2]) << 16
}

/// The bits 0, 3, 6 and so on, next to each other: 16 of them.
#[inline(always)]
fn every_third(code: u64) -> u32 {
    let bits = code & 0x2492_4924_9249;
    let bits = (bits | bits >> 2) & 0x0c30_c30c_30c3;
    let bits = (bits | bits >> 4) & 0x00f0_0f00_f00f;
    let bits = (bits | bits >> 8) & 0xff00_00ff;
    ((bits | bits >> 16) & 0xffff) as u32
}
