// Every panel state the gallery shows.
import { SessionView } from "../client/SessionView";
import { TasksPanel } from "../client/TasksPanel";
import { BOT_COLUMN, SESSION, MANY_TASK, TASK_INSIDE, TASKS } from "./fixtures";
import { libraryStories } from "./library-stories";
import type { Story } from "./story";

export const panelStories: Story[] = [
  {
    id: "panel/session",
    title: "The session column",
    notes: "Where it runs (the environment, the folders, the branch, the repositories, what its agent is told and remembers), connectors, outputs, changes with the create-PR button and the PRs, and what runs in the background.",
    width: 296,
    render: () => <SessionView {...SESSION} />,
  },
  {
    id: "panel/session-no-branch",
    title: "A folder on no branch",
    notes: "The folder stands on a commit alone: the row says so, and its menu makes a branch from there or switches to one.",
    width: 296,
    render: () => <SessionView environment={{ computer: "Studio", here: true, folders: SESSION.environment!.folders, repositories: ["acme/moss"], branches: { read: async () => [{ name: "main" }], onSwitch: async () => undefined, onCopy: () => undefined } }} />,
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
    id: "panel/tasks-many",
    title: "Many agents among the background tasks",
    notes: "One row for the whole task, unfolded: a line per agent, each with its own stop, those that are back behind their count. The row's stop ends them all.",
    width: 520,
    render: () => <TasksPanel tasks={[MANY_TASK, TASKS[3]!]} read={async () => TASK_INSIDE} initiallyOpen="m1" onStop={() => undefined} onStopAll={() => undefined} />,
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
    notes: "Its coding agents and tasks (the open one marked) and its outputs. No folder, changes, files or terminal.",
    width: 293,
    render: () => <SessionView {...BOT_COLUMN} openAgent="agent-export" />,
  },
  ...libraryStories,
];
