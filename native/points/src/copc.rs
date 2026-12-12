//! Nodes of COPC files: LAZ chunks of point format 6, 7 or 8, without the layers that nobody looks at.

use crate::frame::{Attributes, Packed};
use laz::DecompressionSelection;
use laz::las::{
    extra_bytes::v3::LasExtraByteDecompressor, nir::v3::LasNIRDecompressor,
    rgb::v3::LasRGBDecompressor, v3::LasPoint6Decompressor,
};
use laz::record::{LayeredPointRecordDecompressor, RecordDecompressor};
use std::io::Cursor;

/// x, y and z as the file has them (4 bytes each), intensity (2), return and number of returns (4 bits each), class.
pub const POINT_BYTES: usize = 16;
const FORMAT_6_BYTES: usize = 30;
/// Format 7 adds colours (6 bytes), and 8 colours and near infrared (8). Neither is read: their layers are skipped.
const COLOUR_BYTES: usize = 6;
const INFRARED_BYTES: usize = 2;

pub struct Node {
    decoder: LayeredPointRecordDecompressor<'static, Cursor<Vec<u8>>>,
    record: Vec<u8>,
    left: usize,
    points: Vec<u8>,
}

impl Node {
    /// `bytes`: from the node's first one, and at least to the end of the intensities.
    pub fn new(bytes: Vec<u8>, record_bytes: usize, points: usize, format: u8) -> Option<Node> {
        let (colours, infrared) = match format {
            6 => (false, false),
            7 => (true, false),
            8 => (true, true),
            _ => return None,
        };
        let extra = record_bytes.checked_sub(
            FORMAT_6_BYTES
                + usize::from(colours) * COLOUR_BYTES
                + usize::from(infrared) * INFRARED_BYTES,
        )?;
        let mut decoder = LayeredPointRecordDecompressor::new(Cursor::new(bytes));
        decoder.add_field_decompressor(LasPoint6Decompressor::default());
        if colours {
            decoder.add_field_decompressor(LasRGBDecompressor::default());
        }
        if infrared {
            decoder.add_field_decompressor(LasNIRDecompressor::default());
        }
        if extra > 0 {
            decoder.add_field_decompressor(LasExtraByteDecompressor::new(extra));
        }
        let used = DecompressionSelection::xy_returns_channel()
            .decompress_z()
            .decompress_classification()
            .decompress_intensity();
        decoder.set_selection(used);
        Some(Node {
            decoder,
            record: vec![0; record_bytes],
            left: points,
            points: Vec::with_capacity(points.checked_mul(POINT_BYTES)?),
        })
    }

    /// Decodes up to so many points more, and returns how many are left. None: the node is damaged.
    pub fn decode(&mut self, most: usize) -> Option<usize> {
        let record = &mut self.record[..];
        for _ in 0..most.min(self.left) {
            self.decoder.decompress_next(record).ok()?;
            // Byte 15 holds flags nobody looks at; 16 is the class.
            self.points.extend_from_slice(&record[..15]);
            self.points.push(record[16]);
        }
        self.left -= most.min(self.left);
        Some(self.left)
    }

    pub fn points(self) -> Vec<u8> {
        self.points
    }
}

/// Those of the points that are in a box: a point at `max` is in the next one.
pub fn pack(points: &[u8], min: [i32; 3], max: [i32; 3], to: &mut Packed) {
    for point in points.chunks_exact(POINT_BYTES) {
        let coordinate = |at: usize| {
            i32::from_le_bytes([point[at], point[at + 1], point[at + 2], point[at + 3]])
        };
        let place = [coordinate(0), coordinate(4), coordinate(8)];
        if (0..3).any(|axis| place[axis] < min[axis] || place[axis] >= max[axis]) {
            continue;
        }
        to.push(
            place,
            Attributes {
                intensity: u16::from_le_bytes([point[12], point[13]]),
                number: point[14] & 15,
                of: point[14] >> 4,
                class: point[15],
            },
            0,
        );
    }
}
