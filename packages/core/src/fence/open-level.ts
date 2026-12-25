// Whether what a bot or an agent runs here goes as the person's own command would, with no sandbox. This is the one place that says it: the draw of a bot's
// and a session's sandbox, the turn loop, the approval check, the broker and the texts a model reads all ask here, so none of them can say another thing.
//
// Open means: any folder, the network, the person's signed-in tools; the file tools reach the same places. What still holds is the person's own: their
// "Always block", and their read rules for the file tools (nothing outside a sandbox can hold a command to them; the texts say so).
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import type { Level, Os } from "@waifucave/moss-protocol";

const hostOsNow = (): Os => (process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux");

/** Fully automatic, on macOS and Linux. */
export function opensAt(level: Level | undefined, os: Os = hostOsNow()): boolean {
  return level === "automatic" && os !== "windows";
}

/** The runtime's settings for a session that is open: no sandbox, and nothing for its file tools to be held to. */
export function openSandbox(): SandboxSettingsConfig { return { enabled: false }; }
export const isOpenSandbox = (s: SandboxSettingsConfig | undefined): boolean => s?.enabled === false;
