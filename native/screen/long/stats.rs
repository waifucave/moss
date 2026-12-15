//! The measuring half of the long run (`screen-long` workflow), shared by the Windows and Linux harnesses (each includes this file with
//! `#[path]`). It only does arithmetic and printing; the harnesses feed it: frames per one-second slot, click latencies, the helper's
//! memory and CPU at each minute's end, the bytes waiting in the helper's output pipe, the pacer's in-flight frames.
//!
//! Prints `[screen] <runner> long_<metric>_m<N>=<value>` at minutes 1, 10, 20 and 30 (and the last minute when the run is shorter),
//! one `long_trend_m<N>` line for every minute, and at the end the zero-frame seconds and the rows. Nothing here adjusts a row.
#![allow(dead_code)]

#[derive(Clone, Debug, Default)]
pub struct Minute {
    pub minute: u32,
    pub fps: f64,
    pub p50: f64,
    pub p95: f64,
    pub clicks_seen: usize,
    pub clicks_missed: usize,
    pub rss_mb: f64,
    pub cpu_pct: f64,
    pub queued_max: u64,
    pub queued_end: u64,
    pub outstanding_max: u32,
    pub dropped: u64,
}

pub struct Long {
    runner: String,
    pub minutes: u32,
    slots: Vec<u32>,
    /// (seconds since the run's start, latency in ms); None for a click not seen in time.
    clicks: Vec<(f64, Option<f64>)>,
    queue_max: Vec<u64>,
    queue_last: Vec<u64>,
    outstanding_max: Vec<u32>,
    last_cpu: Option<(f64, f64)>,
    done: Vec<Minute>,
}

fn pct(v: &[f64], p: f64) -> f64 {
    if v.is_empty() {
        return f64::NAN;
    }
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    s[(((s.len() - 1) as f64) * p).round() as usize]
}

fn grow<T: Clone + Default>(v: &mut Vec<T>, i: usize) {
    if v.len() <= i {
        v.resize(i + 1, T::default());
    }
}

impl Long {
    pub fn new(runner: String, minutes: u32) -> Long {
        Long { runner, minutes, slots: Vec::new(), clicks: Vec::new(), queue_max: Vec::new(), queue_last: Vec::new(), outstanding_max: Vec::new(), last_cpu: None, done: Vec::new() }
    }

    pub fn row(&self, name: &str, value: impl std::fmt::Display) {
        println!("[screen] {} {}={}", self.runner, name, value);
    }

    /// The frames that arrived in the next one-second slot of the run.
    pub fn slot(&mut self, frames: u32) {
        self.slots.push(frames);
    }

    pub fn click(&mut self, at_secs: f64, ms: Option<f64>) {
        self.clicks.push((at_secs, ms));
    }

    /// Bytes waiting unread in the pipe from the helper, at `at_secs` into the run: the most seen since the last call, and the latest.
    pub fn queued(&mut self, at_secs: f64, max_bytes: u64, last_bytes: u64) {
        let m = (at_secs / 60.0) as usize;
        grow(&mut self.queue_max, m);
        grow(&mut self.queue_last, m);
        self.queue_max[m] = self.queue_max[m].max(max_bytes);
        self.queue_last[m] = last_bytes;
    }

    /// Frames the helper's pacer has sent and not yet seen acknowledged.
    pub fn outstanding(&mut self, at_secs: f64, n: u32) {
        let m = (at_secs / 60.0) as usize;
        grow(&mut self.outstanding_max, m);
        self.outstanding_max[m] = self.outstanding_max[m].max(n);
    }

    /// The helper's CPU seconds at the start of the run, so that minute 1 has a CPU figure too.
    pub fn cpu_baseline(&mut self, cpu_secs: f64, wall_secs: f64) {
        self.last_cpu = Some((cpu_secs, wall_secs));
    }

