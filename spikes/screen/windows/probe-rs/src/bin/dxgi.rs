//! DXGI Desktop Duplication on the adapter that owns an output.
use screenprobe::*;
use std::ffi::c_void;
use std::time::Instant;
use windows::core::{w, Interface};
use windows::Win32::Foundation::{COLORREF, HMODULE, HWND, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

fn main() {
    require_ci();
    unsafe { run() }
}

unsafe fn paint(hwnd: HWND, i: u32) {
    let dc = GetDC(hwnd);
    let c = COLORREF((i * 23) % 256 | (((i * 61) % 256) << 8) | (((i * 97) % 256) << 16));
    let br = CreateSolidBrush(c);
    let mut rc = RECT::default();
    let _ = GetClientRect(hwnd, &mut rc);
    FillRect(dc, &rc, br);
    let _ = DeleteObject(HGDIOBJ(br.0));
    ReleaseDC(hwnd, dc);
}

fn desc_of(d: &DXGI_ADAPTER_DESC1) -> String {
    let n = d.Description.iter().position(|&c| c == 0).unwrap_or(d.Description.len());
    String::from_utf16_lossy(&d.Description[..n]).chars().take(60).collect()
}

unsafe fn run() {
    let _ = SetProcessDPIAware();
    let factory: IDXGIFactory1 = match CreateDXGIFactory1() {
        Ok(f) => f,
        Err(e) => {
            fail("dxgi_adapter", hex(&e));
            fail("dxgi_duplicate", hex(&e));
            return;
        }
    };
    let mut found: Option<(IDXGIAdapter1, IDXGIOutput, String)> = None;
    let mut first = String::new();
    let mut count = 0;
    let mut ai = 0;
    while let Ok(ad) = factory.EnumAdapters1(ai) {
        ai += 1;
        count += 1;
        let desc = ad.GetDesc1().map(|d| desc_of(&d)).unwrap_or_default();
        if first.is_empty() {
            first = desc.clone();
        }
        let mut oi = 0;
        while let Ok(o) = ad.EnumOutputs(oi) {
            oi += 1;
            if found.is_none() {
                found = Some((ad.clone(), o, desc.clone()));
            }
        }
    }
    row("dxgi_adapter_count", count);
    let Some((adapter, output, desc)) = found else {
        row("dxgi_adapter", format!("{} (no output)", first));
        fail("dxgi_duplicate", "no adapter owns an output");
        return;
    };
    row("dxgi_adapter", desc);

    let base: IDXGIAdapter = match adapter.cast() {
        Ok(b) => b,
        Err(e) => {
            fail("dxgi_duplicate", hex(&e));
            return;
        }
    };
    let mut dev: Option<ID3D11Device> = None;
    if let Err(e) = D3D11CreateDevice(
        &base,
        D3D_DRIVER_TYPE_UNKNOWN,
        HMODULE::default(),
        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        None,
        D3D11_SDK_VERSION,
        Some(&mut dev),
        None,
        None,
    ) {
        row("dxgi_create_device", format!("false {}", hex(&e)));
        fail("dxgi_duplicate", format!("D3D11CreateDevice {}", hex(&e)));
        return;
    }
    let dev = dev.unwrap();
    let out1: IDXGIOutput1 = match output.cast() {
        Ok(o) => o,
        Err(e) => {
            fail("dxgi_duplicate", hex(&e));
            return;
        }
    };
    let dup = match out1.DuplicateOutput(&dev) {
        Ok(d) => d,
        Err(e) => {
            row("dxgi_duplicate", format!("false {}", hex(&e)));
            return;
        }
    };
    row("dxgi_duplicate", true);

    let hwnd = make_window(None, w!("ScreenDxgi"), 100, 100, 500, 400).ok();
    if hwnd.is_none() {
        row("dxgi_window", "false");
    }
    let mut frames = 0u32;
    let mut first_ms: Option<f64> = None;
    let mut first_err = String::new();
    let mut max_dirty = 0u32;
    let mut shape: Option<(u32, u32, u32)> = None;
    let mut pos_updates = 0u32;
    for i in 0..12u32 {
        if let Some(h) = hwnd {
            paint(h, i + 1);
        }
        let _ = SetCursorPos(200 + (i as i32) * 7, 200 + (i as i32) * 5);
        let mv = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT { dx: 9, dy: 6, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE, time: 0, dwExtraInfo: 0 },
            },
        };
        SendInput(&[mv], std::mem::size_of::<INPUT>() as i32);
        pump(30);
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut res: Option<IDXGIResource> = None;
        let t0 = Instant::now();
        let timeout = if i == 0 { 2000 } else { 300 };
        match dup.AcquireNextFrame(timeout, &mut info, &mut res) {
            Ok(()) => {
                frames += 1;
                if first_ms.is_none() {
                    first_ms = Some(t0.elapsed().as_secs_f64() * 1000.0);
                }
                if info.TotalMetadataBufferSize > 0 {
                    let mut buf = vec![RECT::default(); 512];
                    let mut req = 0u32;
                    let r = dup.GetFrameDirtyRects(
                        (buf.len() * std::mem::size_of::<RECT>()) as u32,
                        buf.as_mut_ptr(),
                        &mut req,
                    );
                    if r.is_ok() || r.err().map(|e| e.code()) == Some(DXGI_ERROR_MORE_DATA) {
                        max_dirty = max_dirty.max(req / std::mem::size_of::<RECT>() as u32);
                    }
                }
                if info.LastMouseUpdateTime != 0 {
                    pos_updates += 1;
                }
                if info.PointerShapeBufferSize > 0 {
                    let mut buf = vec![0u8; info.PointerShapeBufferSize as usize];
                    let mut req = 0u32;
                    let mut si = DXGI_OUTDUPL_POINTER_SHAPE_INFO::default();
                    if dup
                        .GetFramePointerShape(
                            buf.len() as u32,
                            buf.as_mut_ptr() as *mut c_void,
                            &mut req,
                            &mut si,
                        )
                        .is_ok()
                    {
                        shape = Some((si.Width, si.Height, si.Type));
                    }
                }
                let _ = dup.ReleaseFrame();
            }
            Err(e) => {
                if first_err.is_empty() {
                    first_err = hex(&e);
                }
            }
        }
    }
    if frames > 0 {
        row("dxgi_frame", true);
        row("dxgi_frame_first_ms", format!("{:.0}", first_ms.unwrap_or(0.0)));
        row("dxgi_frames_of_12", frames);
    } else {
        row("dxgi_frame", format!("false {}", first_err));
    }
    row("dxgi_dirty_rects", max_dirty);
    row("dxgi_pointer_shape", shape.is_some() || pos_updates > 0);
    row("dxgi_pointer_shape_fetched", shape.is_some());
    if let Some((w, h, t)) = shape {
        row("dxgi_pointer_shape_size", format!("{}x{}", w, h));
        row("dxgi_pointer_shape_type", t);
    }
    row("dxgi_pointer_position_updates", pos_updates);
}
