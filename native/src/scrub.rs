//! Reuse only pictures discarded while seeking from the same restart packet.
//! Keep the original planes, not a second packed copy for JS.

use super::{DecodedFrame, Frame, Packet, PixelFormat, TimeBase};
use std::collections::VecDeque;
use std::hash::{DefaultHasher, Hash, Hasher};

const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_PICTURES: usize = 64;

// Allow timestamp conversion roundoff, not a whole frame at high frame rates.
pub(super) fn before(pts: f64, target: f64) -> bool {
    pts + 1e-6 < target
}

pub(super) struct Picture {
    pub frame: DecodedFrame,
    pub pts: f64,
    pub w: u32,
    pub h: u32,
    pub fmt: PixelFormat,
    after: Option<f64>,
    bytes: usize,
}

/// Only the metadata lives here. The ABI owns the bytes until its next step.
pub(super) struct Landing {
    pub pts: f64,
    pub w: u32,
    pub h: u32,
    pub matrix_id: u8,
    pub full_range: bool,
}

pub(super) enum Replay {
    Current,
    Previous(Picture),
}

#[derive(Default)]
pub(super) struct Cache {
    pub pending: Option<f64>,
    landing: Option<(u32, i64, Option<i64>, u64)>,
    target: f64,
    pictures: VecDeque<Picture>,
    bytes: usize,
    previous: Option<f64>,
    skipped: Option<f64>,
    preview: Option<f64>,
    resume_at: Option<f64>,
    pub continuous: bool,
    pub live: Option<Landing>,
}

impl Cache {
    pub fn begin(&mut self, packet: &Packet, target: f64) -> Option<Picture> {
        let Some(pts) = packet.pts.filter(|_| packet.flags.keyframe) else {
            *self = Self::default();
            return None;
        };
        let mut hash = DefaultHasher::new();
        packet.data.hash(&mut hash);
        let landing = (packet.stream_index, pts, packet.dts, hash.finish());
        if self.landing != Some(landing) {
            *self = Self { landing: Some(landing), continuous: self.continuous, ..Self::default() };
        }
        self.previous = None;
        self.skipped = None;
        self.preview = None;
        self.resume_at = None;
        let backward = target < self.target;
        self.target = target;
        if backward {
            let mut hit = None;
            while self.pictures.back().is_some_and(|p| !before(p.pts, target)) {
                hit = self.pop_last();
            }
            // A disposable B picture may have been skipped between cached frames.
            if let Some(picture) = hit
                && (!before(target, picture.pts) || picture.after.is_some_and(|p| before(p, target)))
            {
                self.continuous = false;
                self.preview = Some(picture.pts);
                return Some(picture);
            }
        }
        // A real restart produces a new ordered prefix. Comparing it to
        // the old tail would make a same-keyframe seek look out of order.
        self.pictures.clear();
        self.bytes = 0;
        None
    }

    /// A repeat needs only the ABI's last output. Stepping back one
    /// picture also needs the last *decoded* predecessor and proof that
    /// no skipped picture belongs in the interval. Otherwise restart.
    pub fn replay(&mut self, target: f64, current: f64) -> Option<Replay> {
        if !self.continuous || self.skipped.is_some_and(|s| !before(s, target)) {
            return None;
        }
        if (current - target).abs() <= 1e-6 || target == self.target {
            return Some(Replay::Current);
        }
        let p = self.pictures.back()?;
        if self.previous != Some(p.pts) || !before(p.pts, current) || before(p.pts, target)
            || !matches!(p.fmt, PixelFormat::Yuv420P | PixelFormat::YuvJ420P | PixelFormat::Yuv420P10Le)
            || (before(target, p.pts) && !p.after.is_some_and(|a| before(a, target)))
        {
            return None;
        }
        self.resume_at = Some(current);
        self.target = target;
        self.pop_last().map(Replay::Previous)
    }

    /// After a backward step, only the original picture queued immediately
    /// behind it can be another exact landing. Ordinary playback ends reuse.
    pub fn advance(&mut self, next: Option<f64>) {
        if let Some(pts) = self.resume_at.take().filter(|p| Some(*p) == next) {
            self.target = pts;
        } else {
            self.continuous = false;
        }
    }

    /// Keep at least the nominal preview window before the target. Luma
    /// alone costs at least one byte per sample, including for 10-bit input.
    pub fn outside_window(&self, pts: f64, target: f64, vm: &super::ActiveVideoMeta) -> bool {
        let samples = u64::from(vm.width) * u64::from(vm.height);
        if self.landing.is_none() || samples == 0 {
            return false;
        }
        let keep = (MAX_BYTES as u64 / samples).clamp(2, MAX_PICTURES as u64);
        before(pts + keep as f64 * vm.frame_dur, target)
    }

    pub fn skipped(&mut self, pts: f64) {
        self.skipped = Some(self.skipped.map_or(pts, |last| last.max(pts)));
    }

    pub fn remember(&mut self, frame: DecodedFrame, pts: f64, w: u32, h: u32, fmt: PixelFormat, tb: TimeBase) {
        if self.landing.is_none() {
            return;
        }
        let (ticks, bytes) = match &frame {
            DecodedFrame::Picture(p) => (p.pts(), p.retained_bytes()),
            DecodedFrame::Owned(Frame::Video(v)) => (v.pts,
                v.planes.capacity() * std::mem::size_of::<oxideav_core::VideoPlane>()
                    + v.planes.iter().map(|p| p.data.capacity()).sum::<usize>()),
            _ => return,
        };
        if ticks.is_none_or(|t| t < 0 || tb.seconds_of(t) != pts) {
            self.continuous = false;
            self.previous = None;
            return;
        }
        let after = self.previous.replace(pts).map(|p| self.skipped.map_or(p, |s| s.max(p)));
        if bytes > MAX_BYTES || self.pictures.back().is_some_and(|p| p.pts >= pts) {
            self.continuous = false;
            return;
        }
        while self.bytes + bytes > MAX_BYTES || self.pictures.len() == MAX_PICTURES {
            self.bytes -= self.pictures.pop_front().unwrap().bytes;
        }
        self.bytes += bytes;
        self.pictures.push_back(Picture { frame, pts, w, h, fmt, after, bytes });
    }

    fn pop_last(&mut self) -> Option<Picture> {
        let picture = self.pictures.pop_back()?;
        self.bytes -= picture.bytes;
        Some(picture)
    }

    pub fn at_end(&mut self, target: f64, duration: f64) -> Option<Picture> {
        let last = self.pictures.back()?;
        if self.previous == Some(last.pts) && last.pts <= target && target < last.pts + duration {
            self.pop_last()
        } else {
            None
        }
    }

    pub fn already_shown(&mut self, pts: f64) -> bool {
        if self.landing.is_none() {
            return false;
        }
        let shown = self.preview.take() == Some(pts);
        if pts > self.target + 1.0 {
            *self = Self::default();
        }
        shown
    }
}
