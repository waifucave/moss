//! Windows.Graphics.Capture of the primary monitor through a free-threaded frame pool.
use screenprobe::*;
use std::time::{Duration, Instant};
use windows::core::{factory, w, Interface};
use windows::Graphics::Capture::*;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, POINT};
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::{IDXGIAdapter, IDXGIDevice};
use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTOPRIMARY};
use windows::Win32::System::WinRT::Direct3D11::CreateDirect3D11DeviceFromDXGIDevice;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};
use windows::Win32::UI::WindowsAndMessaging::SetProcessDPIAware;

fn main() {
    require_ci();
    unsafe { run() }
}

unsafe fn run() {
    let _ = SetProcessDPIAware();
    let _ = RoInitialize(RO_INIT_MULTITHREADED);
    match GraphicsCaptureSession::IsSupported() {
        Ok(true) => row("wgc_supported", true),
        Ok(false) => {
            row("wgc_supported", false);
            return;
        }
        Err(e) => {
            fail("wgc_supported", hex(&e));
            return;
        }
    }
    let hmon = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
    let item: GraphicsCaptureItem = match factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
        .and_then(|i| i.CreateForMonitor(hmon))
    {
        Ok(i) => i,
        Err(e) => {
            fail("wgc_frame", format!("CreateForMonitor {}", hex(&e)));
            return;
        }
    };
    let mut dev: Option<ID3D11Device> = None;
    let mut r = D3D11CreateDevice(
        None::<&IDXGIAdapter>,
        D3D_DRIVER_TYPE_HARDWARE,
        HMODULE::default(),
        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        None,
        D3D11_SDK_VERSION,
        Some(&mut dev),
        None,
        None,
    );
    let mut driver = "hardware";
    if r.is_err() || dev.is_none() {
        dev = None;
        driver = "warp";
        r = D3D11CreateDevice(
            None::<&IDXGIAdapter>,
            D3D_DRIVER_TYPE_WARP,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut dev),
            None,
            None,
        );
    }
    if let Err(e) = r {
        fail("wgc_frame", format!("D3D11CreateDevice {}", hex(&e)));
        return;
    }
    println!("[screen] {} wgc_d3d_driver_{}=true", runner(), driver);
    let d3d: IDirect3DDevice = match (|| -> windows::core::Result<IDirect3DDevice> {
        let dxgi: IDXGIDevice = dev.unwrap().cast()?;
        CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()
    })() {
        Ok(d) => d,
        Err(e) => {
            fail("wgc_frame", format!("device wrap {}", hex(&e)));
            return;
        }
    };
    let size = item.Size().unwrap_or_default();
    row("wgc_item_size", format!("{}x{}", size.Width, size.Height));
    let pool = match Direct3D11CaptureFramePool::CreateFreeThreaded(
        &d3d,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        2,
        size,
    ) {
        Ok(p) => p,
        Err(e) => {
            fail("wgc_frame", format!("CreateFreeThreaded {}", hex(&e)));
            return;
        }
    };
    let session = match pool.CreateCaptureSession(&item) {
        Ok(s) => s,
        Err(e) => {
            fail("wgc_frame", format!("CreateCaptureSession {}", hex(&e)));
            return;
        }
    };
    match session.SetIsBorderRequired(false) {
        Ok(()) => row("wgc_border_optional", true),
        Err(e) => row("wgc_border_optional", format!("false {}", hex(&e))),
    }
    match session.SetIsCursorCaptureEnabled(false) {
        Ok(()) => row("wgc_cursor_toggle", true),
        Err(e) => row("wgc_cursor_toggle", format!("false {}", hex(&e))),
    }
    if let Err(e) = session.StartCapture() {
        fail("wgc_frame", format!("StartCapture {}", hex(&e)));
        return;
    }
    // Something moving on screen so a frame is produced even on a still desktop.
    let _ = make_window(None, w!("ScreenWgc"), 100, 100, 300, 200);
    let t0 = Instant::now();
    let mut got = false;
    while t0.elapsed() < Duration::from_secs(5) {
        pump(50);
        if let Ok(frame) = pool.TryGetNextFrame() {
            let cs = frame.ContentSize().unwrap_or_default();
            row("wgc_frame", true);
            row("wgc_frame_size", format!("{}x{}", cs.Width, cs.Height));
            row("wgc_frame_ms", format!("{:.0}", t0.elapsed().as_secs_f64() * 1000.0));
            got = true;
            break;
        }
    }
    if !got {
        row("wgc_frame", "false (no frame in 5 s)");
    }
    let _ = session.Close();
    let _ = pool.Close();
}
