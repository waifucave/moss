//! The computer's monitors, in the protocol's terms: a layout in global points with the top-left origin, and each display's own
//! pixels and DPI scale. The process is per-monitor DPI aware, so every pixel number the system gives is a physical one.
//!
//! A display's size in points is its pixels over its own scale (96 dpi is 1.0, as the Mac's points are), and its corner in the
//! layout is its corner in the virtual desktop's pixels over that scale. With one display, or displays of one scale, the layout
//! is the desktop's pixels over the scale. `Layout::point_to_pixel` is the way back, for input.

use moss_screen_core::events::DisplayInfo;
use std::mem::size_of;
use windows::core::BOOL;
use windows::Win32::Foundation::{LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::MONITORINFOF_PRIMARY;

/// One monitor. `hmon` is the system's handle, kept as a number so a monitor can move between threads.
#[derive(Debug, Clone, PartialEq)]
pub struct Monitor {
    pub id: u32,
    pub hmon: usize,
    /// The monitor's corner in the virtual desktop, in pixels.
    pub left: i32,
    pub top: i32,
    pub width_px: u32,
    pub height_px: u32,
    pub scale: f64,
    pub main: bool,
}

impl Monitor {
    pub fn x_pt(&self) -> f64 {
        f64::from(self.left) / self.scale
    }

    pub fn y_pt(&self) -> f64 {
        f64::from(self.top) / self.scale
    }

    pub fn width_pt(&self) -> f64 {
        f64::from(self.width_px) / self.scale
    }

    pub fn height_pt(&self) -> f64 {
        f64::from(self.height_px) / self.scale
    }

    pub fn info(&self) -> DisplayInfo {
        DisplayInfo {
            id: self.id,
            x: self.x_pt(),
            y: self.y_pt(),
            width: self.width_pt(),
            height: self.height_pt(),
            pixel_width: self.width_px,
            pixel_height: self.height_px,
            scale: self.scale,
            main: self.main,
        }
    }

    /// Whether a global point lies on this monitor.
    pub fn contains_pt(&self, x: f64, y: f64) -> bool {
        x >= self.x_pt() && x < self.x_pt() + self.width_pt() && y >= self.y_pt() && y < self.y_pt() + self.height_pt()
    }

    /// A pixel of the virtual desktop as a global point.
    pub fn pixel_to_point(&self, px: i32, py: i32) -> (f64, f64) {
        (self.x_pt() + f64::from(px - self.left) / self.scale, self.y_pt() + f64::from(py - self.top) / self.scale)
    }

    /// A global point as a pixel of the virtual desktop (not limited to this monitor).
    pub fn point_to_pixel(&self, x: f64, y: f64) -> (i32, i32) {
        (self.left + ((x - self.x_pt()) * self.scale).round() as i32, self.top + ((y - self.y_pt()) * self.scale).round() as i32)
    }
}

/// All the monitors, the main one first.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Layout {
    pub monitors: Vec<Monitor>,
}

impl Layout {
    pub fn new(mut monitors: Vec<Monitor>) -> Layout {
        monitors.sort_by_key(|m| (!m.main, m.left, m.top));
        for (i, m) in monitors.iter_mut().enumerate() {
            m.id = i as u32 + 1;
        }
        Layout { monitors }
    }

    pub fn main(&self) -> Option<&Monitor> {
        self.monitors.iter().find(|m| m.main).or_else(|| self.monitors.first())
    }

    pub fn by_id(&self, id: u32) -> Option<&Monitor> {
        self.monitors.iter().find(|m| m.id == id)
    }

    pub fn infos(&self) -> Vec<DisplayInfo> {
        self.monitors.iter().map(Monitor::info).collect()
    }

    /// The pixel of the virtual desktop a global point is at: on the monitor that holds it, or on the nearest one when it is
    /// between monitors or off them all. None when there is no monitor.
    pub fn point_to_pixel(&self, x: f64, y: f64) -> Option<(i32, i32)> {
        let m = self.monitors.iter().find(|m| m.contains_pt(x, y)).or_else(|| {
            self.monitors.iter().min_by(|a, b| distance_pt(a, x, y).total_cmp(&distance_pt(b, x, y)))
        })?;
        Some(m.point_to_pixel(x, y))
    }

    /// The monitor a pixel of the virtual desktop is on, or the nearest.
    pub fn monitor_at_pixel(&self, px: i32, py: i32) -> Option<&Monitor> {
        self.monitors.iter().find(|m| px >= m.left && px < m.left + m.width_px as i32 && py >= m.top && py < m.top + m.height_px as i32).or_else(|| self.main())
    }
}

/// How far a point is from a monitor's rectangle (0 on it).
fn distance_pt(m: &Monitor, x: f64, y: f64) -> f64 {
    let dx = (m.x_pt() - x).max(0.0).max(x - (m.x_pt() + m.width_pt()));
    let dy = (m.y_pt() - y).max(0.0).max(y - (m.y_pt() + m.height_pt()));
    dx.hypot(dy)
}