    /// The end of minute `minute` (1-based): the helper's resident memory now, its CPU seconds so far (the run's `wall_secs` clock),
    /// and the frames the pacer has dropped so far.
    pub fn minute_end(&mut self, minute: u32, rss_mb: f64, cpu_secs: f64, wall_secs: f64, dropped: u64) {
        let lo = ((minute - 1) * 60) as usize;
        let hi = ((minute * 60) as usize).min(self.slots.len());
        let frames: u32 = self.slots[lo.min(hi)..hi].iter().sum();
        let (t0, t1) = (f64::from(minute - 1) * 60.0, f64::from(minute) * 60.0);
        let in_min: Vec<&(f64, Option<f64>)> = self.clicks.iter().filter(|c| c.0 >= t0 && c.0 < t1).collect();
        let seen: Vec<f64> = in_min.iter().filter_map(|c| c.1).collect();
        let cpu_pct = match self.last_cpu {
            Some((c0, w0)) if wall_secs > w0 => (cpu_secs - c0) / (wall_secs - w0) * 100.0,
            _ => f64::NAN,
        };
        self.last_cpu = Some((cpu_secs, wall_secs));
        let i = (minute - 1) as usize;
        let m = Minute {
            minute,
            fps: f64::from(frames) / 60.0,
            p50: pct(&seen, 0.5),
            p95: pct(&seen, 0.95),
            clicks_seen: seen.len(),
            clicks_missed: in_min.len() - seen.len(),
            rss_mb,
            cpu_pct,
            queued_max: self.queue_max.get(i).copied().unwrap_or(0),
            queued_end: self.queue_last.get(i).copied().unwrap_or(0),
            outstanding_max: self.outstanding_max.get(i).copied().unwrap_or(0),
            dropped,
        };
        self.row(
            &format!("long_trend_m{minute}"),
            format!(
                "fps={:.1} click_p50_ms={:.1} click_p95_ms={:.1} clicks_seen={} missed={} rss_mb={:.1} cpu_pct={:.1} queued_bytes_max={} queued_bytes_end={} in_flight_max={} dropped_total={}",
                m.fps, m.p50, m.p95, m.clicks_seen, m.clicks_missed, m.rss_mb, m.cpu_pct, m.queued_max, m.queued_end, m.outstanding_max, m.dropped
            ),
        );
        if minute.is_multiple_of(10) {
            self.row(&format!("long_mem_m{minute}"), format!("rss_mb={:.1}", m.rss_mb));
        }
        if matches!(minute, 1 | 10 | 20 | 30) || minute == self.minutes {
            self.row(&format!("long_fps_m{minute}"), format!("{:.2}", m.fps));
            self.row(&format!("long_click_p50_ms_m{minute}"), format!("{:.1}", m.p50));
            self.row(&format!("long_click_p95_ms_m{minute}"), format!("{:.1}", m.p95));
            self.row(&format!("long_click_seen_m{minute}"), format!("{}/{}", m.clicks_seen, m.clicks_seen + m.clicks_missed));
            self.row(&format!("long_rss_mb_m{minute}"), format!("{:.1}", m.rss_mb));
            self.row(&format!("long_cpu_pct_m{minute}"), format!("{:.1}", m.cpu_pct));
            self.row(&format!("long_queued_bytes_max_m{minute}"), m.queued_max);
            self.row(&format!("long_queued_bytes_end_m{minute}"), m.queued_end);
            self.row(&format!("long_in_flight_frames_max_m{minute}"), m.outstanding_max);
            self.row(&format!("long_dropped_total_m{minute}"), m.dropped);
        }
        self.done.push(m);
    }

    fn at(&self, minute: u32) -> Option<&Minute> {
        self.done.iter().find(|m| m.minute == minute)
    }

    /// The zero-frame seconds and the rows, after the last minute.
    pub fn finish(&self) {
        let zero = self.slots.iter().filter(|&&n| n == 0).count();
        self.row("long_seconds_measured", self.slots.len());
        self.row("long_zero_frame_seconds", zero);
        self.row("long_no_second_with_0_frames", format!("{} ({} of {} one-second slots had 0 frames)", zero == 0, zero, self.slots.len()));
        let end = self.minutes;
        match (self.at(1), self.at(end)) {
            (Some(a), Some(b)) if end > 1 => {
                let (r50, r95) = (b.p50 / a.p50, b.p95 / a.p95);
                let ok = a.p50.is_finite() && b.p50.is_finite() && a.p95.is_finite() && b.p95.is_finite() && b.p50 <= a.p50 * 1.5 && b.p95 <= a.p95 * 1.5;
                self.row(&format!("long_latency_m{end}_within_1_5x_of_m1"), format!("{ok} (p50 m1={:.1} m{end}={:.1} ratio={:.2}; p95 m1={:.1} m{end}={:.1} ratio={:.2}; ms)", a.p50, b.p50, r50, a.p95, b.p95, r95));
            }
            _ => self.row(&format!("long_latency_m{end}_within_1_5x_of_m1"), format!("not evaluated (the run was {} minutes)", self.minutes)),
        }
        match (self.at(10), self.at(end)) {
            (Some(a), Some(b)) if end > 10 => {
                let ok = a.rss_mb > 0.0 && b.rss_mb > 0.0 && b.rss_mb <= a.rss_mb * 1.5;
                self.row(&format!("long_memory_m{end}_within_1_5x_of_m10"), format!("{ok} (rss m10={:.1} m{end}={:.1} MB, ratio={:.2})", a.rss_mb, b.rss_mb, b.rss_mb / a.rss_mb));
            }
            _ => self.row(&format!("long_memory_m{end}_within_1_5x_of_m10"), format!("not evaluated (the run was {} minutes)", self.minutes)),
        }
    }
}
