// The two macOS grants the screen helper (MOSS Screen.app) holds alone, and the words the engine says about them. The helper
// reads them (`permissions`, never a prompt) and asks for them only on `ask`, which a person's press sends (`screen.ask`).

/** What macOS has granted the helper: Screen Recording (viewing) and Accessibility (control). */
export interface ScreenGrants {
  screenRecording: boolean;
  accessibility: boolean;
  /** Whether macOS has Screen Recording on for the helper while this process of it still goes without: only a new start gives it. `undefined`: it can't tell. */
  restart?: boolean;
}

/** What `screen.permissions` and `screen.ask` answer. `available: false` (with the `reason`) where this computer has no helper. */
export interface ScreenPermissionsAnswer extends Omit<ScreenGrants, "restart"> {
  available: boolean;
  reason?: string;
  /** Said only by a Windows or Linux computer (a Mac's answer has neither). */
  os?: "windows" | "linux";
  /** Linux: which desktop path the person is on. */
  session?: "x11" | "wayland";
}

/** Why a display list or a watch is refused while Screen Recording is off. */
export const SCREEN_RECORDING_OFF = "In System Settings → Privacy & Security → Screen Recording, allow MOSS Screen to view this Mac.";

/** The one line the control stream answers input with while Accessibility is off (viewing goes on). */
export const ACCESSIBILITY_OFF = "To control this Mac, allow MOSS Screen in System Settings → Privacy & Security → Accessibility. Viewing still works.";

/** How a stream ends when macOS ends the capture because the permission was declined or is pending (it asks again about once a month). */
export const PERMISSION_STOPPED = "macOS is asking on that Mac whether to keep allowing screen viewing: someone has to click Allow there, and until then viewing stops.";

/** Why the helper is not there, when the plugin runtime that starts it is not. */
export const HELPER_RUNTIME_MISSING = "the screen helper can't start here: MOSS's plugin runtime, which starts it, isn't available";
