// Mock session data for the gallery and the tests.
import type { SessionTaskRow, SessionViewProps, TaskInside } from "../client/types";

const noop = () => undefined;

export const SESSION: SessionViewProps = {
  agents: [
    { id: "agent-island", title: "Rebuild the island as a plugin", backend: "Codex", status: "running", startedAt: Date.now() - 754_000, session: "agent-island", canStop: true },
    { id: "agent-lint", title: "Fix the lint warnings", backend: "OpenCode", status: "needs-you" },
  ],
  onOpenAgent: noop,
  finishedTasks: 12,
  failedTasks: 2,
  onStopTask: noop,
  onOpenTasks: noop,
  environment: {
    computer: "Studio",
    here: true,
    folders: [
      { name: "moss", at: "~/projects", path: "/Users/sam/projects/moss" },
      { name: "garden-planner", path: "/Users/sam/projects/garden-planner" },
    ],
    branch: "lane/f-m1",
    repositories: ["acme/moss", "acme/site"],
    onInstructions: noop,
    onMemory: noop,
    awake: { on: true, onSwitch: noop },
  },
  connectors: { total: 7, needSignIn: 1, onOpen: noop, items: ["OpenSky computer use", "Design files", "Issues", "Weather", "Whiteboard"].map((name) => ({ plugin: name.startsWith("OpenSky") ? "moss/opensky" : `acme/${name}`, name, ...(name.startsWith("OpenSky") ? { icon: true as const } : {}), needSignIn: name === "Issues", ...(name === "Issues" ? { canSignIn: true as const } : {}), ...(name === "Design files" ? { off: true } : {}) })), onSwitch: noop, onSignIn: noop },
  outputs: {
    items: [
      { id: "o1", name: "Panel layout review", kind: "page" },
      { id: "o2", name: "Gallery screens, light and dark", kind: "page" },
      { id: "o3", name: "window-1440.png", kind: "image" },
      { id: "o4", name: "spots-for-lane-b.md", kind: "file" },
    ],
    onOpen: noop,
    more: 6,
    onShowMore: noop,
  },
  changes: {
    label: "lane/f-m1",
    name: "moss",
    added: 2844,
    removed: 365,
    files: 41,
    onOpenDiff: noop,
    onCreatePr: noop,
    prs: [
      { id: "pr155", title: "F-M1: the conversation parts", repo: "moss", number: 155, state: "open", checks: "failed", counts: { total: 124, done: 107, failed: 9 }, added: 14_005, removed: 1_106 },
      { id: "pr156", title: "The panel's tabs keep their order after a restart", repo: "moss", number: 156, state: "open", checks: "running", counts: { total: 124, done: 98, failed: 0 }, added: 39, removed: 6 },
      { id: "pr152", title: "C0: rename to MOSS", repo: "moss", number: 152, state: "merged", added: 812, removed: 790 },
      { id: "pr13", title: "A name with a space opens", repo: "website", number: 13, state: "open", checks: "running", counts: { total: 5, done: 0, failed: 0 }, added: 39, removed: 6, linkedBy: "MOSS" },
      { id: "pr7", title: "The guide says how to pair a phone", repo: "website", number: 7, state: "merged", linkedBy: "MOSS" },
    ],
    onOpenPr: noop,
    onCopyPr: noop,
    onUnlinkPr: noop,
  },
};

const ago = (minutes: number) => Date.now() - minutes * 60_000;
/** The background tasks of a busy session: agents, sessions it started and commands. */
export const TASKS: SessionTaskRow[] = [
  { id: "t1", session: "t1", title: "Search on the orders page", backend: "", status: "running", startedAt: ago(41), failed: 3, canStop: true, steps: true },
  { id: "t2", session: "t2", title: "Check the forms in dark mode", backend: "", status: "running", startedAt: ago(12), canStop: true, steps: true },
  { id: "t3", session: "t3", title: "Rewrite the setup notes", backend: "", status: "needs-you", startedAt: ago(8), canStop: true },
  { id: "t4", title: "Development server", backend: "", command: true, status: "running", startedAt: ago(96), canStop: true, output: true, server: { url: "http://localhost:5173/" } },
  { id: "t8", title: "Video studio", backend: "", command: true, status: "running", startedAt: ago(26), canStop: true, note: "Drawing 3 of 10 scenes" },
  { id: "t5", session: "t5", title: "Smaller pictures for the shop", backend: "", status: "completed", startedAt: ago(200), endedAt: ago(118), failed: 1, steps: true },
  { id: "t6", title: "Run all the tests", backend: "", command: true, status: "failed", startedAt: ago(140), endedAt: ago(131), output: true },
  { id: "t7", title: "Build the site", backend: "", command: true, status: "completed", startedAt: ago(150), endedAt: ago(148), output: true },
];
const PAGES = ["The start page", "Prices", "Shipping and returns", "Garden plans", "Seeds by month", "About us", "Press", "Terms", "Privacy", "Jobs", "Gift cards", "Tools", "Pots", "Bulbs", "Hedges", "Trees", "Soil", "Watering", "Questions", "Contact"];
export const MANY_TASK: SessionTaskRow = {
  id: "m1", title: "Find what is out of date", backend: "", status: "running", startedAt: ago(9), canStop: true, many: true, note: "20 agents (14 finished)",
  agents: PAGES.map((title, i): SessionTaskRow => ({ id: `m1-${i}`, title, backend: "", startedAt: ago(8 - i / 2), ...(i < 6 ? { status: "running", canStop: true } : { status: "completed", endedAt: ago(3) }) })),
};
export const TASK_INSIDE: TaskInside = {
  steps: [
    { id: "1", title: "Look for the list's filter", state: "failed", startedAt: ago(30), endedAt: ago(30) },
    { id: "2", title: "Run the page's tests", state: "failed", startedAt: ago(22), endedAt: ago(21) },
    { id: "3", title: "Read the orders page", state: "done", startedAt: ago(40), endedAt: ago(40) },
  ],
  more: 86,
  tasks: [{ id: "w", title: "Watch the build", backend: "", command: true, status: "running", startedAt: ago(1.3), canStop: true }],
};

/** A bot's slim column: its coding agents and tasks and its outputs. */
export const BOT_COLUMN: SessionViewProps = {
  kind: "bot",
  agents: [
    { id: "agent-export", title: "Fix the CSV export's dates", backend: "Codex", status: "running" },
    { id: "connector-1", title: "Video studio", backend: "", command: true, status: "running", startedAt: ago(26), canStop: true, note: "Drawing 3 of 10 scenes", opens: false },
    { id: "task-digest", title: "Weekly notes digest", backend: "Task", status: "completed" },
  ],
  onOpenAgent: noop,
  onStopTask: noop,
  outputs: {
    items: [
      { id: "b1", name: "This week in the moss repo", kind: "page" },
      { id: "b2", name: "garden-beds.csv", kind: "file" },
    ],
    onOpen: noop,
  },
};
