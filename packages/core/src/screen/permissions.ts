// The two macOS grants the screen helper (MOSS Screen.app) holds alone, and the words the engine says about them. The helper
// reads them (`permissions`, never a prompt) and asks for them only on `ask`, which a person's press sends (`screen.ask`).

/** What macOS has granted the helper: Screen Recording (viewing) and Accessibility (control). */
export interface ScreenGrants {
  screenRecording: boolean;
  accessibility: boolean;
  /** Whether macOS has Screen Recording on for the helper while this process of it still goes without: only a new start gives it. `undefined`: it can't tell. */
  restart?: boolean;
  /** The first missing grant macOS already has an entry for, which is off or doesn't count for this copy: asking shows nothing. */
  refused?: ScreenGrantName;
  /** The helper's own identifier, which macOS's entries name. */
  id?: string;
}

export type ScreenGrantName = "screenRecording" | "accessibility";

/** What `screen.permissions` and `screen.ask` answer. `available: false` (with the `reason`) where this computer has no helper. */
export interface ScreenPermissionsAnswer extends Omit<ScreenGrants, "restart" | "refused" | "id"> {
  available: boolean;
  reason?: string;
  /** Said only by a Windows or Linux computer (a Mac's answer has neither). */
  os?: "windows" | "linux";
  /** Linux: which desktop path the person is on. */
  session?: "x11" | "wayland";
  /** macOS has an entry for MOSS Screen that gives nothing: `off`, or `older`, made for a copy signed differently (its switch may be on). */
  entry?: "off" | "older";
}

const TCC_SERVICE: Record<ScreenGrantName, string> = { screenRecording: "kTCCServiceScreenCapture", accessibility: "kTCCServiceAccessibility" };

/** Whether macOS has just said that its entry for `id` was made for a copy signed differently. Only its log tells this from a switch that is off: the
 *  privacy daemon writes one line at each read (seen on macOS 27). `false` when the log doesn't say or can't be read. */
export async function olderEntry(id: string, grant: ScreenGrantName, read: (argv: string[]) => Promise<string> = readLog): Promise<boolean> {
  if (!/^[\w.-]{1,128}$/.test(id)) return false;
  const line = `Failed to match existing code requirement for subject ${id} and service ${TCC_SERVICE[grant]}`;
  const text = await read(["/usr/bin/log", "show", "--last", "2m", "--style", "compact", "--predicate", `process == "tccd" AND eventMessage CONTAINS "${line}"`]).catch(() => "");
  return text.includes(line);
}

async function readLog(argv: string[]): Promise<string> {
  const p = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const timer = setTimeout(() => p.kill(), 6_000);
  try { return await new Response(p.stdout).text(); } finally { clearTimeout(timer); }
}

/** Why a display list or a watch is refused while Screen Recording is off. */
export const SCREEN_RECORDING_OFF = "In System Settings → Privacy & Security → Screen Recording, allow MOSS Screen to view this Mac.";

/** The one line the control stream answers input with while Accessibility is off (viewing goes on). */
export const ACCESSIBILITY_OFF = "To control this Mac, allow MOSS Screen in System Settings → Privacy & Security → Accessibility. Viewing still works.";

/** How a stream ends when macOS ends the capture because the permission was declined or is pending (it asks again about once a month). */
export const PERMISSION_STOPPED = "macOS is asking on that Mac whether to keep allowing screen viewing: someone has to click Allow there, and until then viewing stops.";

/** Why the helper is not there, when the plugin runtime that starts it is not. */
export const HELPER_RUNTIME_MISSING = "the screen helper can't start here: MOSS's plugin runtime, which starts it, isn't available";
