// Every sidebar state the gallery shows.
import { useState, type ReactNode } from "react";
import { MossMark } from "../client/icons";
import { Sidebar } from "../client/Sidebar";
import { MoveHere, MovePage, type MoveStand } from "@waifucave/moss-plugin-sdk/move";
import type { SidebarProject, SidebarProps, SidebarRoute } from "../client/types";
import { ACCOUNT, APPS, BUNDLED_APPS, PROJECTS } from "./fixtures";
import type { Story } from "./story";

const noop = () => undefined;

/** A sidebar holding its own route, so the gallery page can be clicked through. */
export function SidebarDemo(props: Partial<SidebarProps> & { start?: SidebarRoute }) {
  const [route, setRoute] = useState<SidebarRoute>(props.start ?? { kind: "agent", agentId: "session-panels" });
  return (
    <Sidebar
      projects={PROJECTS}
      apps={BUNDLED_APPS}
      account={ACCOUNT}
      accountLinks={{ onLanguage: noop, onHelp: noop, onFeedback: noop, onApps: noop }}
      onNew={noop}
      onSearch={noop}
      onOutputs={noop}
      onPlugins={noop}
      onMore={noop}
      onNewSession={noop}
      onCloseAgent={noop}
      onOpenSettings={noop}
      onToggleCollapsed={noop}
      {...props}
      route={route}
      onNavigate={setRoute}
    />
  );
}

const TALL = 760;

/** The solid colour the window frame paints behind a sidebar where there's no material. */
const Framed = ({ children }: { children: ReactNode }) => <div className="story-sidebar">{children}</div>;

const SHARD_MOOD_PROJECTS: SidebarProject[] = [
  {
    id: "moods",
    name: "moss",
    path: "home/Studio/projects/moss",
    sessions: [
      { id: "session-panels", backend: "Built-in", computer: "Studio", title: "Working on panels", branch: "lane/shards", changes: 14, status: "running", mood: "working" },
      { id: "session-hub", backend: "Built-in", computer: "Studio", title: "Thinking through migrations", branch: "hub-staging", changes: 3, status: "running", mood: "thinking" },
      { id: "session-docs", backend: "Built-in", computer: "Studio", title: "Finished docs update", branch: "main", changes: 0, status: "completed", mood: "done" },
      { id: "session-spread", backend: "Built-in", computer: "Studio", title: "Waiting for next prompt", branch: "spread", changes: 6, status: "idle", mood: "idle" },
      { id: "session-sleep", backend: "Built-in", computer: "Studio", title: "Stopped overnight session", branch: "archive", changes: 0, status: "stopped", mood: "asleep" },
    ],
  },
  {
    id: "attention",
    name: "tarot-panel",
    path: "home/Laptop/code/tarot-panel",
    sessions: [
      { id: "session-needs", backend: "Local", computer: "Laptop", title: "Needs your approval", branch: "deploy", changes: 2, status: "needs-you", mood: "idle", needsYou: { cards: 1, questions: 0 } },
      { id: "session-stalled", backend: "Local", computer: "Laptop", title: "Stalled on flaky test", branch: "ci-fix", changes: 1, status: "stalled", mood: "idle" },
      { id: "session-icons", backend: "Local", computer: "Laptop", title: "Failed build step", branch: "icons", changes: 2, status: "failed", mood: "asleep" },
    ],
  },
];

const pick = (id: string, label: string) => ({ ...PROJECTS.flatMap((p) => p.sessions).find((x) => x.id === id)!, label });
const LABELLED = [
  { id: "moss:label:ready", name: "Ready", path: "Ready", sessions: [pick("session-docs", "Ready"), pick("session-icons", "Ready")] },
  { id: "moss:label:waiting on sam", name: "Waiting on Sam", path: "Waiting on Sam", sessions: [pick("session-hub", "Waiting on Sam")] },
  { ...PROJECTS[0]!, sessions: PROJECTS[0]!.sessions.slice(0, 1) }, { ...PROJECTS[1]!, sessions: PROJECTS[1]!.sessions.slice(0, 1) },
];

