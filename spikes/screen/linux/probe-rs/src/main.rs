//! X11 probe on a running Xvfb: MIT-SHM capture, XDamage, XFixes cursor image, XTEST input
//! read back in this same process, XRandR monitors. Probe code only; refuses off a hosted runner.
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::*;
use x11rb::protocol::{damage, randr, shm, xfixes, xtest, Event};
use x11rb::rust_connection::RustConnection;

fn runner() -> String {
    std::env::var("SCREEN_RUNNER").unwrap_or_else(|_| "linux".into())
}
fn row(name: &str, v: impl std::fmt::Display) {
    println!("[screen] {} {}={}", runner(), name, v);
}
fn fail(name: &str, why: impl std::fmt::Display) {
    row(name, format!("false (can't run: {})", why));
}

fn main() {
    if std::env::var("RUNNER_ENVIRONMENT").ok().as_deref() != Some("github-hosted") {
        eprintln!("refusing: this probe runs only on a github-hosted runner");
        std::process::exit(2);
    }
    let (conn, num) = match x11rb::connect(None) {
        Ok(c) => c,
        Err(e) => {
            fail("xshm_frame", format!("connect {}", e));
            return;
        }
    };
    let screen = conn.setup().roots[num].clone();
    let root = screen.root;
    let (w, h) = (screen.width_in_pixels, screen.height_in_pixels);
    row("x11_screen", format!("{}x{}", w, h));

    // Paint the root so a capture has something to see.
    let _ = conn.change_window_attributes(root, &ChangeWindowAttributesAux::new().background_pixel(0x336699));
    let _ = conn.clear_area(false, root, 0, 0, 0, 0);
    let _ = conn.flush();

    xshm(&conn, root, w, h);
    xdamage(&conn, root);
    xfixes_cursor(&conn);
    xtest_click(&conn, root);
    xrandr(&conn, root);
}

fn xshm(conn: &RustConnection, root: Window, w: u16, h: u16) {
    let ver = match shm::query_version(conn).map_err(|e| e.to_string()).and_then(|c| c.reply().map_err(|e| e.to_string())) {
        Ok(v) => v,
        Err(e) => {
            fail("xshm_frame", format!("no MIT-SHM: {}", e));
            return;
        }
    };
    row("xshm_version", format!("{}.{}", ver.major_version, ver.minor_version));
    let size = w as usize * h as usize * 4;
    unsafe {
        let id = libc::shmget(libc::IPC_PRIVATE, size, libc::IPC_CREAT | 0o600);
        if id < 0 {
            fail("xshm_frame", "shmget failed");
            return;
        }
        let ptr = libc::shmat(id, std::ptr::null(), 0);
        if ptr as isize == -1 {
            libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
            fail("xshm_frame", "shmat failed");
            return;
        }
        let seg = conn.generate_id().unwrap();
        let ok = shm::attach(conn, seg, id as u32, false).map(|c| c.check().is_ok()).unwrap_or(false);
        // Marked for removal now; it lives until the server and this process detach.
        libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
        if !ok {
            fail("xshm_frame", "ShmAttach refused");
            libc::shmdt(ptr);
            return;
        }
        let t0 = Instant::now();
        match shm::get_image(conn, root, 0, 0, w, h, !0, ImageFormat::Z_PIXMAP.into(), seg, 0)
            .map_err(|e| e.to_string())
            .and_then(|c| c.reply().map_err(|e| e.to_string()))
        {
            Ok(r) => {
                let bytes = std::slice::from_raw_parts(ptr as *const u8, size.min(r.size as usize));
                let nonblack = bytes.iter().any(|&b| b != 0);
                row("xshm_frame", nonblack);
                row("xshm_frame_ms", format!("{:.1}", t0.elapsed().as_secs_f64() * 1000.0));
                row("xshm_frame_size", format!("{}x{}", w, h));
                row("xshm_depth", r.depth);
            }
            Err(e) => fail("xshm_frame", format!("ShmGetImage {}", e)),
        }
        let _ = shm::detach(conn, seg);
        libc::shmdt(ptr);
    }
}

