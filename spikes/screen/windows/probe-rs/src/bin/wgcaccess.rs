//! GraphicsCaptureAccess::RequestAccessAsync(Borderless): a plain API call; the probe never
//! answers anything it might raise. The workflow step bounds it with a timeout.
use screenprobe::*;
use windows::Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind};
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

fn main() {
    require_ci();
    unsafe {
        let _ = RoInitialize(RO_INIT_MULTITHREADED);
    }
    let res = GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)
        .and_then(|op| op.get());
    match res {
        Ok(st) if st == AppCapabilityAccessStatus::Allowed => row("wgc_borderless_access", true),
        Ok(st) => row("wgc_borderless_access", format!("false (status {})", st.0)),
        Err(e) => fail("wgc_borderless_access", hex(&e)),
    }
}
