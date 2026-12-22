//! SendInput into a plain top-level window this probe creates, with an EDIT child.
use screenprobe::*;
use std::mem::size_of;
use std::sync::atomic::{AtomicI32, Ordering::SeqCst};
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

static DOWN: AtomicI32 = AtomicI32::new(0);
static UP: AtomicI32 = AtomicI32::new(0);
static X: AtomicI32 = AtomicI32::new(-1);
static Y: AtomicI32 = AtomicI32::new(-1);

unsafe extern "system" fn proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    match m {
        WM_LBUTTONDOWN | WM_LBUTTONUP => {
            if m == WM_LBUTTONDOWN {
                DOWN.store(1, SeqCst);
                X.store((l.0 & 0xffff) as i16 as i32, SeqCst);
                Y.store(((l.0 >> 16) & 0xffff) as i16 as i32, SeqCst);
            } else {
                UP.store(1, SeqCst);
            }
            LRESULT(0)
        }
        _ => DefWindowProcW(h, m, w, l),
    }
}

fn main() {
    require_ci();
    unsafe { run() }
}

unsafe fn mouse(dx: i32, dy: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

unsafe fn key(vk: u16, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

unsafe fn send(inputs: &[INPUT]) -> u32 {
    SendInput(inputs, size_of::<INPUT>() as i32)
}

unsafe fn text(edit: HWND) -> String {
    let mut buf = [0u16; 128];
    let n = GetWindowTextW(edit, &mut buf);
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

unsafe fn run() {
    let _ = SetProcessDPIAware();
    let hwnd = match make_window(Some(proc), w!("ScreenInput"), 100, 100, 420, 340) {
        Ok(h) => h,
        Err(e) => {
            fail("sendinput_click_received", format!("window {}", hex(&e)));
            return;
        }
    };
    let inst = GetModuleHandleW(None).unwrap();
    let edit = CreateWindowExW(
        WINDOW_EX_STYLE(0),
        w!("EDIT"),
        w!(""),
        WS_CHILD | WS_VISIBLE | WS_BORDER,
        5,
        5,
        380,
        30,
        hwnd,
        None,
        inst,
        None,
    );
    let edit = match edit {
        Ok(e) => e,
        Err(e) => {
            fail("sendinput_unicode_matches", format!("edit {}", hex(&e)));
            return;
        }
    };
    pump(300);

    // The click: absolute, over the virtual desktop, at the centre of the client area.
    let mut rc = RECT::default();
    let _ = GetClientRect(hwnd, &mut rc);
    let (cx, cy) = ((rc.right - rc.left) / 2, (rc.bottom - rc.top) / 2);
    let mut pt = POINT { x: cx, y: cy };
    let _ = windows::Win32::Graphics::Gdi::ClientToScreen(hwnd, &mut pt);
    let (vx, vy) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
    let (vw, vh) = (GetSystemMetrics(SM_CXVIRTUALSCREEN), GetSystemMetrics(SM_CYVIRTUALSCREEN));
    row("sendinput_virtual_screen", format!("{}x{}", vw, vh));
    let nx = (((pt.x - vx) as i64 * 2 + 1) * 65536 / (vw as i64 * 2)) as i32;
    let ny = (((pt.y - vy) as i64 * 2 + 1) * 65536 / (vh as i64 * 2)) as i32;
    let base = MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    let n1 = send(&[mouse(nx, ny, base | MOUSEEVENTF_MOVE)]);
    pump(200);
    let n2 = send(&[mouse(nx, ny, base | MOUSEEVENTF_LEFTDOWN)]);
    pump(200);
    let n3 = send(&[mouse(nx, ny, base | MOUSEEVENTF_LEFTUP)]);
    pump(300);
    let got = DOWN.load(SeqCst) == 1 && UP.load(SeqCst) == 1;
    if got {
        row("sendinput_click_received", true);
    } else {
        row(
            "sendinput_click_received",
            format!("false (down={} up={} sent={}/{}/{})", DOWN.load(SeqCst), UP.load(SeqCst), n1, n2, n3),
        );
    }
    row("sendinput_position", format!("{},{}", X.load(SeqCst), Y.load(SeqCst)));
    row("sendinput_position_expected", format!("{},{}", cx, cy));

    // Keys. The click activated our window; say whether it is in front.
    let _ = SetForegroundWindow(hwnd);
    let _ = SetFocus(edit);
    pump(200);
    row("sendinput_foreground", GetForegroundWindow() == hwnd);
    row("sendinput_edit_focus", GetFocus() == edit);

    let mut ev = Vec::new();
    for u in "aZ9\u{e9}".encode_utf16() {
        ev.push(key(0, u, KEYEVENTF_UNICODE));
        ev.push(key(0, u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
    let sent = send(&ev);
    pump(400);
    let got = text(edit);
    if got == "aZ9\u{e9}" {
        row("sendinput_unicode_matches", true);
    } else {
        row(
            "sendinput_unicode_matches",
            format!("false (sent {}, got {} chars)", sent, got.chars().count()),
        );
    }

    let _ = SetWindowTextW(edit, w!(""));
    let _ = SetFocus(edit);
    pump(100);
    let vk = [
        key(VK_SHIFT.0, 0, KEYBD_EVENT_FLAGS(0)),
        key(0x41, 0, KEYBD_EVENT_FLAGS(0)),
        key(0x41, 0, KEYEVENTF_KEYUP),
        key(VK_SHIFT.0, 0, KEYEVENTF_KEYUP),
    ];
    let sent = send(&vk);
    pump(400);
    let got = text(edit);
    if got == "A" {
        row("sendinput_vk_matches", true);
    } else {
        row(
            "sendinput_vk_matches",
            format!("false (sent {}, got {} chars)", sent, got.chars().count()),
        );
    }
}
