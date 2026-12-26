//! The display and the computer kept awake while someone watches. Windows ties the request to the thread that made it, so it is made and
//! dropped on the helper's own loop, with the stream. A display that is already off comes on with the person's first input.

use moss_screen_core::awake::Place;
use std::ffi::c_void;
use std::marker::PhantomData;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};
use windows::core::PWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Power::{
    PowerSettingRegisterNotification, SetThreadExecutionState, DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    POWERBROADCAST_SETTING,
};
use windows::Win32::System::RemoteDesktop::{WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK};
use windows::Win32::System::SystemServices::GUID_CONSOLE_DISPLAY_STATE;
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_MOVE, MOUSEINPUT};
use windows::Win32::UI::WindowsAndMessaging::DEVICE_NOTIFY_CALLBACK;

/// Holds the display on until it is dropped. Not `Send`: it belongs to the thread that made it.
pub struct Awake(PhantomData<*const ()>);

impl Awake {
    pub fn hold() -> Self {
        // SAFETY: a plain call that only sets this thread's own request.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED) };
        Awake(PhantomData)
    }
}

impl Drop for Awake {
    fn drop(&mut self) {
        // SAFETY: as above; this gives the request back.
        unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
    }
}

/// The display's state as Windows last said it: 0 off, 1 on, 2 dimmed; not said yet.
const UNSAID: u32 = u32::MAX;
static DISPLAY: AtomicU32 = AtomicU32::new(UNSAID);

/// Windows says the state once as the notice is asked for, and then at each change.
unsafe extern "system" fn display_said(_context: *const c_void, _kind: u32, setting: *const c_void) -> u32 {
    // SAFETY: for this notice `setting` is a POWERBROADCAST_SETTING whose data is one u32; it is copied out here.
    if let Some(s) = unsafe { setting.cast::<POWERBROADCAST_SETTING>().as_ref() } {
        if s.PowerSetting == GUID_CONSOLE_DISPLAY_STATE && s.DataLength >= 4 {
            DISPLAY.store(unsafe { s.Data.as_ptr().cast::<u32>().read_unaligned() }, Ordering::SeqCst);
        }
    }
    0
}

/// The display and the lock of this session, for `moss-screen --awake`.
pub struct Session {
    held: Option<Awake>,
}

impl Session {
    pub fn new() -> Self {
        // Kept for the life of the process, which is what the notice lasts for.
        let to = Box::leak(Box::new(DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS { Callback: Some(display_said), Context: std::ptr::null_mut() }));
        let mut registration: *mut c_void = std::ptr::null_mut();
        // SAFETY: with DEVICE_NOTIFY_CALLBACK the recipient is a pointer to these parameters, which are never freed.
        let _ = unsafe { PowerSettingRegisterNotification(&GUID_CONSOLE_DISPLAY_STATE, DEVICE_NOTIFY_CALLBACK, HANDLE(std::ptr::from_mut(to).cast()), &mut registration) };
        let session = Session { held: None };
        session.wait(Duration::from_secs(1), |s| s != UNSAID);
        session
    }

    fn wait(&self, most: Duration, ok: impl Fn(u32) -> bool) -> bool {
        let end = Instant::now() + most;
        while !ok(DISPLAY.load(Ordering::SeqCst)) {
            if Instant::now() >= end {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        true
    }
}

impl Default for Session {
    fn default() -> Self {
        Self::new()
    }
}

/// The pointer one pixel to the side and back: Windows turns a display on for the person's input, and for no program's word.
fn nudge() {
    let by = |dx: i32| INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_MOVE, time: 0, dwExtraInfo: 0 } } };
    // SAFETY: two fully built INPUT records.
    unsafe { SendInput(&[by(1), by(-1)], size_of::<INPUT>() as i32) };
}

impl Place for Session {
    fn wake(&mut self) -> bool {
        // A Windows that never said it is taken to have its display on: nothing is pressed for a guess.
        if DISPLAY.load(Ordering::SeqCst) != 0 {
            return true;
        }
        nudge();
        self.wait(Duration::from_secs(4), |s| s != 0)
    }

    /// Whether Windows says the session is locked; a prompt of its own (UAC) is no lock.
    fn locked(&mut self) -> bool {
        let (mut buffer, mut bytes) = (PWSTR::null(), 0u32);
        // SAFETY: Windows allocates the answer, which is read once and freed.
        unsafe {
            if WTSQuerySessionInformationW(None, WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buffer, &mut bytes).is_err() || buffer.is_null() {
                return false;
            }
            let info = buffer.0.cast::<WTSINFOEXW>().read_unaligned();
            WTSFreeMemory(buffer.0.cast());
            bytes as usize >= size_of::<WTSINFOEXW>() && info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags as u32 == WTS_SESSIONSTATE_LOCK
        }
    }

    fn hold(&mut self, on: bool) {
        if !on {
            self.held = None;
        } else if self.held.is_none() {
            self.held = Some(Awake::hold());
        }
    }
}
