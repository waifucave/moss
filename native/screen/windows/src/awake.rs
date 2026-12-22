//! The display and the computer kept awake while someone watches. Windows ties the request to the thread that made it, so it is made and
//! dropped on the helper's own loop, with the stream. A display that is already off comes on with the person's first input.

use std::marker::PhantomData;
use windows::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};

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
