// What MOSS's coding agent is told and what it noted, for Settings, a paired phone and MOSS's own tools: the person's instructions
// for every project, one project's instruction file, and the notes in its memory.
import { z } from "zod";
import { utf16 } from "./strings";
import { defineMethod } from "./rpc";

/** The longest text changed here. A longer file is changed as a file. */
export const CODING_TEXT_MAX = 64 * 1024;

export const CodingProject = z.object({
  /** The project's folder on that environment: how the calls name it. */
  project: utf16(4096, 1),
  name: utf16(255, 1),
  /** The instruction file that counts there; none yet: MOSS.md is made. */
  file: utf16(64, 1).optional(),
  /** The names of its notes, the index first. */
  notes: z.array(utf16(255, 1)).max(200),
});
export type CodingProject = z.infer<typeof CodingProject>;

const of = {
  /** None: the person's own instructions, for every project. */
  project: utf16(4096, 1).optional(),
  /** One note of that project; none: its instruction file. */
  note: utf16(255, 1).optional(),
};
export type CodingTextOf = { project?: string | undefined; note?: string | undefined };

export const CODING_METHODS = {
  projects: defineMethod({
    name: "coding.list", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true, chat: "reads",
    params: z.object({}), result: z.object({ projects: z.array(CodingProject).max(100) }),
    doc: "The projects of this environment's coding sessions, each with the instruction file that counts and the names of its notes.",
  }),
  text: defineMethod({
    name: "coding.get", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true, chat: "reads",
    params: z.strictObject(of), result: z.object({ text: utf16(CODING_TEXT_MAX) }),
    doc: "The person's instructions, a project's instruction file, or one of its notes. Empty when there is none.",
  }),
  setText: defineMethod({
    name: "coding.set", owner: "J", roles: ["app", "remote"], userOnly: true, windowOnly: true, chat: { action: "coding.set" },
    params: z.strictObject({ ...of, text: utf16(CODING_TEXT_MAX).nullable() }), result: z.object({ ok: z.literal(true) }),
    doc: "Writes one of them; null removes a note. It counts from the session's next message.",
  }),
} as const;
