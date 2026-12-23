// MOSS protocol area: a coding project's own facts. A project is its main agent's session (its id is that session's); its
// lasting sessions carry the same id in `SessionView.project`. What is kept beside them is what the person says about it: its
// name, colour, goal, further folders and instructions, its pin, and that it is finished. The icon is the main session's
// (`session.setIcon`). It is one signed record per project on each of the person's environments, so it can be read and changed
// while the environment its main agent runs on is off.
import { z } from "zod";
import { utf16 } from "./strings";
import { ComputerName, SessionId, Timestamp, TreePath } from "./common";
import { SessionIcon, SessionView } from "./sessions";

export const PROJECT_COLOURS = ["grey", "red", "orange", "yellow", "green", "teal", "purple", "pink", "brown"] as const;
export const ProjectColour = z.enum(PROJECT_COLOURS);
export type ProjectColour = z.infer<typeof ProjectColour>;

export const PROJECT_FOLDERS_MAX = 20;
export const PROJECT_GOAL_MAX = 2_000;
export const PROJECT_INSTRUCTIONS_MAX = 16_000;
export const PROJECT_SUGGESTIONS_MAX = 4;

/** One line, as a name is. */
export const ProjectName = utf16(120, 1).regex(/^[^\r\n]*\S[^\r\n]*$/);

/** What the person says about a project, beside its name. */
export const ProjectDetails = z.object({
  colour: ProjectColour.optional(),
  /** What it is for. */
  goal: utf16(PROJECT_GOAL_MAX).optional(),
  /** Folders and repositories it may use beside its own, on any of the person's environments. */
  folders: z.array(TreePath).max(PROJECT_FOLDERS_MAX).optional(),
  /** What its main agent is told on every start. */
  instructions: utf16(PROJECT_INSTRUCTIONS_MAX).optional(),
});
export type ProjectDetails = z.infer<typeof ProjectDetails>;

/** What is kept of a project, alike on each environment. */
export const ProjectRecord = ProjectDetails.extend({
  name: ProjectName,
  pinned: z.boolean().optional(),
  finishedAt: Timestamp.optional(),
  /** Where its main agent runs, and that agent's folder and kind. */
  computer: ComputerName, root: TreePath, backend: utf16(128, 1),
  createdAt: Timestamp, updatedAt: Timestamp,
});
export type ProjectRecord = z.infer<typeof ProjectRecord>;

/** How a project stands: its sessions, those working, and those that wait for the person (its main one counted too). */
export const ProjectState = z.object({
  sessions: z.number().int().nonnegative(), working: z.number().int().nonnegative(), needsYou: z.number().int().nonnegative(),
  lastAt: Timestamp,
});
export type ProjectState = z.infer<typeof ProjectState>;

export const ProjectView = ProjectRecord.extend({
  id: SessionId,
  icon: SessionIcon.optional(),
  /** Absent while it isn't known: its environment is off, or hasn't answered yet. */
  state: ProjectState.optional(),
  /** Its environment can't be reached now. */
  offline: z.literal(true).optional(),
  /** Its main conversation can be read here now: it runs here, or a copy is kept here. */
  here: z.boolean(),
});
export type ProjectView = z.infer<typeof ProjectView>;

/** Something to hand over, made once from a project's goal and folder. */
export const ProjectSuggestion = z.object({ title: utf16(80, 1), text: utf16(600, 1) });
export type ProjectSuggestion = z.infer<typeof ProjectSuggestion>;

export const ProjectOpened = z.object({
  project: ProjectView,
  /** Its sessions, without the main one. From its own environment, or, that one away, those kept here. */
  sessions: z.array(SessionView).max(1_000),
  /** Only while nothing was said in its main conversation. */
  suggestions: z.array(ProjectSuggestion).max(PROJECT_SUGGESTIONS_MAX),
  /** They are being made now. */
  looking: z.literal(true).optional(),
});
export type ProjectOpened = z.infer<typeof ProjectOpened>;

/** A session of the project that the person's words to all of them didn't reach for sure. `off`: its environment is; `unsure`: they may have
 *  got there; `refused`: it takes no message, as `words` says. */
export const ProjectMissed = z.object({ session: SessionId, title: utf16(400).optional(), environment: utf16(200), why: z.enum(["off", "unsure", "refused"]), words: utf16(1_000).optional() });
export type ProjectMissed = z.infer<typeof ProjectMissed>;
export const ProjectToldAll = z.object({ told: z.number().int().nonnegative(), missed: z.array(ProjectMissed).max(1_000) });
export type ProjectToldAll = z.infer<typeof ProjectToldAll>;

/** An edit: a field given is set, `null` takes it out. */
export const ProjectPatch = z.object({
  name: ProjectName.optional(), icon: SessionIcon.nullable().optional(), colour: ProjectColour.nullable().optional(), goal: utf16(PROJECT_GOAL_MAX).nullable().optional(),
  folders: z.array(TreePath).max(PROJECT_FOLDERS_MAX).optional(), instructions: utf16(PROJECT_INSTRUCTIONS_MAX).nullable().optional(), pinned: z.boolean().optional(),
}).strict();
export type ProjectPatch = z.infer<typeof ProjectPatch>;
