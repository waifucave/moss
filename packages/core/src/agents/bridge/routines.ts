// `CreateRoutine`, `EditRoutine`, `ListRoutines` and `DeleteRoutine` of a coding session's agent: work that comes back at set times, the person's own coding
// routines (`code-routines/service.ts`), which their Routines page lists. The bots' tools have the same names (`routines/tool.ts`).
//
// * **Making, changing or deleting one goes by the session's level**, as its other acts: fully automatic does it, the reviewer judges it where it judges, and a
//   card has when, where, with what and the whole of what it is told. It goes on by itself long after this session, so it never works above the level
//   of the session that made it, or changed what it does, whatever its environment's is later (`CodeRoutineBy`), and says whose it is.
// * Pausing one asks nobody: it only stops. Starting a run and stopping one stay on their page.
import { timeWords } from "../../clock/time-words";
import { outcomeWord } from "../../routines/outcome-word";
import { ROUTINE_AGAIN, ROUTINE_ID, ROUTINE_LEARNS, ROUTINE_LIST, ROUTINE_NAME, ROUTINE_NOT_FOR_WAITING, ROUTINE_TOLD } from "../../routines/tool-words";
import { environmentOf, PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../../tree/environment-names";
import { levelAbove, type CodeRoutineBy, type CodeRoutineOpened, type CodeRoutineView, type Level } from "@waifucave/moss-protocol";
import type { MakesRoutine } from "../../approvals/bot-check";
import type { BridgeToolDef } from "./tools";

export const ROUTINES_CALLS = ["coderoutines.list", "coderoutines.get", "coderoutines.create", "coderoutines.edit", "coderoutines.delete"] as const;
export type RoutinesCall = (typeof ROUTINES_CALLS)[number];

/** What a card shows whole. */
const TOLD_MAX = 8_000;

const GIVEN = {
  name: { type: "string", description: ROUTINE_NAME },
  instructions: { type: "string", description: `${ROUTINE_TOLD} A run knows nothing of this conversation. Say when it should tell the user, and when it is done for good.` },
  schedule: { type: "string", description: `${ROUTINE_AGAIN}, in the user's time zone. Every five minutes at most.` },
  folder: { type: "string", description: "The folder it works in, as home/<environment>/…: it runs on that environment. This session's when left out." },
  model: { type: "string", description: "One of that agent's models. Its default when left out." },
  effort: { type: "string", description: "How hard that model thinks, as the agent names it." },
} as const;
const WHICH = { id: { type: "string", description: ROUTINE_ID }, environment_id: { type: "string", description: "Where two have that id: its environment, by id or name." } } as const;
const def = (name: string, description: string, properties: Record<string, unknown>, required: string[]): BridgeToolDef =>
  ({ name, description, inputSchema: { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false } });

const CREATE = "CreateRoutine", EDIT = "EditRoutine", LIST = "ListRoutines", DELETE = "DeleteRoutine";
export const ROUTINES: readonly BridgeToolDef[] = [
  def(CREATE, `Makes a coding routine: instructions that start a new session of a coding agent by themselves again and again, listed on the user's Routines page. For work that should come back: every morning, every hour until something is done. Only when the user wants it. It never works above this session's approval level. ${ROUTINE_NOT_FOR_WAITING}`,
    { ...GIVEN, agent: { type: "string", description: "Another coding agent's id. Yours when left out." } }, ["name", "instructions", "schedule"]),
  def(EDIT, `Changes one of the user's coding routines, when they want it: only what you name changes. ${ROUTINE_LEARNS} One whose work you change never works above this session's approval level.`, { ...WHICH, ...GIVEN, folder: { type: "string", description: "Another folder of the same environment, as home/<environment>/…" }, paused: { type: "boolean" } }, ["id"]),
  def(LIST, `The user's coding routines, ${ROUTINE_LIST}`, { ...WHICH, id: { type: "string" } }, []),
  def(DELETE, "Takes one of the user's coding routines away for good, when they want it. The sessions its runs made stay.", WHICH, ["id"]),
];
/** Whether a name is one of these. */
export const isRoutinesTool = (name: string): boolean => ROUTINES.some((t) => t.name === name);

const quoted = (text: string, max = 200) => JSON.stringify(text.length > max ? `${text.slice(0, max)} (cut)` : text);
const lineOf = (r: CodeRoutineView, environments: EnvironmentNames): string => `- ${[
  r.id, quoted(r.name), `on ${environments.said(r.computer)}`, r.schedule, `in ${quoted(r.root)}`, `agent ${r.backend}`, r.offline === true ? "its environment can't be reached now" : r.state,
  ...(r.level === undefined ? [] : [`works at ${r.level} at most`]), ...(r.madeBy === undefined ? [] : [`made by session ${r.madeBy.session}`]), ...(r.running === undefined ? [] : [`running now in session ${r.running}`]), ...(r.nextRunAt === undefined || r.state === "paused" ? [] : [`next ${timeWords(r.nextRunAt)}`]), ...(r.last === undefined ? [] : [`last ${timeWords(r.last.startedAt)}, ${outcomeWord(r.last.outcome)}`]),
].join(" · ")}`;

export async function routinesCall(tool: string, raw: unknown, o: {
  environments?: EnvironmentNames;
  readOnly: boolean;
  /** Its agent, and its folder in the tree: a routine's when it names none. */
  backend: string; root: string;
  ask(call: RoutinesCall, params: Record<string, unknown>): Promise<unknown>;
  /** This session and its level. */
  by: CodeRoutineBy;
  /** By that level, as its other acts. */
  may(instructions: string, routine: MakesRoutine): Promise<{ allowed: true } | { allowed: false; message: string }>;
}): Promise<{ text: string; isError: boolean }> {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const no = (text: string) => ({ text, isError: true }), yes = (text: string) => ({ text, isError: false });
  const words = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  const given = (...keys: string[]) => Object.fromEntries(keys.flatMap((k) => (words(k) === "" ? [] : [[k, words(k)]])));
  const environments = o.environments ?? PLAIN_ENVIRONMENTS, line = (r: CodeRoutineView) => lineOf(r, environments);
  const shown = (r: { name: string; schedule: string; root: string; backend: string; model?: string | undefined }, level: Level | undefined): MakesRoutine =>
    ({ name: r.name, schedule: r.schedule, folder: r.root, agent: r.backend, ...(r.model === undefined ? {} : { model: r.model }), ...(level === undefined ? {} : { level }) });
  try {
    const id = words("id");
    if (tool === LIST && id === "") {
      const { routines, away = [] } = await o.ask("coderoutines.list", {}) as { routines: CodeRoutineView[]; away?: string[] };
      return yes([...(routines.length === 0 ? ["There is no routine."] : routines.map(line)), ...(away.length === 0 ? [] : [`(Can't be reached now: ${away.join(", ")}.)`])].join("\n"));
    }
    if (tool !== LIST && o.readOnly) return no("This session is set to read only, so it changes no routine.");
    const told = words("instructions");
    if (told.length > TOLD_MAX) return no(`The instructions are ${told.length} characters; they take at most ${TOLD_MAX} from here. Put the rest in a file of the folder and name it.`);
    if (tool === CREATE) {
      const asked = words("folder") || o.root, written = /^home\/([^/]+)/.exec(asked)?.[1], where = written === undefined ? undefined : environments.nameOf(written);
      if (where !== undefined && "refused" in where) return no(where.refused);
      const computer = where?.name, root = computer === undefined ? asked : `home/${computer}${asked.slice(5 + written!.length)}`;
      if (words("name") === "" || words("schedule") === "" || told === "") return no("Name the name, the schedule and the instructions.");
      if (computer === undefined) return no("Name the folder as home/<environment>/…");
      const details = { name: words("name").replace(/\s+/g, " ").slice(0, 120), schedule: words("schedule"), instructions: told, backend: words("agent") || o.backend, root, ...given("model", "effort") };
      const may = await o.may(told, shown(details, o.by.atMost));
      if (!may.allowed) return no(may.message);
      const { routine } = await o.ask("coderoutines.create", { computer, ...details, by: o.by }) as { routine: CodeRoutineView };
      return yes(`Made.\n${line(routine)}`);
    }
    if (id === "") return no("Name the routine: its id, from ListRoutines.");
    const named = environmentOf(input), at = named === undefined ? undefined : environments.nameOf(named);
    if (at !== undefined && "refused" in at) return no(at.refused);
    const known = ((await o.ask("coderoutines.list", {})) as { routines: CodeRoutineView[] }).routines.filter((r) => r.id === id && (at === undefined || r.computer.toLowerCase() === at.name.toLowerCase()));
    if (known.length !== 1) return no(known.length === 0 ? "There is no routine with that id: see ListRoutines." : "Two environments have a routine with that id: name environment_id too.");
    const computer = known[0]!.computer;
    const { routine, instructions, runs } = await o.ask("coderoutines.get", { computer, id }) as CodeRoutineOpened;
    if (tool === LIST) {
      return yes([line(routine), `What each run is told:\n${instructions}`, ...(runs.length === 0 ? [routine.running === undefined ? "It hasn't run yet." : "Its first run is going on now."] : [`Its runs, the latest first:\n${runs.slice(0, 10).map((r) => `- ${timeWords(r.startedAt)} · ${outcomeWord(r.outcome)}${r.session === undefined ? "" : ` · session ${r.session}`}${r.summary === undefined ? "" : ` · ${quoted(r.summary, 300)}`}`).join("\n")}`])].join("\n\n"));
    }
    if (tool === DELETE) {
      const may = await o.may(instructions, { ...shown(routine, undefined), removes: true });
      if (!may.allowed) return no(may.message);
      await o.ask("coderoutines.delete", { computer, id });
      return yes(`Deleted the routine ${id} (${quoted(routine.name)}).`);
    }
    const patch: Record<string, unknown> = { ...given("name", "schedule", "instructions", "model", "effort"), ...(words("folder") === "" ? {} : { root: words("folder") }), ...(typeof input.paused === "boolean" ? { paused: input.paused } : {}) };
    if (Object.keys(patch).length === 0) return no("Name what changes: name, instructions, schedule, folder, model, effort or paused.");
    if (Object.keys(patch).length === 1 && patch["paused"] === true) {
      const { routine: stopped } = await o.ask("coderoutines.edit", { computer, id, patch }) as { routine: CodeRoutineView };
      return yes(`Paused.\n${line(stopped)}`);
    }
    const next = { ...routine, ...patch } as CodeRoutineView;
    // (As the engine holds it: only what a run does ties it to this session's level.)
    const does = ["instructions", "model", "effort", "root"].some((k) => k in patch), level = !does ? routine.level : routine.level === undefined || levelAbove(routine.level, o.by.atMost) ? o.by.atMost : routine.level;
    const may = await o.may(told === "" ? instructions : told, { ...shown(next, level), changes: true });
    if (!may.allowed) return no(may.message);
    const { routine: after } = await o.ask("coderoutines.edit", { computer, id, patch: { ...patch, by: o.by } }) as { routine: CodeRoutineView };
    return yes(`Changed.\n${line(after)}`);
  } catch (err) {
    return no(err instanceof Error ? err.message.slice(0, 500) : "That didn't work.");
  }
}