fn xdamage(conn: &RustConnection, root: Window) {
    if damage::query_version(conn, 1, 1).map_err(|e| e.to_string()).and_then(|c| c.reply().map_err(|e| e.to_string())).is_err() {
        fail("xdamage_event", "no DAMAGE extension");
        return;
    }
    let d = conn.generate_id().unwrap();
    if damage::create(conn, d, root, damage::ReportLevel::NON_EMPTY).map(|c| c.check().is_ok()).unwrap_or(false) == false {
        fail("xdamage_event", "damage::create refused");
        return;
    }
    let gc = conn.generate_id().unwrap();
    let _ = conn.create_gc(gc, root, &CreateGCAux::new().foreground(0xff0000));
    let _ = conn.poly_fill_rectangle(root, gc, &[Rectangle { x: 50, y: 50, width: 200, height: 120 }]);
    let _ = conn.flush();
    let end = Instant::now() + Duration::from_secs(2);
    let mut got = false;
    while Instant::now() < end {
        match conn.poll_for_event() {
            Ok(Some(Event::DamageNotify(_))) => {
                got = true;
                break;
            }
            Ok(Some(_)) => {}
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break,
        }
    }
    row("xdamage_event", got);
}

fn xfixes_cursor(conn: &RustConnection) {
    if xfixes::query_version(conn, 5, 0).map_err(|e| e.to_string()).and_then(|c| c.reply().map_err(|e| e.to_string())).is_err() {
        fail("xfixes_cursor", "no XFIXES extension");
        return;
    }
    match xfixes::get_cursor_image(conn).map_err(|e| e.to_string()).and_then(|c| c.reply().map_err(|e| e.to_string())) {
        Ok(c) => {
            row("xfixes_cursor", format!("{}x{}", c.width, c.height));
            row("xfixes_cursor_hotspot", format!("{},{}", c.xhot, c.yhot));
        }
        Err(e) => fail("xfixes_cursor", e),
    }
}

fn xtest_click(conn: &RustConnection, root: Window) {
    if xtest::get_version(conn, 2, 2).map_err(|e| e.to_string()).and_then(|c| c.reply().map_err(|e| e.to_string())).is_err() {
        fail("xtest_move_click_same_process", "no XTEST extension");
        return;
    }
    // A small window under the click, listening for the button events.
    let win = conn.generate_id().unwrap();
    let _ = conn.create_window(
        0,
        win,
        root,
        300,
        200,
        100,
        100,
        0,
        WindowClass::INPUT_OUTPUT,
        0,
        &CreateWindowAux::new().event_mask(EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE),
    );
    let _ = conn.map_window(win);
    let _ = conn.flush();
    let _ = conn.get_input_focus().map(|c| c.reply());
    let fake = |t: u8, detail: u8, x: i16, y: i16| {
        let _ = xtest::fake_input(conn, t, detail, 0, root, x, y, 0);
    };
    fake(MOTION_NOTIFY_EVENT, 0, 321, 234);
    fake(BUTTON_PRESS_EVENT, 1, 0, 0);
    fake(BUTTON_RELEASE_EVENT, 1, 0, 0);
    let _ = conn.flush();
    let _ = conn.get_input_focus().map(|c| c.reply());
    let pos = conn
        .query_pointer(root)
        .ok()
        .and_then(|c| c.reply().ok())
        .map(|r| (r.root_x, r.root_y));
    let (mut press, mut release, mut at) = (false, false, (-1i16, -1i16));
    let end = Instant::now() + Duration::from_millis(1500);
    while Instant::now() < end && !(press && release) {
        match conn.poll_for_event() {
            Ok(Some(Event::ButtonPress(e))) => {
                press = true;
                at = (e.event_x, e.event_y);
            }
            Ok(Some(Event::ButtonRelease(_))) => release = true,
            Ok(Some(_)) => {}
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break,
        }
    }
    row("xtest_pointer", pos.map(|p| format!("{},{}", p.0, p.1)).unwrap_or_else(|| "none".into()));
    row("xtest_click_received", press && release);
    row("xtest_click_position", format!("{},{}", at.0, at.1));
    let moved = pos == Some((321, 234));
    if moved && press && release {
        row("xtest_move_click_same_process", true);
    } else {
        row("xtest_move_click_same_process", format!("false (moved={} press={} release={})", moved, press, release));
    }
}

fn xrandr(conn: &RustConnection, root: Window) {
    match randr::get_monitors(conn, root, true).map_err(|e| e.to_string()).and_then(|c| c.reply().map_err(|e| e.to_string())) {
        Ok(m) => {
            row("xrandr_monitors", m.monitors.len());
            if let Some(f) = m.monitors.first() {
                row("xrandr_first_monitor", format!("{}x{}", f.width, f.height));
            }
        }
        Err(e) => fail("xrandr_monitors", e),
    }
}
