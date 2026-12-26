// Whether what a bot or an agent runs here goes as the person's own command would, with no sandbox. This is the one place that says it: the draw of a bot's
// and a session's sandbox, the turn loop, the approval check, the broker and the texts a model reads all ask here, so none of them can say another thing.
//
// Open means: any folder, the network, the person's signed-in tools; the file tools reach the same places. What still holds is the person's own: their
// "Always block", and their read rules for the file tools (nothing outside a sandbox can hold a command to them; the texts say so).
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Level, Os } from "@waifucave/moss-protocol";

const hostOsNow = (): Os => (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");

/** The system whose levels are asked about. `"none"`: one whose levels open nothing (rows about a session held to its folders). */
export type OpensOn = Os | "none";

/** Ask if risky, accept edits and fully automatic, on every system. */
export function opensAt(level: Level | undefined, os: OpensOn = hostOsNow()): boolean {
  return (level === "automatic" || level === "ask-risky" || level === "accept-edits") && os !== "none";
}

/** Of those, the ones where an act that isn't plainly harmless is read by the reviewer before it runs, and what it finds really risky asks on a card. */
export function judgesAt(level: Level | undefined, os: OpensOn = hostOsNow()): boolean {
  return opensAt(level, os) && level !== "automatic";
}

/** The runtime's settings for a session that is open: no sandbox, and nothing for its file tools to be held to. */
export function openSandbox(): SandboxSettingsConfig { return { enabled: false }; }
export const isOpenSandbox = (s: SandboxSettingsConfig | undefined): boolean => s?.enabled === false;
