// The panel plugin's client entry: the column beside the conversation. `SessionColumn` fills the shell's `panel` keyed
// `session` (a coding session's or an agent's column); the plain
// `SessionView` takes mocked props. The panel host and its toggles are the shell's, which declares `panel`. It imports
// no CSS: `client.css` lists the stylesheet (lane B).
export { SessionColumn, SessionTasks, type ColumnProps } from "./entry";
export { Library } from "./library/Library";
export { LibraryEntry, type LibraryEntryProps } from "./library/entry";
export { SessionView } from "./SessionView";
export { ProjectContext, ProjectSessions, type ProjectPanelProps } from "./ProjectPanels";
export { TasksPanel } from "./TasksPanel";
export { TOKENS } from "./tokens";
export type * from "./types";
