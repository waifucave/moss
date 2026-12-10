// Every string the sidebar shows, in one place, for the move to `moss.` keys (plan, F-M3).
import type { AgentStatus } from "./types";

const n = (count: number, one: string, many: string) => (count === 1 ? one : many.replace("#", String(count)));

export const S = {
  app: "MOSS",
  nav: "MOSS",
  newSession: "New session",
  /** A session with no title yet (the canvas's and the archive's wording): never its raw id. */
  untitled: "Untitled session",
  newSessionIn: (project: string) => `New session in ${project}`,
  deleteSession: "Delete this session…",
  search: "Search",
  outputs: "Outputs",
  plugins: "Plugins",
  more: "More",
  projects: "Projects",
  apps: "Apps",
  settings: "Settings",
  account: (name: string) => `Account: ${name}`,
  collapse: "Hide the sidebar",
  expand: "Show the sidebar",
  fold: (name: string) => `Fold ${name}`,
  unfold: (name: string) => `Unfold ${name}`,
  close: (title: string) => `Close ${title}`,
  needsYou: (count: number) => n(count, "1 thing needs you", "# things need you"),
  branch: (branch: string, changes: number | undefined) =>
    changes === undefined ? `On ${branch}` : `On ${branch}, ${n(changes, "1 file changed", "# files changed")}`,
  noSessions: "No sessions here yet",
  agentStatus: {
    running: "Running",
    "needs-you": "Needs you",
    completed: "Finished",
    failed: "Failed",
    crashed: "Crashed",
    "sign-in": "Needs sign-in",
    stopped: "Stopped",
    stalled: "Stalled",
    idle: "",
  } satisfies Record<AgentStatus | "idle", string>,
  safeMode: "Safe mode: only MOSS's own plugins are running.",
  safeModeShort: "Safe mode",
  pluginManager: "Open the plugin manager",
  paused: "Every bot and routine is paused.",
  pausedShort: "Paused",
  resume: "Resume",
  unreachable: (main: string) => `Can't reach your main computer, ${main}. Your bots wait for it.`,
  takeover: (main: string, here: string) => `${main} is offline, so ${here} runs your bots until it's back.`,
  offline: "Offline: other devices can't be reached.",
  linkShort: "Link to your computers",
};
