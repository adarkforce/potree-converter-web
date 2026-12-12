//! Makes what the graphics card reads out of the nodes that clouds are stored in.
//! One node at a time, and COPC a few thousand points at a time, so that a node nobody waits for any more can be given up in between.

mod copc;
mod frame;
mod order;
mod potree;

use frame::{Frame, Packed};
use potree::{Column, Columns, Kind};
use std::cell::RefCell;

/// Where JavaScript writes each setting before it asks for something: the `AT` of app/src/points/decoder.ts.
mod at {
    /// The frame: three numbers each.
    pub const SCALE: usize = 0;
    pub const SHIFT: usize = 3;
    pub const PER_STEP: usize = 6;
    pub const FIRST: usize = 9;
    pub const COLOURED: usize = 12;
    pub const WIDE: usize = 13;
    pub const INTENSITY_FROM: usize = 14;
    pub const INTENSITY_SCALE: usize = 15;
    /// Six columns of a Potree node, three numbers each: see `Worker::column`.
    pub const COLUMNS: usize = 16;
    /// The box whose COPC points are packed.
    pub const MIN: usize = 34;
    pub const MAX: usize = 37;
    /// For WebGL: a place is start + steps * step.
    pub const START: usize = 40;
    pub const STEP: usize = 43;
    pub const COUNT: usize = 46;
}

#[derive(Default)]
struct Worker {
    settings: Vec<f64>,
    source: Vec<u8>,
    node: Option<copc::Node>,
    records: Vec<u8>,
    packed: Option<Packed>,
    places: Vec<f32>,
    others: Vec<u16>,
    colours: Vec<u32>,
}

thread_local! {
    static WORKER: RefCell<Worker> = RefCell::default();
}

impl Worker {
    fn three(&self, at: usize) -> [f64; 3] {
        [0, 1, 2].map(|axis| self.settings[at + axis])
    }

    fn three_f32(&self, at: usize) -> [f32; 3] {
        self.three(at).map(|value| value as f32)
    }

    fn frame(&self) -> Frame {
        Frame {
            scale: self.three(at::SCALE),
            shift: self.three(at::SHIFT),
            per_step: self.three_f32(at::PER_STEP),
            first: self.three_f32(at::FIRST),
        }
    }

    fn column(&self, number: usize) -> Column {
        let [kind, at, stride] = self.three(at::COLUMNS + number * 3);
        Column {
            kind: Kind::of(kind as i32),
            at: at as usize,
            stride: stride as usize,
        }
    }

    fn columns(&self) -> Columns {
        Columns {
            position: self.column(0),
            colour: self.column(1),
            intensity: self.column(2),
            class: self.column(3),
            number: self.column(4),
            of: self.column(5),
            wide: self.settings[at::WIDE] != 0.0,
            intensity_from: self.settings[at::INTENSITY_FROM],
            intensity_scale: self.settings[at::INTENSITY_SCALE],
        }
    }

