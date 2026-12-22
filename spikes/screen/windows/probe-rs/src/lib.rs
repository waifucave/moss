//! Shared helpers for the Windows screen probes. Probe code only: it reads and prints, and
//! refuses to run anywhere but a GitHub-hosted runner.
use std::fmt::Display;
use std::time::{Duration, Instant};
use windows::core::{w, Result, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;

pub fn runner() -> String {
    std::env::var("SCREEN_RUNNER").unwrap_or_else(|_| "windows".into())
}

pub fn row(name: &str, value: impl Display) {
    println!("[screen] {} {}={}", runner(), name, value);
}

pub fn fail(name: &str, why: impl Display) {
    row(name, format!("false (can't run: {})", why));
}

pub fn require_ci() {
    if std::env::var("RUNNER_ENVIRONMENT").ok().as_deref() != Some("github-hosted") {
        eprintln!("refusing: this probe runs only on a github-hosted runner");
        std::process::exit(2);
    }
}

pub fn hex(e: &windows::core::Error) -> String {
    format!("{:#010x}", e.code().0 as u32)
}

pub fn percentiles(v: &mut Vec<f64>) -> (f64, f64) {
    if v.is_empty() {
        return (0.0, 0.0);
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let at = |p: f64| v[(((v.len() - 1) as f64) * p).round() as usize];
    (at(0.5), at(0.95))
}

unsafe extern "system" fn plain_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    DefWindowProcW(h, m, w, l)
}

/// A plain top-level, topmost, visible window the probe owns.
pub unsafe fn make_window(
    proc: WNDPROC,
    class: PCWSTR,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<HWND> {
    let inst = GetModuleHandleW(None)?;
    let wc = WNDCLASSW {
        lpfnWndProc: proc.or(Some(plain_proc)),
        hInstance: inst.into(),
        lpszClassName: class,
        ..Default::default()
    };
    RegisterClassW(&wc);
    CreateWindowExW(
        WS_EX_TOPMOST,
        class,
        w!("screen probe"),
        WS_OVERLAPPEDWINDOW | WS_VISIBLE,
        x,
        y,
        w,
        h,
        None,
        None,
        inst,
        None,
    )
}

pub unsafe fn pump(ms: u64) {
    let end = Instant::now() + Duration::from_millis(ms);
    let mut msg = MSG::default();
    while Instant::now() < end {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}