const MOVE_THINGS = [
  { id: "a", name: "garden-photos", kind: "folder" as const, size: 412_000_000, by: "agent" as const, why: "The pictures the page shows", where: "Pictures/garden-photos", ticked: true },
  { id: "b", name: "planting.csv", kind: "file" as const, size: 48_200, by: "attached" as const, where: "Downloads/planting.csv", ticked: true },
  { id: "s", name: "season-tour.mov", kind: "file" as const, size: 1_860_000_000, by: "scratch" as const, ticked: false },
  { id: "c", name: "notes.md", kind: "file" as const, size: 3_100, by: "read" as const, where: "Documents/notes.md", ticked: false },
  { id: "d", name: "node_modules", kind: "folder" as const, size: 310_000_000, by: "ignored" as const, ticked: false },
];
const MOVE_STANDS: [string, string, MoveStand | null][] = [
  ["start", "Before anything is asked", null],
  ["ready", "The list to choose from", { state: "ready", computer: "Studio", agent: "answered", note: "The page reads its pictures from that folder.", place: "home/Studio/projects/garden", worktree: true, size: 1_240_000_000, free: 382_000_000_000, things: MOVE_THINGS }],
  ["chat", "A session with no folder", { state: "ready", computer: "Studio", agent: "unasked", size: 2_400_000, free: 382_000_000_000, things: MOVE_THINGS.filter((t) => t.id === "b" || t.id === "c") }],
  ["whole-chat", "A chat, with folders added to it", { state: "ready", computer: "Studio", agent: "unasked", place: "home/Studio/chats/1", worktree: false, size: 2_400_000, free: 382_000_000_000, things: [] }],
  ["project", "A project, with two of its sessions staying", { state: "ready", computer: "Studio", agent: "unasked", place: "home/Studio/MOSS/garden", worktree: false, size: 1_240_000_000, free: 382_000_000_000, things: MOVE_THINGS.slice(1, 4),
    project: { sessions: 3, stays: [{ session: "s1", title: "Check the planting dates", environment: "Laptop", why: "program", agent: "Codex" }, { session: "s2", title: "Photos for the front page", environment: "Workshop", why: "elsewhere" }], folders: ["home/Laptop/Pictures/garden"] } }],
  ["project-apart", "The rest of a project, into a folder of its own", { state: "ready", computer: "Studio", agent: "unasked", place: "home/Studio/MOSS/garden-2", worktree: false, size: 1_240_000_000, free: 382_000_000_000, things: [], project: { sessions: 1, stays: [], folders: [], apart: ["garden"] } }],
  ["project-half", "A project that broke off halfway", { state: "failed", computer: "Studio", why: "Studio can't be reached now. 2 of its sessions are on Studio now, the rest is still on Laptop. Move it again to take the rest." }],
  ["moving", "On its way", { state: "moving", computer: "Studio", step: "copying", percent: 62 }],
  ["waiting", "The other environment can't be reached", { state: "waiting", computer: "Studio" }],
  ["done", "It is there", { state: "done", computer: "Studio", root: "home/Studio/projects/garden" }],
  ["failed", "It wasn't moved", { state: "failed", computer: "Studio", why: "Files in its folder changed while they were copied. The session wasn't moved; it is still on Laptop." }],
];

