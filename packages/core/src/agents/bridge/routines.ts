// `Routines`: work of a coding session's agent that comes back at set times: the person's own coding routines (`code-routines/service.ts`), which
// their Routines page lists. No other clock: "in an hour" of the same work is a background command, whose end comes back by itself.
//
// * It lists them and reads one, with how its last runs went.
// * **Making or changing one goes by the session's level**, as its other acts: fully automatic does it, the reviewer judges it where it judges, and a
//   card has when, where, with what and the whole of what it is told. It goes on by itself long after this session, so it never works above the level
//   of the session that made it, or changed what it does, whatever its environment's is later (`CodeRoutineBy`), and says whose it is.
// * Removing one, starting a run and stopping one stay on their page.
import { timeWords } from "../../clock/time-words";
import { outcomeWord } from "../../routines/outcome-word";
import { environmentOf, PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../../tree/environment-names";
import { levelAbove, type CodeRoutineBy, type CodeRoutineOpened, type CodeRoutineView, type Level } from "@waifucave/moss-protocol";
import type { MakesRoutine } from "../../approvals/bot-check";
import type { BridgeToolDef } from "./tools";

export const ROUTINES_CALLS = ["coderoutines.list", "coderoutines.get", "coderoutines.create", "coderoutines.edit"] as const;
export type RoutinesCall = (typeof ROUTINES_CALLS)[number];

const DOING = ["list", "read", "create", "change", "pause"] as const;
/** What a card shows whole. */
const TOLD_MAX = 8_000;

export const ROUTINES: BridgeToolDef = {
  name: "Routines",
  description: [
    "The user's coding routines: instructions that start a new session of a coding agent by themselves at set times, on the environment whose folder they work in.",
    "`list` them, `read` one with its last runs, `create` or `change` one, or `pause` one. One you make, or whose work you change, never works above this session's approval level.",
    "For work that should come back: every morning, every hour until something is done. A run knows nothing of this conversation, so write its instructions to stand on their own, with when it should tell the user or end.",
    "Only when the user wants it. Removing one and running it now are theirs, on the Routines page. To wait for something in this session, run a command in the background instead: its end comes to you.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      do: { type: "string", enum: [...DOING] },
      id: { type: "string", description: "For read, change and pause: its id, from list." },
      environment_id: { type: "string", description: "For read, change and pause: the environment list names with it, by its id or name." },
      name: { type: "string", description: "For create and change: a short name." },
      schedule: { type: "string", description: "For create and change: `every <N><m|h|d>`, or a cron of five fields such as `0 8 * * 1-5`, in the user's time zone. Every five minutes at most." },
      instructions: { type: "string", description: "For create and change: what each run is told, whole." },
      folder: { type: "string", description: "For create and change: the folder it works in, as home/<environment>/…; this session's when left out." },
      agent: { type: "string", description: "For create: another coding agent's id. Yours when left out." },
      model: { type: "string", description: "For create and change." },
      effort: { type: "string", description: "For create and change." },
    },
    required: ["do"],
    additionalProperties: false,
  },
};

const quoted = (text: string, max = 200) => JSON.stringify(text.length > max ? `${text.slice(0, max)} (cut)` : text);
const lineOf = (r: CodeRoutineView, environments: EnvironmentNames): string => `- ${[
  r.id, quoted(r.name), `on ${environments.said(r.computer)}`, r.schedule, `in ${quoted(r.root)}`, `agent ${r.backend}`, r.offline === true ? "its environment can't be reached now" : r.state,
  ...(r.level === undefined ? [] : [`works at ${r.level} at most`]), ...(r.madeBy === undefined ? [] : [`made by session ${r.madeBy.session}`]), ...(r.running === undefined ? [] : [`running now in session ${r.running}`]), ...(r.nextRunAt === undefined || r.state === "paused" ? [] : [`next ${timeWords(r.nextRunAt)}`]), ...(r.last === undefined ? [] : [`last ${timeWords(r.last.startedAt)}, ${outcomeWord(r.last.outcome)}`]),
].join(" · ")}`;

export async function routinesCall(raw: unknown, o: {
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
  const doing = DOING.find((d) => d === input.do);
  if (doing === undefined) return no(`Routines takes do: ${DOING.join(", ")}.`);
  const shown = (r: { name: string; schedule: string; root: string; backend: string; model?: string | undefined }, level: Level | undefined): MakesRoutine =>
    ({ name: r.name, schedule: r.schedule, folder: r.root, agent: r.backend, ...(r.model === undefined ? {} : { model: r.model }), ...(level === undefined ? {} : { level }) });
  try {
    if (doing === "list") {
      const { routines, away = [] } = await o.ask("coderoutines.list", {}) as { routines: CodeRoutineView[]; away?: string[] };
      return yes([...(routines.length === 0 ? ["There is no routine."] : routines.map(line)), ...(away.length === 0 ? [] : [`(Can't be reached now: ${away.join(", ")}.)`])].join("\n"));
    }
    if (doing !== "read" && o.readOnly) return no("This session is set to read only, so it changes no routine.");
    const told = words("instructions");
    if (told.length > TOLD_MAX) return no(`The instructions are ${told.length} characters; they take at most ${TOLD_MAX} from here. Put the rest in a file of the folder and name it.`);
    if (doing === "create") {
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
    const id = words("id");
    if (id === "") return no("Name the routine: its id, from list.");
    const named = environmentOf(input), at = named === undefined ? undefined : environments.nameOf(named);
    if (at !== undefined && "refused" in at) return no(at.refused);
    const known = ((await o.ask("coderoutines.list", {})) as { routines: CodeRoutineView[] }).routines.filter((r) => r.id === id && (at === undefined || r.computer.toLowerCase() === at.name.toLowerCase()));
    if (known.length !== 1) return no(known.length === 0 ? "There is no routine with that id: list them." : "Two environments have a routine with that id: name environment_id too.");
    const computer = known[0]!.computer;
    if (doing === "pause") {
      const { routine } = await o.ask("coderoutines.edit", { computer, id, patch: { paused: true } }) as { routine: CodeRoutineView };
      return yes(`Paused; the user or a change of it starts it again.\n${line(routine)}`);
    }
    const { routine, instructions, runs } = await o.ask("coderoutines.get", { computer, id }) as CodeRoutineOpened;
    if (doing === "read") {
      return yes([line(routine), `What each run is told:\n${instructions}`, ...(runs.length === 0 ? [routine.running === undefined ? "It hasn't run yet." : "Its first run is going on now."] : [`Its runs, the latest first:\n${runs.slice(0, 10).map((r) => `- ${timeWords(r.startedAt)} · ${outcomeWord(r.outcome)}${r.session === undefined ? "" : ` · session ${r.session}`}${r.summary === undefined ? "" : ` · ${quoted(r.summary, 300)}`}`).join("\n")}`])].join("\n\n"));
    }
    const patch: Record<string, unknown> = { ...given("name", "schedule", "instructions", "model", "effort"), ...(words("folder") === "" ? {} : { root: words("folder") }), ...(routine.state === "paused" ? { paused: false } : {}) };
    if (Object.keys(patch).length === 0) return no("Name what changes.");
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
