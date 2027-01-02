// A bot's four routine tools (spec §6.7, §7; the owner, 2026-12-27): `CreateRoutine`, `EditRoutine`, `ListRoutines` and `DeleteRoutine`, each with only what it
// needs. The coding sessions' tools have the same names (`agents/bridge/routines.ts`).
//
// * A routine is made, changed and taken away through the engine's own door, as the person's window does it (`RoutineEngine.create`, `edit`, `remove`).
// * It has no level, model or effort of its own: it runs as its bot does. One made from inside a run that works lower than its environment is held to that
//   run's level all the same (what an agent makes goes by its session's level, never above it), and such a run changes nothing that works above it.
// * The bot changes and deletes any of its routines, also one the person asked for, in every kind of turn (the owner, 2026-12-27).
// * What it makes in a turn nobody asked for is marked by the engine (`byItself`): twenty at a time, a quarter of an hour apart at the closest, and none while the
//   person has "Sets routines by itself" off for it.
import { toolPreview } from "../tool-preview";
import { namedFields } from "./file";
import { levelAbove, ROUTINE_THREADS, type Level, type RoutineThread, type RoutineView } from "@waifucave/moss-protocol";
import type { CoreToolDef } from "../bots/tools";
import { timeWords } from "../clock/time-words";
import { WEBHOOKS_UNAVAILABLE, type RoutineEngine } from "./engine";
import { parseWhen, type WhenSpec } from "./once";
import { outcomeWord } from "./outcome-word";
import { ROUTINE_AGAIN, ROUTINE_ID, ROUTINE_LEARNS, ROUTINE_LIST, ROUTINE_LOOKS, ROUTINE_NAME, ROUTINE_NOT_FOR_WAITING, ROUTINE_TOLD } from "./tool-words";
import { firesBetween } from "./zone";

export interface RoutineToolDeps {
  timeZone?(): string;
  routines: Pick<RoutineEngine, "create" | "webhook" | "webhooksAvailable" | "list" | "read" | "didntRun" | "edit" | "runs" | "remove" | "running" | "file" | "lately" | "done" | "fixed" | "heldBySwitch" | "triggersOffered" | "checkTrigger">;
  /** The level of this environment, which the bot's routines have. */
  level(): Level;
  /** Whether the bot may make routines by itself: its switch "Sets routines by itself". */
  mayOwn?(bot: string): boolean;
  /** The bot's routines that run on another environment (`hand-over.ts`: a service calls them there, or MOSS there is older). */
  elsewhere?(bot: string): Promise<{ id: string; name: string; computer: string; webhook: boolean }[]>;
  /** What a run that knows the conversation costs, where it is worth a word (`copy-cost.ts`). */
  copyCost?(bot: string, spec: WhenSpec): string | undefined;
}

/** Who calls: the bot, at the level of the run that calls. */
export interface RoutineCaller {
  bot: string;
  /** The level of the routine's run that calls, now. */
  level?: () => Level | undefined;
  /** Whether the person asked for nothing in the running turn (`spendsNothing`, `bots/unasked.ts`): what it makes then counts as the bot's own routine, also in a
   *  turn that a message from outside began, so none of its later runs spends either. */
  unasked?: () => boolean;
}

/** The most routines a bot has that it made by itself, and how close together their runs may be. */
export const OWN_MOST = 20;
export const OWN_EVERY_MS = 15 * 60_000;

/** Said to a bot that names a model or an effort: the call holds all the same. */
const OWN_MODEL = "A routine always runs on your own model and effort.";

/** Why one a bot made on its own time waits, as the bot reads it. */
const HELD = "the person turned off that you set routines on your own, so those you made on your own time wait.";

type Said = { text: string; isError: boolean };
const no = (text: string): Said => ({ text, isError: true }), yes = (...lines: (string | undefined)[]): Said => ({ text: lines.filter((l) => l !== undefined).join("\n"), isError: false });
const quoted = (text: string, max: number) => JSON.stringify(toolPreview(text, max));

