// Every panel state the gallery shows.
import { SessionView } from "../client/SessionView";
import { TasksPanel } from "../client/TasksPanel";
import { BOT_COLUMN, SESSION, TASK_INSIDE, TASKS } from "./fixtures";
import { libraryStories } from "./library-stories";
import type { Story } from "./story";

export const panelStories: Story[] = [
  {
    id: "panel/session-level-asked",
    title: "A level change asked for",
    notes: "The pill's pick is a request: the old level stands, with the asked-for one beside it, until the sealed card is answered.",
    width: 340,
    render: () => <SessionView environment={{ ...SESSION.environment!, level: { label: "Ask before risky", requested: "Automatic" } }} />,
  },
  {
    id: "panel/session",
    title: "The session column",
    notes: "Where it runs (the environment and its level, the folders, the branch), what runs in the background, context use, connectors, outputs, and changes with the create-PR button and the PRs.",
    width: 296,
    render: () => <SessionView {...SESSION} />,
  },
  {
    id: "panel/session-minimal",
    title: "A session with only its environment",
    notes: "Every part of the column is optional; a session that made nothing shows only where it runs.",
    width: 340,
    render: () => <SessionView environment={SESSION.environment} />,
  },
  {
    id: "panel/tasks",
    title: "The background tasks",
    notes: "What runs with its count and one press that stops it all, and what finished. The first row is unfolded: its transcript, the steps that failed, what runs in it, and the finished ones behind their count.",
    width: 520,
    render: () => <TasksPanel tasks={TASKS} finished={9} read={async () => TASK_INSIDE} initiallyOpen="t1" onStop={() => undefined} onStopAll={() => undefined} onClear={() => undefined} onTranscript={() => undefined} />,
  },
  {
    id: "panel/tasks-none",
    title: "No background tasks",
    notes: "One sentence that says what stands here once something runs.",
    width: 520,
    render: () => <TasksPanel tasks={[]} read={async () => TASK_INSIDE} />,
  },
  {
    id: "panel/bot-column",
    title: "A bot's slim column",
    notes: "Its coding agents and tasks (the open one marked), its context and its outputs. No folder, changes, files or terminal.",
    width: 293,
    render: () => <SessionView {...BOT_COLUMN} openAgent="agent-export" />,
  },
  ...libraryStories,
];