export const stories: Story[] = [
  ...MOVE_STANDS.map(([id, title, stand]): Story => ({
    id: `sidebar/move-${id}`,
    title: `Moving a session: ${title}`,
    width: 720,
    height: id === "project" ? 640 : id === "ready" ? 560 : 480,
    render: () => <div className="story-move"><MovePage title="Garden calendar" to="Studio" stand={stand} {...(id.startsWith("project") ? { project: true } : {})} {...(id === "whole-chat" ? { chat: { stays: ["home/Laptop/Recipes", "home/Laptop/Documents/Letters"] } } : {})} onPrepare={noop} onGo={noop} onStop={noop} onCopy={noop} onOpen={noop} onClose={noop} /></div>,
  })),
  {
    id: "sidebar/move-here",
    title: "Over a chat's box: another environment runs it, it is off, and it is off with nothing of the chat here",
    width: 760,
    height: 160,
    render: () => <div>{[{}, { off: true, onCopy: noop }, { off: true }].map((o, i) => <MoveHere key={i} from="Laptop" to="Studio" onPress={noop} {...o} />)}</div>,
  },
  {
    id: "sidebar/code",
    title: "The code sessions",
    notes: "Sessions by folder, each with its branch and changed files. Fold a folder or press + to start a session there.",
    width: 323,
    height: TALL,
    render: () => <Framed><SidebarDemo start={{ kind: "agent", agentId: "session-panels" }} initialFoldedProjects={[]} /></Framed>,
  },
  {
    id: "sidebar/labels",
    title: "Sessions gathered by the person's own labels",
    notes: "A label is set in a session's menu. The sessions that share one stand together, before the folders.",
    width: 323,
    height: TALL,
    render: () => <Framed><SidebarDemo projects={LABELLED} start={{ kind: "agent", agentId: "session-hub" }} initialFoldedProjects={[]} /></Framed>,
  },
  {
    id: "sidebar/shard-moods",
    title: "One shard above the sessions, with agent marks and attention badges",
    notes: "Agent marks at 16 px for working, thinking, done, idle and asleep sessions, plus needs-you, stalled and failed lower-right badges.",
    width: 323,
    height: TALL,
    render: () => <Framed><SidebarDemo projects={SHARD_MOOD_PROJECTS} start={{ kind: "agent", agentId: "session-panels" }} initialFoldedProjects={[]} /></Framed>,
  },
  {
    id: "sidebar/banners",
    title: "Safe mode, paused, and the main environment unreachable",
    width: 323,
    height: TALL,
    render: () => <Framed><SidebarDemo safeMode paused onResume={noop} onOpenPluginManager={noop} link={{ state: "unreachable", main: "Studio" }} /></Framed>,
  },
  ...([["ready", "MOSS Code has an update to install", { state: "ready" }], ["back", "An update they went back from: it says why it waits for the press", { state: "ready", back: true }], ["waiting", "Pressed: the update waits for running work", { state: "waiting", agents: 2, bots: 1 }]] as const).map(([id, title, update]): Story => ({
    id: `sidebar/update-${id}`,
    title,
    notes: "One filled row over the account. Pressed, MOSS Code installs the update and opens again; while something runs, the row says what it waits for.",
    width: 323,
    height: 320,
    render: () => <Framed><SidebarDemo update={update} onUpdate={noop} plan={{ usedPercent: 72 }} /></Framed>,
  })),
  {
    id: "sidebar/running-on",
    title: "Another environment runs the bots",
    notes: "One quiet line at the foot of the sidebar: Running on Studio. It is there while that environment runs the bots and is reached; unreachable, it reads Paused: can't reach Studio, with the question mark saying the bots carry on when it is back.",
    width: 323,
    height: TALL,
    render: () => <Framed><SidebarDemo link={{ state: "running", main: "Studio" }} /></Framed>,
  },
  {
    id: "sidebar/takeover",
    title: "This environment runs the bots while the main one is off",
    width: 323,
    height: TALL,
    render: () => <Framed><SidebarDemo link={{ state: "takeover", main: "Studio", here: "Laptop" }} apps={APPS} /></Framed>,
  },
  {
    id: "sidebar/brand-mark",
    title: "MOSS's mark",
    notes: "The brand mark (docs/moss-brand.md) at the sidebar's 16 px and larger, on the sidebar's ground and on the card's: Night on the light theme, Paper on the dark one.",
    width: 520,
    height: 220,
    render: () => (
      <div className="story-marks">
        {(["story-marks__row", "story-marks__row story-marks__row--card"] as const).map((row) => (
          <div key={row} className={row}>
            {[16, 24, 48, 96].map((size) => (
              <span key={size} className="cl-sidebar__brand story-marks__cell">
                <MossMark size={size} />
              </span>
            ))}
          </div>
        ))}
      </div>
    ),
  },
];
