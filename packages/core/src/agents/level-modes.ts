// Which of an agent's own permission modes fits each of MOSS's levels (a quirks file's `levelModes`). The session's level is the one
// the person sees and sets; every harness has permission modes of its own beside it, and left alone it starts in whatever the person
// chose for that program: one that asks nothing would ask MOSS nothing at "Ask", one with a strict default refuses things at "Fully
// automatic". So MOSS puts the agent into the mode that fits, for this session alone (the program's own config files are never
// written), at its start, before each turn and when the level changes, and goes on answering what it asks.
//
// Three ways, as the programs differ:
// * `modes`: ACP's `mode` option or session mode, in order of preference. Only an id the agent itself lists is ever set; where it lists
//   none of them it keeps its default, and MOSS's answers alone are the level.
// * `options`: another option of the agent's that belongs to the level (Copilot's allow-all).
// * `start`: what can only be said as the program starts (Grok's flag, Devin's variable). A change there opens the agent again on its
//   own saved session, before its next turn.
import { z } from "zod";
import { LEVELS, levelAbove, type Level } from "@waifucave/moss-protocol";

/** What the program is started with at a level: `args` in place of the entry's own, `env` over the quirks' `envSet`. */
export interface LevelStart {
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}

export interface LevelModes {
  modes?: Partial<Record<Level, readonly string[]>>;
  options?: readonly { id: string; values: Partial<Record<Level, readonly string[]>> }[];
  start?: Partial<Record<Level, LevelStart>>;
  /** One plain line for the level's menu, where the level means something else for this agent. */
  notes?: Partial<Record<Level, string>>;
}

const byLevel = <T extends z.ZodType>(value: T) => z.strictObject(Object.fromEntries(LEVELS.map((l) => [l, value.optional()])) as { [K in Level]: z.ZodOptional<T> });
const Ids = z.array(z.string().min(1).max(128)).min(1).max(8);

export const LevelModesSchema = z.strictObject({
  modes: byLevel(Ids).optional(),
  options: z.array(z.strictObject({ id: z.string().min(1).max(128), values: byLevel(Ids) })).max(8).optional(),
  start: byLevel(z.strictObject({ args: z.array(z.string().max(1024)).max(32).optional(), env: z.record(z.string().max(256), z.string().max(4096)).optional() })).optional(),
  notes: byLevel(z.string().min(1).max(200)).optional(),
});

/** What the start at `level` is told by, for comparing two levels': the same key, no need to open the agent again. */
export function levelStartKey(m: LevelModes | undefined, level: Level): string {
  return JSON.stringify(m?.start?.[level] ?? {});
}

/** The lines of the level's menu for this agent: its table's, and one for each level whose modes it lists none of (`offered`: what its running
 *  session lists; not known: the table's alone). At read only it isn't started without a mode for it, so nothing is said there. */
export function levelNotesOf(m: LevelModes | undefined, name: string, offered?: readonly string[]): Partial<Record<Level, string>> | undefined {
  if (m === undefined) return undefined;
  const out: Partial<Record<Level, string>> = { ...m.notes };
  if (offered !== undefined) for (const level of LEVELS) {
    const wanted = m.modes?.[level];
    if (level !== "read-only" && out[level] === undefined && wanted !== undefined && !wanted.some((w) => offered.includes(w))) out[level] = `${name} has no mode for this: MOSS answers what it asks.`;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** Whether `mode` lets the agent do more than `level` allows: it is the mode of a level above it, and of none up to it. */
export function modeAbove(m: LevelModes, mode: string, level: Level): boolean {
  const of = LEVELS.filter((l) => m.modes?.[l]?.includes(mode) === true);
  return of.length > 0 && of.every((l) => levelAbove(l, level));
}