function lineOf(r: RoutineView, { routines }: RoutineToolDeps): string {
  const last = routines.runs(r.id, { limit: 1 }).runs[0], did = routines.lately(r.id), file = routines.file(r.id), didnt = routines.didntRun(r.id);
  return `- ${[
    r.id, quoted(r.name, 200), ...r.triggers.map((t) => (t.type === "schedule" && r.zone !== undefined ? `${t.summary} (${r.zone} time)` : t.summary)), didnt === undefined ? r.state === "paused" && r.pausedWhy ? `${r.state} · ${r.pausedWhy}` : r.state : `didn't run at ${timeWords(didnt.at, r.zone)}: ${didnt.why}`, `thread ${r.thread ?? "new"}`,
    ...(file?.level !== undefined && file.level === r.level ? [`works at ${r.level}, below you, until it is changed`] : []),
    ...(file?.byItself === true ? ["you made it by yourself"] : []), ...(routines.running(r.id) ? ["running now"] : []),
    ...(did.runs === 0 || r.once === true ? [] : [`${did.brought} of its last ${did.runs} runs brought something`]),
    ...(r.nextRunAt === undefined ? [] : [`next ${timeWords(r.nextRunAt, r.zone)}`]), ...(last === undefined ? [] : [`last ${timeWords(last.startedAt, r.zone)}, ${outcomeWord(last.outcome)}`]),
  ].join(" · ")}`;
}

/** What a run that knows the conversation costs, for one whose schedule recurs. */
function costOf(deps: RoutineToolDeps, bot: string, id: string): string | undefined {
  const r = deps.routines.file(id), spec = r?.triggers.flatMap((t) => (t.type === "schedule" && "parsed" in t ? [t.parsed] : []))[0];
  return r?.thread === "fork" && spec !== undefined ? deps.copyCost?.(bot, spec) : undefined;
}

/** Why a schedule is too close together for a routine the bot makes by itself. */
function tooOften(schedule: string, deps: RoutineToolDeps): string | undefined {
  let close = false;
  try {
    const spec = parseWhen(deps.routines.fixed(schedule));
    if (spec.kind === "interval") close = spec.ms < OWN_EVERY_MS;
    else if (spec.kind === "cron") { const now = Date.now(), fires = firesBetween(spec, now, now + 8 * 24 * 3_600_000, "UTC", 200); close = fires.some((at, n) => n > 0 && at - fires[n - 1]! < OWN_EVERY_MS); }
  } catch { return undefined; }
  return close ? `One you make by yourself runs every ${OWN_EVERY_MS / 60_000} minutes at most. ${ROUTINE_NOT_FOR_WAITING}` : undefined;
}

/** The triggers plugins add, in their own words. */
function offeredWords(offered: ReturnType<RoutineEngine["triggersOffered"]>): string {
  return offered.map((t) => {
    const fields = Object.entries((t.fields?.["properties"] ?? {}) as Record<string, { description?: unknown }>), must = Array.isArray(t.fields?.["required"]) ? t.fields!["required"] as unknown[] : [];
    return `${t.title}: \`{ "type": "${t.type}"${fields.map(([k]) => `, "${k}"${must.includes(k) ? "" : "?"}: …`).join("")} }\`. ${fields.map(([k, f]) => `\`${k}\`: ${String(f.description ?? "")}`).join(" ")}`;
  }).join("\n").slice(0, 4_000);
}

export function routineToolDefs(deps: RoutineToolDeps, caller: RoutineCaller): CoreToolDef[] {
  const { routines } = deps, offered = routines.triggersOffered(), hooks = routines.webhooksAvailable(), types = [...offered.map((t) => t.type), ...(hooks ? ["webhook"] : [])];
  const SCHEDULE = `Once: \`in <N><m|h|d>\` or \`at <YYYY-MM-DD HH:MM>\`. Again and again: ${ROUTINE_AGAIN}. In the person's time zone.`;
  const INSTRUCTIONS = `${ROUTINE_TOLD} On \`new\` a run knows nothing else. On \`fork\` and \`new\` it can't message the person, only report to you: write what it should report and when ("report what broke and what you did"), never "tell the user". ${ROUTINE_LOOKS}`;
  const given = {
    name: { type: "string", description: ROUTINE_NAME },
    instructions: { type: "string", description: INSTRUCTIONS },
    schedule: { type: "string", description: SCHEDULE },
    ...(types.length === 0 ? {} : { trigger: { type: "object", description: `Instead of a schedule: something that happens. It costs nothing until it does.${offered.length === 0 ? "" : `\n${offeredWords(offered)}`}${hooks ? "\nA call of its own web address, which you get back: `{ \"type\": \"webhook\" }`." : ""}`, properties: { type: { type: "string", enum: types } }, required: ["type"], additionalProperties: true } }),
    thread: { type: "string", enum: [...ROUTINE_THREADS] },
  };
  const def = (name: string, description: string, properties: Record<string, unknown>, required: string[], run: (i: Record<string, unknown>, words: (key: string) => string) => Promise<Said>): CoreToolDef => ({
    name, description, inputSchema: { type: "object", properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false },
    run: async (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      try { return await run(i, (key) => (typeof i[key] === "string" ? (i[key] as string).trim() : "")); }
      catch (err) { return no(err instanceof Error ? err.message : String(err)); }
    },
  });
  const ownModel = (i: Record<string, unknown>) => (i["model"] === undefined && i["effort"] === undefined ? undefined : OWN_MODEL);
  const threadOf = (i: Record<string, unknown>): RoutineThread | undefined => ROUTINE_THREADS.find((t) => t === i["thread"]);
  /** The trigger a call names, asked whether it can work before anything is written. */
  const triggerOf = async (i: Record<string, unknown>): Promise<{ refused: string } | { trigger?: { type: string; fields: Record<string, unknown> }; says: string[] }> => {
    const t = i["trigger"];
    if (t === undefined) return { says: [] };
    const { type, ...fields } = (t !== null && typeof t === "object" && !Array.isArray(t) ? t : {}) as Record<string, unknown>;
    if (type === "webhook") return hooks ? { trigger: { type, fields: {} }, says: [] } : { refused: `${WEBHOOKS_UNAVAILABLE}: nothing would start it. Give it a schedule instead.` };
    if (!offered.some((o) => o.type === type)) return { refused: types.length === 0 ? "Only a schedule starts a routine here." : `The trigger's type is one of ${types.join(", ")}.` };
    const said = await routines.checkTrigger(type as string, fields, caller.bot);
    return { trigger: { type: type as string, fields: said.fields }, says: [...(said.summary === undefined ? [] : [`${said.summary}.`]), ...(said.says === undefined ? [] : [said.says.slice(0, 1_500)])] };
  };
  /** Its web address, where a call of one starts it; its key never reaches the model. */
  const address = async (id: string): Promise<string | undefined> => {
    if (routines.file(id)?.triggers.some((t) => t.type === "webhook") !== true) return undefined;
    return routines.webhook(id).then((h) => `Its webhook URL is ${h.url}; its key never reaches you.`, (err: unknown) => `It has no webhook URL yet (${err instanceof Error ? err.message : String(err)}).`);
  };
  const oneStart = "It has one start: `schedule` or `trigger`. Make two routines for both.";

  return [
    def("CreateRoutine", [
      "Makes a routine: instructions that run later by themselves, once or again and again. `thread` says where:",
      "- `main`: they wake you here in your conversation at that time, and you decide whether to write to the person. For a reminder, and for whatever is simply your next step here.",
      "- `fork`: beside your conversation, as a copy of you that knows it as it is then. For work that needs what was said here.",
      "- `new`: beside your conversation, knowing nothing but the instructions. For frequent checks that mostly find nothing: they cost a fraction.",
      "A run on `fork` or `new` can't message the person. It reports to you alone, and you tell them what matters; a run with nothing to say isn't reported.",
      deps.mayOwn?.(caller.bot) === false
        ? "In every turn, also while you talk with the person, make one only when they ask for it: they turned off that you set routines on your own."
        : `Make them unasked too, for what is worth watching or doing again. At most ${OWN_MOST} of these at a time, every ${OWN_EVERY_MS / 60_000} minutes at the closest. None for a command or an agent that is running: its end wakes you anyway.`,
      "It runs on the main environment, and attaches others by itself when it needs them. A run that can't happen (the environment was off, no internet) is skipped, and you are told.",
    ].join("\n"), given, ["name", "instructions", "thread"], async (i, words) => {
      const name = words("name"), instructions = words("instructions"), schedule = words("schedule"), thread = threadOf(i), unasked = caller.unasked?.() === true;
      if (name === "" || name.length > 200) return no("Give it a name of at most 200 characters.");
      if (instructions === "") return no("Give it its instructions.");
      if (thread === undefined) return no("Say where it runs: thread is main, fork or new.");
      if (schedule !== "" && i["trigger"] !== undefined) return no(oneStart);
      if (schedule === "" && i["trigger"] === undefined) return no("Say when it runs: a schedule or a trigger.");
      if (unasked) {
        if (deps.mayOwn?.(caller.bot) === false) return no("The person turned off that you set routines on your own, so make this one only if they ask for it.");
        if (routines.list(caller.bot).filter((r) => r.state !== "paused" && routines.file(r.id)?.byItself === true).length >= OWN_MOST) return no(`You have ${OWN_MOST} routines you made by yourself, which is the most. Delete one nobody needs any more first.`);
        const often = schedule === "" ? undefined : tooOften(schedule, deps);
        if (often !== undefined) return no(often);
      }
      const start = await triggerOf(i);
      if ("refused" in start) return no(start.refused);
      const mine = caller.level?.();
      const made = await routines.create(caller.bot, {
        name, instructions, thread, ...(start.trigger === undefined ? { schedule } : { trigger: start.trigger }), ...(unasked ? { byItself: true as const } : {}),
        ...(mine !== undefined && levelAbove(deps.level(), mine) ? { level: mine } : {}),
      });
      return yes(`Created.\n${lineOf(made, deps)}`, ...start.says, await address(made.id), ownModel(i), costOf(deps, caller.bot, made.id));
    }),
    def("EditRoutine", `Changes one of your routines, also one the person asked for: only what you name changes. ${ROUTINE_LEARNS}`,
      { id: { type: "string", description: ROUTINE_ID }, ...given, thread: { ...given.thread, description: "`main`: in your conversation. `fork`: beside it, as a copy that knows it. `new`: beside it, knowing only the instructions." }, paused: { type: "boolean" } }, ["id"], async (i, words) => {
        const id = words("id"), schedule = words("schedule"), thread = threadOf(i), { routine } = routines.read(id, caller.bot), unasked = caller.unasked?.() === true, mine = caller.level?.();
        if (i["thread"] !== undefined && thread === undefined) return no("thread is main, fork or new.");
        if (schedule !== "" && i["trigger"] !== undefined) return no(oneStart);
        // A run that works at a lower level than the routine changes nothing of what the routine does at its own.
        if (mine !== undefined && levelAbove(routine.level as Level, mine)) return no(`Not changed: the routine works at ${routine.level}, above the level you work at now (${mine}).`);
        // Held by the switch: the person's word in the chat takes it on, as their own press does. By itself the bot can't.
        const held = i["paused"] === false ? routines.heldBySwitch(id) : undefined;
        if (held !== undefined && unasked) return no(`Not resumed: ${HELD} It runs again when they turn that on, or when they ask for this one.`);
        const often = unasked && schedule !== "" ? tooOften(schedule, deps) : undefined;
        if (often !== undefined) return no(often);
        const start = await triggerOf(i);
        if ("refused" in start) return no(start.refused);
        // One start: a schedule takes the place of whatever started it, not only of another schedule.
        const starts = schedule !== "" && (routines.file(id)?.triggers ?? []).filter((t) => t.type !== "schedule").length > 0 ? { type: "schedule", fields: { spec: routines.fixed(schedule) } } : start.trigger;
        const patch = {
          ...(words("name") === "" ? {} : { name: words("name") }), ...(words("instructions") === "" ? {} : { instructions: words("instructions") }), ...(schedule === "" || starts !== undefined ? {} : { schedule }),
          ...(starts === undefined ? {} : { trigger: starts }), ...(thread === undefined ? {} : { thread }), ...(typeof i["paused"] === "boolean" ? { paused: i["paused"] } : {}), ...(held === undefined ? {} : { byItself: null }),
        };
        if (Object.keys(patch).length === 0) return ownModel(i) === undefined ? no("Name what changes: name, instructions, schedule, trigger, thread or paused.") : yes(`Nothing changed. ${OWN_MODEL}`, lineOf(routine, deps));
        const changed = await routines.edit(id, caller.bot, { ...patch, ...(unasked ? { unasked: true as const } : {}), ...(mine !== undefined && levelAbove(deps.level(), mine) ? { heldAt: mine } : {}) });
        return yes(`Changed.\n${lineOf(changed, deps)}`, ...start.says, start.trigger === undefined ? undefined : await address(id), ownModel(i), schedule !== "" || thread !== undefined ? costOf(deps, caller.bot, id) : undefined);
      }),
    def("ListRoutines", `Your routines, ${ROUTINE_LIST}`, { id: { type: "string" } }, [], async (_i, words) => {
      const id = words("id");
      if (id === "") {
        const there = await deps.elsewhere?.(caller.bot).catch(() => []) ?? [];
        const mine = routines.list(caller.bot), done = routines.done(caller.bot).slice(0, 5);
        // A reminder leaves the list also when it was missed and the bot has been told.
        const past = done.map((d) => {
          const last = routines.runs(d.id, { limit: 1 }).runs[0];
          const name = `${d.id} ${quoted(d.name, 100)}`;
          if (last?.outcome === "done") return `Ran once, and gone: ${name} at ${timeWords(last.startedAt, deps.timeZone?.())}`;
          return `No longer scheduled: ${name} · ${last === undefined ? "no run recorded" : outcomeWord(last.outcome)}`;
        });
        return yes(...(mine.length === 0 ? ["You have no routine."] : mine.map((r) => lineOf(r, deps))), ...past,
          there.length === 0 ? undefined : `On other environments, where they run and where only the person changes them:\n${there.map((r) => `- ${r.id} · ${quoted(r.name, 100)} · on ${r.computer} · ${r.webhook ? "it stays there: the service that calls it has that environment's address and key" : "the main environment hasn't taken it yet: MOSS on one of the two is older, or it can't run what starts it"}`).join("\n")}`);
      }
      const runLines = (runs: ReturnType<typeof routines.runs>["runs"]) => runs.map((r) => `- ${timeWords(r.startedAt, deps.timeZone?.())} · ${outcomeWord(r.outcome)} · session ${r.session}${r.summary === undefined ? "" : ` · ${quoted(r.summary, 300)}`}`).join("\n");
      const gone = routines.done(caller.bot).find((d) => d.id === id);
      if (gone !== undefined) {
        const { runs } = routines.runs(id, { limit: 10 });
        const what = runs[0]?.outcome === "done" ? "ran once and " : "";
        return yes(`${id} ${quoted(gone.name, 200)} ${what}is gone from your list.`, runLines(runs));
      }
      const { routine, instructions } = routines.read(id, caller.bot), { runs, next } = routines.runs(id, { limit: 10 });
      const starts = (routines.file(id)?.triggers ?? []).flatMap((t) => ("fields" in t ? [`Its trigger: ${JSON.stringify({ type: t.type, ...namedFields(t.fields) })}`] : []));
      return yes([[lineOf(routine, deps), ...starts].join("\n"), `What each run is told:\n${instructions.trim()}`, runs.length === 0 ? (routines.running(id) ? "Its first run is going on now." : "It hasn't run yet.")
        : `Its runs, the latest first:\n${runLines(runs)}${next === undefined ? "" : "\n(older runs are not shown)"}`].join("\n\n"));
    }),
    def("DeleteRoutine", "Takes one of your routines away for good, also one the person asked for. Do it as soon as nobody needs it any more.", { id: { type: "string", description: ROUTINE_ID } }, ["id"], async (_i, words) => {
      const { routine } = routines.read(words("id"), caller.bot);
      await routines.remove(routine.id);
      return yes(`Deleted the routine ${routine.id} (${quoted(routine.name, 200)}).`);
    }),
  ];
}
