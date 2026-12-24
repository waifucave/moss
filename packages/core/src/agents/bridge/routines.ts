// `Routines`: work of a coding session's agent that comes back at set times: the person's own coding routines (`code-routines/service.ts`), which
// their Routines page lists. No other clock: "in an hour" of the same work is a background command, whose end comes back by itself.
//
// * It lists them and reads one, with how its last runs went.
// * **Making or changing one waits for the person's yes, at every level**: it goes on by itself, at its environment's own level, long after this
//   session. The card has when, where, with what and the whole of what it is told. Pausing one needs none.
// * Removing one, starting a run and stopping one stay on their page.
import type { CodeRoutineOpened, CodeRoutineView } from "@waifucave/moss-protocol";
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
    "`list` them, `read` one with its last runs, `create` or `change` one (the user answers a card with all of it first), or `pause` one.",
    "For work that should come back: every morning, every hour until something is done. A run knows nothing of this conversation, so write its instructions to stand on their own, with when it should tell the user or end.",
    "Only when the user wants it. Removing one and running it now are theirs, on the Routines page. To wait for something in this session, run a command in the background instead: its end comes to you.",
  ].join(" "),
  inputSchema: {
    type: "object",
    properties: {
      do: { type: "string", enum: [...DOING] },
      id: { type: "string", description: "For read, change and pause: its id, from list." },
      environment: { type: "string", description: "For read, change and pause: the environment list names with it." },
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
const when = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const lineOf = (r: CodeRoutineView): string => `- ${[
  r.id, quoted(r.name), `on ${quoted(r.computer)}`, r.schedule, `in ${quoted(r.root)}`, `agent ${r.backend}`, r.offline === true ? "its environment can't be reached now" : r.state,
  ...(r.running === undefined ? [] : [`running now in session ${r.running}`]), ...(r.nextRunAt === undefined || r.state === "paused" ? [] : [`next ${when(r.nextRunAt)}`]), ...(r.last === undefined ? [] : [`last ${when(r.last.startedAt)}, ${r.last.outcome}`]),
].join(" · ")}`;

export async function routinesCall(raw: unknown, o: {
  readOnly: boolean;
  /** Its agent, and its folder in the tree: a routine's when it names none. */
  backend: string; root: string;
  ask(call: RoutinesCall, params: Record<string, unknown>): Promise<unknown>;
  confirm(title: string, rows: Record<string, string>): Promise<boolean>;
}): Promise<{ text: string; isError: boolean }> {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const no = (text: string) => ({ text, isError: true }), yes = (text: string) => ({ text, isError: false });
  const words = (key: string) => (typeof input[key] === "string" ? (input[key] as string).trim() : "");
  const given = (...keys: string[]) => Object.fromEntries(keys.flatMap((k) => (words(k) === "" ? [] : [[k, words(k)]])));
  const doing = DOING.find((d) => d === input.do);
  if (doing === undefined) return no(`Routines takes do: ${DOING.join(", ")}.`);
  const unasked = "The user didn't say yes, so nothing was made or changed.";
  const rows = (r: { schedule: string; root: string; backend: string; model?: string | undefined; effort?: string | undefined }, told: string) => ({
    When: r.schedule, Folder: r.root, Agent: [r.backend, r.model, r.effort].filter((x) => x !== undefined).join(", "), "What it is told": told, "Works at": `the level of ${/^home\/([^/]+)/.exec(r.root)?.[1] ?? "its environment"}`,
  });
  try {
    if (doing === "list") {
      const { routines, away = [] } = await o.ask("coderoutines.list", {}) as { routines: CodeRoutineView[]; away?: string[] };
      return yes([...(routines.length === 0 ? ["There is no routine."] : routines.map(lineOf)), ...(away.length === 0 ? [] : [`(Can't be reached now: ${away.join(", ")}.)`])].join("\n"));
    }
    if (doing !== "read" && o.readOnly) return no("This session is set to read only, so it changes no routine.");
    const told = words("instructions");
    if (told.length > TOLD_MAX) return no(`The instructions are ${told.length} characters; they take at most ${TOLD_MAX} from here. Put the rest in a file of the folder and name it.`);
    if (doing === "create") {
      const root = words("folder") || o.root, computer = /^home\/([^/]+)/.exec(root)?.[1];
      if (words("name") === "" || words("schedule") === "" || told === "") return no("Name the name, the schedule and the instructions.");
      if (computer === undefined) return no("Name the folder as home/<environment>/…");
      const details = { name: words("name").replace(/\s+/g, " ").slice(0, 120), schedule: words("schedule"), instructions: told, backend: words("agent") || o.backend, root, ...given("model", "effort") };
      if (!await o.confirm(`Make the routine ${quoted(details.name, 120)}?`, rows(details as never, told))) return no(unasked);
      const { routine } = await o.ask("coderoutines.create", { computer, ...details }) as { routine: CodeRoutineView };
      return yes(`Made.\n${lineOf(routine)}`);
    }
    const id = words("id");
    if (id === "") return no("Name the routine: its id, from list.");
    const known = ((await o.ask("coderoutines.list", {})) as { routines: CodeRoutineView[] }).routines.filter((r) => r.id === id && (words("environment") === "" || r.computer.toLowerCase() === words("environment").toLowerCase()));
    if (known.length !== 1) return no(known.length === 0 ? "There is no routine with that id: list them." : "Name its environment too.");
    const computer = known[0]!.computer;
    if (doing === "pause") {
      const { routine } = await o.ask("coderoutines.edit", { computer, id, patch: { paused: true } }) as { routine: CodeRoutineView };
      return yes(`Paused; the user or a change of it starts it again.\n${lineOf(routine)}`);
    }
    const { routine, instructions, runs } = await o.ask("coderoutines.get", { computer, id }) as CodeRoutineOpened;
    if (doing === "read") {
      return yes([lineOf(routine), `What each run is told:\n${instructions}`, ...(runs.length === 0 ? ["It hasn't run yet."] : [`Its runs, the latest first:\n${runs.slice(0, 10).map((r) => `- ${when(r.startedAt)} · ${r.outcome}${r.session === undefined ? "" : ` · session ${r.session}`}${r.summary === undefined ? "" : ` · ${quoted(r.summary, 300)}`}`).join("\n")}`])].join("\n\n"));
    }
    const patch: Record<string, unknown> = { ...given("name", "schedule", "instructions", "model", "effort"), ...(words("folder") === "" ? {} : { root: words("folder") }), ...(routine.state === "paused" ? { paused: false } : {}) };
    if (Object.keys(patch).length === 0) return no("Name what changes.");
    const next = { ...routine, ...patch } as CodeRoutineView;
    if (!await o.confirm(`Change the routine ${quoted(routine.name, 120)}?`, { ...(next.name === routine.name ? {} : { "New name": next.name }), ...rows(next, told === "" ? instructions : told), ...(routine.state === "paused" ? { "From now on": "it runs again" } : {}) })) return no(unasked);
    const { routine: after } = await o.ask("coderoutines.edit", { computer, id, patch }) as { routine: CodeRoutineView };
    return yes(`Changed.\n${lineOf(after)}`);
  } catch (err) {
    return no(err instanceof Error ? err.message.slice(0, 500) : "That didn't work.");
  }
}
