// Rows (or the part of a row) that are not run on Linux, and why: the way the acceptance run says "this is a macOS behaviour by design",
// beside measured.ts's "measured on the Mac only". A row that cannot mean the same thing on Linux does not pass there and is not
// deleted: its detail starts with the marker below and a reason, and the unit's verdict (scripts/ci/acceptance-unit.ts) lists it as "not on
// Linux", never as a pass. Only the rows named here may say it (a marker on any other row is a problem), and a marker is never a way to
// hide a fault: each reason names the macOS-only thing the row proves (a spec decision), not a thing that is broken on Linux.
export const NOT_ON_LINUX = "NOT ON LINUX";
/** The same for Windows (no plugin fence or window glass there either): the judge lists such a row as "not on Windows". */
export const NOT_ON_WINDOWS_MARK = "NOT ON WINDOWS";

/** The rows (by the start of their names) that may say it, with the reason the table prints. */
export const NOT_ON_LINUX_ROWS: readonly { prefix: string; reason: string }[] = [
  { prefix: "a folder-installed plugin's command hook fires on its event, fenced", reason: "its refusals are the plugin fence's, which only macOS has: plugin code on Linux and Windows runs as the user (spec §5.2, item 58)" },
  { prefix: "a folder-installed plugin's stdio MCP server lists and answers, fenced", reason: "its refusals are the plugin fence's, which only macOS has: plugin code on Linux and Windows runs as the user (spec §5.2, item 58)" },
  { prefix: "a plugin's own network: its granted host through its proxy", reason: "the per-plugin network proxy is the plugin fence's, which only macOS has: plugin code on Linux and Windows runs as the user (spec §5.2, item 58)" },
  { prefix: "manifest fields on the app:", reason: "its P5 clause (a program or folder named on the card as outside the plugin's sandbox) is the plugin sandbox's, which only macOS has: plugin code on Linux and Windows runs as the user (spec §5.2, item 58); the rest of the row runs" },
  { prefix: "the window's glass:", reason: "the see-through sidebar over what is behind the window is macOS's window material, which Linux has no counterpart of; the bar's frost and tint over a panned block (CSS) are still checked" },
  { prefix: "the 3D panel draws in the real app:", reason: "the window capture does not answer on the Linux runner, so the canvas's pixels, the figure drawn and the pose's change on screen are not read there; the panel, the box in its list, the WebGL renderer, the figure added and posed by the session's tools, and the Pose bar are still checked" },
  { prefix: "live folders: a Mac's live folder is in its mount table", reason: "a Mac's live folder is the session's own mount, in the system's mount table while the session has it; on Linux it lives only in its own command's namespace, never in a table this run can read (the life row checks nothing is left mounted there)" },
  { prefix: "live folders: the engine itself never opens a path inside a live folder", reason: "it is judged on a Mac and on Linux; on Windows the row is not judged yet (the trace is still printed at the unit's end)" },
  { prefix: "preview-device:", reason: "the Simulator's streaming and touch tool is a macOS program (its download is for darwin-arm64), and the unit runs in its own macOS job only" },
  { prefix: "the background host (lane HS)", reason: "a restarted engine adopts a running host by the host's OS lock, which only macOS has (Linux's host holds none; its service manager's start of a running unit does nothing); the rest of the row ran, with the host's pid taken from the harness's own record of the process it started" },
];

/** The other way round: a row that proves a Linux behaviour by design and cannot mean the same on a Mac. Its detail starts with
 *  this marker, a reason and what was still checked; the unit's verdict lists it as "not on macOS", never as a pass. */
export const NOT_ON_MAC = "NOT ON MACOS";

/** The rows (by the start of their names) that may say it, with the reason the table prints. */
export const NOT_ON_MAC_ROWS: readonly { prefix: string; reason: string }[] = [
  { prefix: "live folders: with the session's local ports (the default)", reason: "a session's local ports are Linux's (its commands share one private network); on a Mac a bot's command can't listen on loopback in the sandbox, so there is no server for a later command to reach" },
];

/** A row's detail on a Mac for what is Linux-only: the marker, the reason, and what was still checked here. */
export const notOnMac = (reason: string, checkedHere = ""): string => `${NOT_ON_MAC}: ${reason}${checkedHere === "" ? "" : `; checked here: ${checkedHere}`}`;

/** Whether this run is on Linux. */
export const onLinux = (): boolean => process.platform === "linux";
/** Whether this run is on an OS with no plugin fence or window glass: Linux, and Windows (plugin code runs as the user there too, spec §5.2 item 58). Its rows say "NOT ON WINDOWS" there
 *  (`notOnLinux` picks the marker by platform); each reason names the macOS-only thing the row proves. */
export const onUnfencedOs = (): boolean => process.platform === "linux" || process.platform === "win32";

/** A row's detail on Linux for what is macOS-only: the marker, the reason, and what was still checked here. */
export const notOnLinux = (reason: string, checkedHere = ""): string => `${process.platform === "win32" ? NOT_ON_WINDOWS_MARK : NOT_ON_LINUX}: ${reason}${checkedHere === "" ? "" : `; checked here: ${checkedHere}`}`;