/// Makes the process per-monitor DPI aware, so every size and position the system reports is in physical pixels. Called once,
/// before any window is made or monitor asked about. Already set (by a manifest) is fine.
pub fn make_dpi_aware() {
    // SAFETY: a plain call with a constant.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

unsafe extern "system" fn collect(hmon: HMONITOR, _hdc: HDC, _rect: *mut RECT, data: LPARAM) -> BOOL {
    // SAFETY: `data` is the address of the Vec that `monitors` passed to EnumDisplayMonitors, alive for the whole call.
    let list = unsafe { &mut *(data.0 as *mut Vec<HMONITOR>) };
    list.push(hmon);
    true.into()
}

/// The monitors now attached to the desktop.
pub fn monitors() -> Layout {
    let mut handles: Vec<HMONITOR> = Vec::new();
    // SAFETY: the callback only pushes onto `handles`, which outlives the call.
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(collect), LPARAM(&mut handles as *mut Vec<HMONITOR> as isize));
    }
    let mut out = Vec::new();
    for h in handles {
        let mut mi = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        // SAFETY: `mi` is a MONITORINFO with its size set.
        let ok = unsafe { GetMonitorInfoW(h, &mut mi) }.as_bool();
        if !ok {
            continue;
        }
        let (mut dx, mut dy) = (0u32, 0u32);
        // SAFETY: both are valid out parameters.
        let dpi = match unsafe { GetDpiForMonitor(h, MDT_EFFECTIVE_DPI, &mut dx, &mut dy) } {
            Ok(()) if dx > 0 => dx,
            _ => 96,
        };
        let r = mi.rcMonitor;
        out.push(Monitor {
            id: 0,
            hmon: h.0 as usize,
            left: r.left,
            top: r.top,
            width_px: (r.right - r.left).max(0) as u32,
            height_px: (r.bottom - r.top).max(0) as u32,
            scale: f64::from(dpi) / 96.0,
            main: mi.dwFlags & MONITORINFOF_PRIMARY != 0,
        });
    }
    Layout::new(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(left: i32, top: i32, w: u32, h: u32, scale: f64, main: bool) -> Monitor {
        Monitor { id: 0, hmon: 0, left, top, width_px: w, height_px: h, scale, main }
    }

    #[test]
    fn the_main_display_is_first_and_ids_follow_the_order() {
        let l = Layout::new(vec![mon(1920, 0, 1920, 1080, 1.0, false), mon(0, 0, 1920, 1080, 1.0, true), mon(-1280, 0, 1280, 1024, 1.0, false)]);
        let ids: Vec<(u32, i32)> = l.monitors.iter().map(|m| (m.id, m.left)).collect();
        assert_eq!(ids, vec![(1, 0), (2, -1280), (3, 1920)]);
        assert_eq!(l.main().map(|m| m.id), Some(1));
        assert_eq!(l.by_id(3).map(|m| m.left), Some(1920));
        assert!(l.by_id(9).is_none());
    }

    #[test]
    fn points_are_pixels_over_the_scale() {
        let l = Layout::new(vec![mon(0, 0, 3840, 2160, 2.0, true)]);
        let i = &l.infos()[0];
        assert_eq!((i.width, i.height, i.pixel_width, i.pixel_height, i.scale), (1920.0, 1080.0, 3840, 2160, 2.0));
        assert_eq!(l.point_to_pixel(100.5, 50.0), Some((201, 100)));
    }

    #[test]
    fn one_display_at_one_to_one_is_the_identity() {
        let l = Layout::new(vec![mon(0, 0, 1024, 768, 1.0, true)]);
        assert_eq!(l.point_to_pixel(202.0, 150.0), Some((202, 150)));
        assert_eq!(l.monitors[0].pixel_to_point(202, 150), (202.0, 150.0));
    }

    #[test]
    fn a_second_display_to_the_left_has_negative_points() {
        let l = Layout::new(vec![mon(0, 0, 1920, 1080, 1.0, true), mon(-1280, 100, 1280, 1024, 1.0, false)]);
        assert_eq!(l.point_to_pixel(-1000.0, 200.0), Some((-1000, 200)));
        assert_eq!(l.by_id(2).map(|m| m.x_pt()), Some(-1280.0));
    }

    #[test]
    fn a_point_off_every_display_goes_to_the_nearest() {
        let l = Layout::new(vec![mon(0, 0, 1000, 800, 1.0, true)]);
        assert_eq!(l.point_to_pixel(1200.0, 900.0), Some((1200, 900)));
        assert!(Layout::default().point_to_pixel(1.0, 1.0).is_none());
    }

    #[test]
    fn a_pixel_finds_its_monitor() {
        let l = Layout::new(vec![mon(0, 0, 1920, 1080, 1.0, true), mon(1920, 0, 1920, 1080, 1.0, false)]);
        assert_eq!(l.monitor_at_pixel(2000, 10).map(|m| m.id), Some(2));
        assert_eq!(l.monitor_at_pixel(5, 5).map(|m| m.id), Some(1));
    }
}
