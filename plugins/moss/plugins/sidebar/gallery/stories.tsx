// Every sidebar state the gallery shows.
import { useState, type ReactNode } from "react";
import { MossMark } from "../client/icons";
import { Sidebar } from "../client/Sidebar";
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
      accountLinks={{ onLanguage: noop, onHelp: noop, onFeedback: noop }}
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

export const stories: Story[] = [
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
