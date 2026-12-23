// Every string the sidebar shows, in one place, for the move to `moss.` keys (plan, F-M3).
import { END_LABEL } from "@waifucave/moss-plugin-sdk/session-words";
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
  /** A session in a window of its own: the row's mark and its menu's items. */
  inOwnWindow: "In its own window",
  openInWindow: "Open in its own window",
  showWindow: "Show its window",
  menu: "Session menu",
  offlineOn: (name: string | undefined) => (name === undefined ? "Offline" : `${name} is offline`),
  onEnvironment: (name: string) => `On ${name}`,
  outside: "Sessions started outside MOSS",
  search: "Search",
  outputs: "Outputs",
  plugins: "Plugins",
  more: "More",
  projects: "Sessions",
  apps: "Apps",
  settings: "Settings",
  account: (name: string) => `Account: ${name}`,
  collapse: "Hide the sidebar",
  fold: (name: string) => `Fold ${name}`,
  unfold: (name: string) => `Unfold ${name}`,
  close: (title: string) => `Close ${title}`,
  needsYou: (count: number) => n(count, "1 thing needs you", "# things need you"),
  branch: (branch: string, changes: number | undefined, added = 0, removed = 0) =>
    changes === undefined ? `On ${branch}` : `On ${branch}, ${n(changes, "1 file changed", "# files changed")}${added + removed > 0 ? `, +${added} −${removed}` : ""}`,
  prs: (count: number, state: string, checks: string | undefined) => `${n(count, "1 pull request", "# pull requests")}, ${state}${checks === undefined ? "" : `, checks ${checks}`}`,
  noSessions: "No sessions here yet",
  agentStatus: {
    running: "Running",
    "needs-you": "Needs you",
    completed: END_LABEL.finished,
    failed: END_LABEL.failed,
    crashed: END_LABEL.crashed,
    "sign-in": END_LABEL["sign-in"],
    stopped: END_LABEL.stopped,
    stalled: END_LABEL.stalled,
    idle: "",
  } satisfies Record<AgentStatus | "idle", string>,
  safeMode: "Safe mode: only MOSS's own plugins are running.",
  pluginManager: "Open the plugin manager",
  paused: "Every bot and routine is paused.",
  resume: "Resume",
  running: (main: string) => `Running on ${main}`,
  unreachable: (main: string) => `Paused: can't reach ${main}.`,
  /** Behind the question mark on the paused line: the bots carry on when it is back, and how to run them here instead. */
  unreachableHelp: (main: string) => `Your bots carry on here as soon as ${main} is back. To run them here instead, make this environment the main one in Settings, under Devices.`,
  takeover: (main: string, here: string) => `${main} is offline, so ${here} runs your bots until it's back.`,
  offline: "Offline: other devices can't be reached.",
};