    fn keep(&mut self, mut packed: Packed) -> usize {
        packed.summarize();
        let points = packed.words.len() / packed.stride();
        self.packed = Some(packed);
        points
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn settings() -> *mut f64 {
    WORKER.with_borrow_mut(|worker| {
        worker.settings.resize(at::COUNT, 0.0);
        worker.settings.as_mut_ptr()
    })
}

/// Room for the bytes of the next node.
#[unsafe(no_mangle)]
pub extern "C" fn room(bytes: usize) -> *mut u8 {
    WORKER.with_borrow_mut(|worker| {
        worker.node = None;
        worker.source.clear();
        worker.source.resize(bytes, 0);
        worker.source.as_mut_ptr()
    })
}

/// The bytes of a COPC node are there. False: this cannot be one.
#[unsafe(no_mangle)]
pub extern "C" fn begin(record_bytes: usize, points: usize, format: u8) -> bool {
    WORKER.with_borrow_mut(|worker| {
        worker.node = copc::Node::new(
            std::mem::take(&mut worker.source),
            record_bytes,
            points,
            format,
        );
        worker.node.is_some()
    })
}

/// How many points are left after decoding up to so many, or -1 when the node is damaged.
#[unsafe(no_mangle)]
pub extern "C" fn decode(most: usize) -> i32 {
    WORKER.with_borrow_mut(|worker| {
        let left = worker.node.as_mut().and_then(|node| node.decode(most));
        if left == Some(0) {
            worker.records = worker
                .node
                .take()
                .map_or_else(Vec::new, |node| order::sort(&node.points()));
        }
        left.map_or(-1, |left| left as i32)
    })
}

/// The decoded points of the COPC node, 16 bytes each, in the order of `order`.
#[unsafe(no_mangle)]
pub extern "C" fn records() -> *const u8 {
    WORKER.with_borrow(|worker| worker.records.as_ptr())
}

/// The bytes in the room are the records of a node decoded before: they are used as they are.
#[unsafe(no_mangle)]
pub extern "C" fn take_records() {
    WORKER.with_borrow_mut(|worker| worker.records = std::mem::take(&mut worker.source));
}

/// Those of the decoded points that are in the box. Returns how many.
#[unsafe(no_mangle)]
pub extern "C" fn pack_records() -> usize {
    WORKER.with_borrow_mut(|worker| {
        let mut packed = Packed::new(
            worker.frame(),
            false,
            worker.records.len() / copc::POINT_BYTES,
        );
        copc::pack(
            &worker.records,
            worker.three(at::MIN).map(|value| value as i32),
            worker.three(at::MAX).map(|value| value as i32),
            &mut packed,
        );
        worker.keep(packed)
    })
}

/// The node of a Potree octree whose bytes are there. False: it is damaged.
/// `unpacked_bytes`: how many of its bytes to decompress, or 0 when it is not compressed.
#[unsafe(no_mangle)]
pub extern "C" fn pack_potree(points: usize, unpacked_bytes: usize) -> bool {
    WORKER.with_borrow_mut(|worker| {
        let source = if unpacked_bytes == 0 {
            std::mem::take(&mut worker.source)
        } else {
            let Some(bytes) = potree::decompress(&worker.source, unpacked_bytes) else {
                return false;
            };
            bytes
        };
        let mut packed = Packed::new(worker.frame(), worker.settings[at::COLOURED] != 0.0, points);
        let whole = potree::pack(&source, points, &worker.columns(), &mut packed).is_some();
        if whole {
            worker.keep(packed);
        }
        whole
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn words() -> *const u32 {
    WORKER.with_borrow(|worker| {
        worker
            .packed
            .as_ref()
            .map_or(std::ptr::null(), |packed| packed.words.as_ptr())
    })
}

/// See `Packed::summarize`.
#[unsafe(no_mangle)]
pub extern "C" fn summary() -> *const u32 {
    WORKER.with_borrow(|worker| {
        worker
            .packed
            .as_ref()
            .map_or(std::ptr::null(), |packed| packed.summary.as_ptr())
    })
}

/// What WebGL wants instead of the words: places as numbers with a point, and the attributes.
#[unsafe(no_mangle)]
pub extern "C" fn unpack() {
    WORKER.with_borrow_mut(|worker| {
        let (start, step) = (worker.three_f32(at::START), worker.three_f32(at::STEP));
        let Worker {
            packed,
            places,
            others,
            colours,
            ..
        } = worker;
        places.clear();
        others.clear();
        colours.clear();
        let Some(packed) = packed else { return };
        for point in packed.words.chunks_exact(packed.stride()) {
            let (low, high, rest) = (point[0], point[1], point[2]);
            let steps = [
                low & 0x1f_ffff,
                low >> 21 | (high & 0x3ff) << 11,
                high >> 10,
            ];
            places.extend([0, 1, 2].map(|axis| start[axis] + steps[axis] as f32 * step[axis]));
            others.extend([
                rest as u16,
                (rest >> 16 & 255) as u16,
                (rest >> 24 & 15) as u16,
                (rest >> 28) as u16,
            ]);
            colours.extend(point.get(3).map(|colour| colour | 0xff00_0000));
        }
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn places() -> *const f32 {
    WORKER.with_borrow(|worker| worker.places.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn others() -> *const u16 {
    WORKER.with_borrow(|worker| worker.others.as_ptr())
}

/// Empty in a cloud without colours.
#[unsafe(no_mangle)]
pub extern "C" fn colours() -> *const u32 {
    WORKER.with_borrow(|worker| worker.colours.as_ptr())
}

/// Gives the memory of a large node back.
#[unsafe(no_mangle)]
pub extern "C" fn end() {
    WORKER.with_borrow_mut(|worker| {
        worker.node = None;
        worker.records = Vec::new();
        worker.packed = None;
    });
}
