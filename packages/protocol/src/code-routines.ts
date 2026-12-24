// MOSS protocol area: the person's own coding routines (MOSS Code's Routines page). One is a file on the environment whose folder it works
// in, which runs it: an agent, a folder, a schedule and instructions. The person makes, changes and removes them; an agent of one of their coding sessions makes
// or changes one by its session's level (`CodeRoutineBy`), and removes none. Each run is a coding
// session (`SessionView.startedBy` names the routine and no bot). A bot's routines are another kind (`RoutineView`, sessions.ts).
import { z } from "zod";
import { utf16 } from "./strings";
import { ComputerName, Level, SessionId, Timestamp, TreePath } from "./common";
import { RoutineRunView } from "./sessions";

export const CODE_ROUTINE_INSTRUCTIONS_MAX = 32_000;
export const CODE_ROUTINE_RUNS_SHOWN = 50;

export const CodeRoutineId = utf16(64, 1).regex(/^r_[a-z0-9]{6,40}$/);

/** What the person says about a routine. `schedule`: `every <N><m|h|d>` or five cron fields. */
export const CodeRoutineDetails = z.object({
  name: utf16(120, 1).regex(/^[^\r\n]*\S[^\r\n]*$/),
  schedule: utf16(200, 1), instructions: utf16(CODE_ROUTINE_INSTRUCTIONS_MAX, 1),
  backend: utf16(128, 1), root: TreePath, model: utf16(200, 1).optional(), effort: utf16(32, 1).optional(),
});
export type CodeRoutineDetails = z.infer<typeof CodeRoutineDetails>;

/** A coding session's agent makes or changes it: whose, and the level that session works at, which no run of it goes above. */
export const CodeRoutineBy = z.strictObject({ session: SessionId, atMost: Level });
export type CodeRoutineBy = z.infer<typeof CodeRoutineBy>;

export const CodeRoutineView = CodeRoutineDetails.omit({ instructions: true }).extend({
  id: CodeRoutineId, computer: ComputerName,
  state: z.enum(["active", "paused"]),
  /** Its runs never work above this level, whatever its environment's is; absent: at that one's. */
  level: Level.optional(),
  /** The coding session whose agent made it; absent: the person did. */
  madeBy: z.object({ session: SessionId, title: utf16(300).optional() }).optional(),
  nextRunAt: Timestamp.optional(),
  /** Its last run that ended, or that didn't come to be. */
  last: RoutineRunView.optional(),
  /** The session of the run going on now. */
  running: SessionId.optional(),
  /** That run waits for the person, however long: no other starts until it goes on. */
  needsYou: z.literal(true).optional(),
  needsYouSince: Timestamp.optional(),
  /** Its environment can't be reached now: what is said here is what it last said, and nothing can be changed. */
  offline: z.literal(true).optional(),
});
export type CodeRoutineView = z.infer<typeof CodeRoutineView>;

/** One routine as its page shows it, its runs newest first. */
export const CodeRoutineOpened = z.object({ routine: CodeRoutineView, instructions: utf16(CODE_ROUTINE_INSTRUCTIONS_MAX), runs: z.array(RoutineRunView).max(CODE_ROUTINE_RUNS_SHOWN) });
export type CodeRoutineOpened = z.infer<typeof CodeRoutineOpened>;

/** An edit: a field given is set, `null` takes it out. */
export const CodeRoutinePatch = CodeRoutineDetails.partial().extend({ model: utf16(200, 1).nullable().optional(), effort: utf16(32, 1).nullable().optional(), paused: z.boolean().optional(), by: CodeRoutineBy.optional() }).strict();
export type CodeRoutinePatch = z.infer<typeof CodeRoutinePatch>;
