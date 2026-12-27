// The `Routine` tool (spec §6.7, §7): a bot's own routines in one tool with the shape of the coding sessions' `Routines`: it lists and reads them, with when each
// runs next and how its last runs ended, writes a new one on the computer it chooses, which then runs it, and changes, pauses or removes one that is here. A call
// without `do`, as every call was, makes one. Owner: lane D; lane A's runtime
// registers it as a core tool for a bot's sessions, beside `SendMessage` and `ListAgents`.
//
// * The file goes to `home/<Computer>/.moss/routines/<bot>/<name>.md`: here, written directly; on another computer,
//   through the folder tree (`writeRemote`, lane J's), and that computer's engine loads it.
// * One made from inside a routine's run that works at a lower level than its computer gets at most that level (the owner's rule for every agent: what it
//   makes goes by its session's level, never above it). The person can raise it by hand, as any.
// * A level above that computer's waits for the user's OK on a card before the routine runs at it, as the result says.
// * A webhook trigger's URL comes back; its key stays in the credential store and never reaches the model.
// * The system prompt's advice holds: a routine that must always run belongs on an always-on computer.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { LEVELS, levelAbove, type Level, type RoutineView } from "@waifucave/moss-protocol";
import { isContractError } from "../contracts/common";
import { botSegment } from "../sessions/ids";
import { strictestLevel } from "../contracts/approval-broker";
import type { CoreToolDef } from "../bots/tools";
import { outcomeWord } from "./outcome-word";
import { routineFilePath, WEBHOOKS_UNAVAILABLE, type RoutineEngine } from "./engine";
import { mintRoutineId, parseRoutine, routineFileName, serializeRoutine } from "./file";
import { environmentOf, PLAIN_ENVIRONMENTS, type EnvironmentNames } from "../tree/environment-names";
import { timeWords } from "../clock/time-words";
import { ROUTINES_OFFLINE } from "../local-model/offline";
import { parseWhen, type WhenSpec } from "./once";
import { firesBetween } from "./zone";
import { isTimeZone } from "./zone";

export interface RoutineToolDeps {
  home: string;
  /** This computer's name. */
  computer: string;
  routines: Pick<RoutineEngine, "rescan" | "webhook" | "get" | "webhooksAvailable" | "list" | "read" | "edit" | "pauseFor" | "runs" | "remove" | "running" | "file" | "lately" | "done" | "fixed" | "triggersOffered" | "checkTrigger">;
  /** Whether the bot may make routines by itself: its switch "Starts things by itself". */
  mayOwn?(bot: string): boolean;
  /** What a run that knows the conversation costs, where it is worth a word (`copy-cost.ts`). */
  copyCost?(bot: string, spec: WhenSpec, model: string | undefined): string | undefined;
  /** The computers a routine may go to, and each one's level (lane J's registry). */
  computers(): { name: string; level: Level }[];
  environments?: EnvironmentNames;
  /** Writes a file on another computer through the folder tree (lane J's); without it, routines go here only. */
  writeRemote?(computer: string, treePath: string, text: string): Promise<void>;
}

function fail(text: string): { text: string; isError: true } {
  return { text, isError: true };
}

/** The most routines a bot has that it made by itself, and how close together their runs may be. */
export const OWN_MOST = 5;
export const OWN_EVERY_MS = 15 * 60_000;

/** Who calls: the bot, at the level of the run that calls, in a turn the person began or in another. */
export interface RoutineCaller {
  bot: string;
  /** The level of the routine's run that calls, now. */
  level?: () => Level | undefined;
  /** Whether the person wrote in the running turn. */
  person?: () => boolean;
  /** Whether nobody asked for the running turn (`bots/unasked.ts`). */
  unasked?: () => boolean;
}

const DOING = ["list", "read", "create", "change", "pause", "remove"] as const;

const quoted = (text: string, max: number) => JSON.stringify(text.length > max ? `${text.slice(0, max)}…` : text);

function lineOf(r: RoutineView, deps: RoutineToolDeps): string {
  const last = deps.routines.runs(r.id, { limit: 1 }).runs[0], did = deps.routines.lately(r.id);
  return `- ${[
    r.id, quoted(r.name, 200), `on ${(deps.environments ?? PLAIN_ENVIRONMENTS).said(r.computer)}`, ...r.triggers.map((t) => t.summary), r.state, `level ${r.level}`,
    ...(r.model === undefined ? [] : [`model ${r.model}${r.effort === undefined ? "" : ` ${r.effort}`}`]), r.chat === true ? "knows the chat" : "without the chat",
    ...(r.own === undefined ? [] : [`you made it by yourself: ${quoted(r.own, 200)}`]), ...(deps.routines.running(r.id) ? ["running now"] : []),
    ...(did.runs === 0 || r.once === true ? [] : [`${did.brought} of its last ${did.runs} runs brought something`]),
    ...(r.nextRunAt === undefined ? [] : [`next ${timeWords(r.nextRunAt)}`]), ...(last === undefined ? [] : [`last ${timeWords(last.startedAt)}, ${outcomeWord(last.outcome)}`]),
  ].join(" · ")}`;
}

/** Everything but making one: the bot's own routines on this environment, by their ids. */
async function ownRoutines(doing: Exclude<(typeof DOING)[number], "create">, i: Record<string, unknown>, deps: RoutineToolDeps, caller: RoutineCaller): Promise<{ text: string; isError: boolean }> {
  const { routines } = deps, words = (k: string) => (typeof i[k] === "string" ? (i[k] as string).trim() : ""), yes = (text: string) => ({ text, isError: false });
  // (Their files are the whole of those elsewhere: no other environment's engine is asked for its times.)
  const others = deps.computers().filter((c) => c.name !== deps.computer).map((c) => `home/${c.name}/.moss/routines/${botSegment(caller.bot)}/`);
  if (doing === "list") {
    const mine = routines.list(caller.bot), done = routines.done(caller.bot).slice(0, 5);
    return yes([...(mine.length === 0 ? ["You have no routine on this environment."] : mine.map((r) => lineOf(r, deps))), ...(done.length === 0 ? [] : [`Ran once, and gone: ${done.map((d) => `${d.id} ${quoted(d.name, 100)} at ${timeWords(d.at)}`).join(", ")} (read one for its run)`]), ...(others.length === 0 ? [] : [`(Any on another environment is a file there: ${others.join(", ")})`])].join("\n"));
  }
  const id = words("id");
  if (id === "") return fail("Name the routine: its id, from list.");
  const runLines = (runs: ReturnType<typeof routines.runs>["runs"]) => runs.map((r) => `- ${timeWords(r.startedAt)} · ${outcomeWord(r.outcome)} · session ${r.session}${r.summary === undefined ? "" : ` · ${quoted(r.summary, 300)}`}`).join("\n");
  const gone = doing === "read" ? routines.done(caller.bot).find((d) => d.id === id) : undefined;
  if (gone !== undefined) return yes(`${id} ${quoted(gone.name, 200)} ran once and is gone from your list.\n${runLines(routines.runs(id, { limit: 10 }).runs)}`);
  const { routine, instructions } = routines.read(id, caller.bot);
  // What the person set is theirs: outside their own turn it is neither changed nor taken away.
  // One whose purpose is gone it may pause, with why: that stands in the conversation, whatever else it says.
  if (doing === "pause" && routine.own === undefined && caller.person?.() === false && routine.state !== "paused") {
    const why = words("why").replace(/\s+/g, " ").slice(0, 300).toWellFormed();
    if (why === "") return fail(`The person set ${quoted(routine.name, 200)}. Pause it only when what it was for is gone, and say why in \`why\`, in half a sentence: they read it in your conversation.`);
    return yes(`Paused. The person reads in your conversation that you did, and why; don't tell them again.\n${lineOf(await routines.pauseFor(id, caller.bot, why), deps)}`);
  }
  if (doing !== "read" && routine.own === undefined && caller.person?.() === false) return fail(`The person set ${quoted(routine.name, 200)}, so it is theirs to ${doing}. ${caller.unasked?.() === true ? "Ask them in your message" : "Say in your report"} whether to ${doing} it.`);
  if (doing === "read") {
    const { runs, next } = routines.runs(id, { limit: 10 });
    return yes([lineOf(routine, deps), `What each run is told:\n${instructions.trim()}`, runs.length === 0 ? (routines.running(id) ? "Its first run is going on now." : "It hasn't run yet.")
      : `Its runs, the latest first:\n${runLines(runs)}${next === undefined ? "" : "\n(older runs are not shown)"}`].join("\n\n"));
  }
  if (doing === "remove") {
    await routines.remove(id);
    return yes(`Removed the routine ${id} (${quoted(routine.name, 200)}) and its list of runs.`);
  }
  if (doing === "pause") return yes(`Paused.\n${lineOf(await routines.edit(id, caller.bot, { paused: true }), deps)}`);
  const set = Object.fromEntries((["name", "schedule", "instructions", "model", "effort"] as const).flatMap((k) => (words(k) === "" ? [] : [[k, words(k)]])));
  const chat = typeof i["chat"] === "boolean" ? { chat: i["chat"] } : {};
  if (Object.keys(set).length === 0 && i["chat"] === undefined && routine.state !== "paused") return fail("Name what changes: name, schedule, instructions, chat, model or effort.");
  if (routine.own !== undefined && set["schedule"] !== undefined) { const why = tooOften(set["schedule"] as string, deps, caller.bot, routines.file(id)?.timezone); if (why !== undefined) return fail(why); }
  // A run that works at a lower level than the routine changes nothing of what the routine does at its own.
  const mine = caller.level?.();
  if (mine !== undefined && levelAbove(routine.level as Level, mine)) return fail(`Not changed: the routine works at ${routine.level}, above the level you work at now (${mine}).`);
  const changed = await routines.edit(id, caller.bot, { ...set, ...chat, ...(routine.state === "paused" ? { paused: false } : {}), ...(caller.unasked?.() === true ? { unasked: true as const } : {}) });
  const cost = set["schedule"] !== undefined || chat.chat === true || set["model"] !== undefined ? costOf(deps, caller.bot, id) : undefined;
  return yes(`Changed.\n${lineOf(changed, deps)}${cost === undefined ? "" : `\n${cost}`}`);
}

function costOf(deps: RoutineToolDeps, bot: string, id: string): string | undefined {
  const r = deps.routines.file(id), spec = r?.triggers.flatMap((t) => (t.type === "schedule" && "parsed" in t ? [t.parsed] : []))[0];
  return r?.chat === true && spec !== undefined ? deps.copyCost?.(bot, spec, r.model) : undefined;
}

/** Why a schedule is too close together for a routine the bot makes by itself. */
function tooOften(schedule: string, deps: RoutineToolDeps, _bot: string, timezone?: string): string | undefined {
  let close = false;
  try {
    const spec = parseWhen(deps.routines.fixed(schedule, timezone));
    if (spec.kind === "interval") close = spec.ms < OWN_EVERY_MS;
    else if (spec.kind === "cron") { const now = Date.now(), fires = firesBetween(spec, now, now + 8 * 24 * 3_600_000, timezone ?? "UTC", 200); close = fires.some((at, n) => n > 0 && at - fires[n - 1]! < OWN_EVERY_MS); }
  } catch { return undefined; }
  return close ? `One you make by yourself runs every ${OWN_EVERY_MS / 60_000} minutes at most. To wait for a command, a build or a page to change, run a command in the background instead: its end wakes you.` : undefined;
}

/** The triggers plugins add, in their own words. */
function offeredWords(offered: ReturnType<RoutineEngine["triggersOffered"]>): string {
  return offered.map((t) => {
    const fields = Object.entries((t.fields?.["properties"] ?? {}) as Record<string, { description?: unknown }>), must = Array.isArray(t.fields?.["required"]) ? t.fields!["required"] as unknown[] : [];
    return `${t.title}: \`{ "type": "${t.type}"${fields.map(([k]) => `, "${k}"${must.includes(k) ? "" : "?"}: …`).join("")} }\`. ${fields.map(([k, f]) => `\`${k}\`: ${String(f.description ?? "")}`).join(" ")}`;
  }).join("\n").slice(0, 4_000);
}

export function routineToolDef(deps: RoutineToolDeps, caller: RoutineCaller): CoreToolDef {
  const offered = deps.routines.triggersOffered();
  return {
    name: "Routine",
    description: [
      "Routines are how you come back to something by yourself: saved instructions that run later beside your conversation, in a side thread of yours, once or again and again. `list` them,",
      "`read` one with its last runs, `create`, `change`, `pause` (a change starts it again) or `remove` one.\n\n",
      "When: `in 20m`, or `at` a day and time (`at <YYYY-MM-DD HH:MM>`, the person's time) for once (a reminder, a look at something later; it goes from the list when it has run), `every 6h` or a 5-field cron like",
      "`0 8 * * 1-5` for what recurs. A reminder the person asks for is always one that runs once.\n\n",
      ...(offered.length === 0 ? [] : ["To hear when something happens (a web page that changes), give `trigger` instead of a schedule: it costs nothing until it does.\n\n"]),
      ...(deps.mayOwn?.(caller.bot) === false ? ["Make one only when the person asks for it: they turned off that you start things by yourself.\n\n"] : ["Make them unasked too, wherever something recurs or is worth another look: a price, a delivery, a date that comes up, something the person said they would do. Give the reason in `own` and",
      `tell them in half a sentence; don't ask first. At most ${OWN_MOST} of these at a time, every ${OWN_EVERY_MS / 60_000} minutes at the closest. None for what you can do now, for a command or an agent that`,
      "is running (its end wakes you anyway), or just to be busy. Remove your own as soon as nobody needs them; one the person set or asked for you leave alone unless they say so; when what it was for is gone, pause it, with `why`.\n\n"]),
      "A run begins as a copy of this conversation as it is then, on your own model, so it knows everything you know. What it does stays in the side thread; only its report comes back to you, for you alone:",
      "you tell the person what matters in your own words, or nothing. A run with nothing to say isn't reported at all.",
      "Set `chat` to false for a watch that will mostly find nothing and for work that needs nothing said here: its instructions are then all it knows, and a run that brings nothing costs a fraction.",
      "Another `model` only when the work needs a stronger one, or is long and simple enough for a cheaper one: it can't reuse what your model has read of the conversation, so set `chat` to false with it.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        do: { type: "string", enum: [...DOING] },
        id: { type: "string", description: "For read, change, pause and remove: its id, from list." },
        name: { type: "string", description: "For create and change: a short name; it also names the file." },
        instructions: { type: "string", description: "For create and change: what to do when it runs, written to be understood then. A run can't message the person, only report to you: write what it should report and when (\"report what broke and what you did\"), never \"tell the user\"." },
        schedule: { type: "string", description: "For create and change: `in <N><s|m|h|d>` or `at <YYYY-MM-DD HH:MM>` (once), `every <N><s|m|h|d>` or a 5-field cron (again and again)." },
        why: { type: "string", description: "For pause, when the person set it and didn't ask for this: what it was for is gone, in half a sentence they read in your conversation." },
        own: { type: "string", description: "For create, when the person didn't ask for it: why you make it, in one short sentence the person can read." },
        chat: { type: "boolean", description: "For create and change: whether each run begins as a copy of this conversation (default true)." },
        ...(offered.length === 0 ? {} : { trigger: { type: "object", description: `For create, instead of a schedule: something that happens. No model runs until it does.\n${offeredWords(offered)}`, properties: { type: { type: "string", enum: offered.map((t) => t.type) } }, required: ["type"], additionalProperties: true } }),
        webhook: { type: "boolean", description: "For create: also run it when its webhook URL is called (the URL comes back)." },
        environment_id: { type: "string", description: "For create: the environment that runs it, by its environment_id or name; this one by default." },
        timezone: { type: "string", description: "For create: an IANA time zone for the schedule; the user's by default." },
        level: { type: "string", enum: [...LEVELS], description: "Its approval level; the environment's by default. One above the environment's waits for the user's OK. Made while you work at a lower level than the environment, it gets at most yours." },
        missed: { type: "string", enum: ["run-once", "skip"], description: "Runs missed while the environment was off: run once on wake (default) or skip." },
        offline: { type: "string", enum: [...ROUTINES_OFFLINE], description: "A run with no internet: wait and run once when it is back, run on the small local model, or skip; the person's setting by default." },
        model: { type: "string", description: "The model its runs go on (its full tag, such as `anthropic/claude-sonnet-5-5`), stronger or weaker than yours; yours by default. If it isn't available, the run falls back to yours and says so." },
        effort: { type: "string", description: "The effort its runs go on at, with `model` (or at your own model when none is named)." },
      },
      required: ["do"],
      additionalProperties: false,
    },
    run: async (input) => {
      const i = (input ?? {}) as Record<string, unknown>;
      const doing = i["do"] === undefined ? "create" : DOING.find((d) => d === i["do"]);
      if (doing === undefined) return fail(`Routine takes do: ${DOING.join(", ")}.`);
      if (doing !== "create") {
        try { return await ownRoutines(doing, i, deps, caller); }
        catch (err) { return fail(err instanceof Error ? err.message : String(err)); }
      }
      const name = typeof i["name"] === "string" ? i["name"].trim() : "";
      const instructions = typeof i["instructions"] === "string" ? i["instructions"].trim() : "";
      if (name === "" || name.length > 200) return fail("Routine needs a name of at most 200 characters.");
      if (instructions === "") return fail("Routine needs its instructions.");
      let schedule = typeof i["schedule"] === "string" ? i["schedule"].trim() : undefined;
      const webhook = i["webhook"] === true;
      const { type: happens, ...happensWith } = (i["trigger"] !== null && typeof i["trigger"] === "object" && !Array.isArray(i["trigger"]) ? i["trigger"] : {}) as Record<string, unknown>;
      if (i["trigger"] !== undefined && !offered.some((t) => t.type === happens)) return fail(offered.length === 0 ? "No trigger but a schedule or a webhook is on here." : `The trigger's type is one of ${offered.map((t) => t.type).join(", ")}.`);
      if (happens !== undefined && (schedule !== undefined || webhook)) return fail("It has one trigger: `trigger`, or a schedule. Make two routines for both.");
      if (schedule === undefined && !webhook && happens === undefined) return fail("Routine needs a trigger: a schedule, a webhook, or both.");
      // Before anything is written or a key minted: a webhook trigger that can't work here makes nothing.
      if (webhook && !deps.routines.webhooksAvailable()) {
        return fail(`${WEBHOOKS_UNAVAILABLE}, so nothing was created. It can run on a schedule instead: call Routine again with a \`schedule\` and without \`webhook\`.`);
      }
      if (schedule !== undefined) {
        try {
          schedule = deps.routines.fixed(schedule, typeof i["timezone"] === "string" && isTimeZone(i["timezone"]) ? i["timezone"] : undefined);
        } catch (err) {
          return fail(`The schedule doesn't read: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const timezone = typeof i["timezone"] === "string" ? i["timezone"] : undefined;
      if (timezone !== undefined && !isTimeZone(timezone)) return fail(`"${timezone}" isn't a time zone (try Europe/London or America/New_York).`);
      const once = schedule !== undefined && parseWhen(schedule).kind === "once";
      if (once && webhook) return fail("One that runs once has no webhook: make two routines, or give it a schedule that recurs.");
      // Made in a turn nobody asked for, it is the bot's own idea, whether it says so or not.
      const unasked = caller.unasked?.() === true, own = typeof i["own"] === "string" && i["own"].trim() !== "" ? i["own"].trim().replace(/\s+/g, " ").slice(0, 300).toWellFormed() : unasked ? "Its own idea, while it looked for something useful to do." : undefined;
      if (own !== undefined) {
        if (deps.mayOwn?.(caller.bot) === false) return fail("The person has turned off that you start things by yourself, so make this one only if they ask for it.");
        if (deps.routines.list(caller.bot).filter((r) => r.own !== undefined && r.state !== "paused").length >= OWN_MOST) return fail(`You have ${OWN_MOST} routines you made by yourself, which is the most. Remove one nobody needs any more first (list them).`);
        const often = schedule === undefined ? undefined : tooOften(schedule, deps, caller.bot, timezone);
        if (often !== undefined) return fail(often);
      }
      const chat = i["chat"] !== false;
      const asked = typeof i["level"] === "string" ? (i["level"] as Level) : undefined;
      if (asked !== undefined && !(LEVELS as readonly string[]).includes(asked)) return fail(`The level is one of ${LEVELS.join(", ")}.`);
      const missed = i["missed"] === "skip" ? "skip" : "run-once";
      const offline = ROUTINES_OFFLINE.find((r) => r === i["offline"]);
      const model = typeof i["model"] === "string" ? i["model"].trim() : undefined;
      if (model !== undefined && (model === "" || model.length > 256)) return fail("The model is a model tag of at most 256 characters.");
      const effort = typeof i["effort"] === "string" ? i["effort"].trim() : undefined;
      if (effort !== undefined && (effort === "" || effort.length > 128)) return fail("The effort is text of at most 128 characters.");
      const computers = deps.computers();
      const environments = deps.environments ?? PLAIN_ENVIRONMENTS, wanted = environmentOf(i), at = wanted === undefined ? { name: deps.computer } : environments.nameOf(wanted);
      if ("refused" in at) return fail(at.refused);
      const computer = at.name;
      const target = computers.find((c) => c.name === computer) ?? (computer === deps.computer ? { name: deps.computer, level: "ask-risky" as Level } : undefined);
      if (target === undefined) return fail(`There is no environment ${computer}; the environments are ${computers.map((c) => environments.said(c.name)).join(", ")}.`);
      // The run that makes it works at a lower level than this environment: the new one's level stands in its file, so it doesn't follow the environment's.
      const mine = caller.level?.(), here = computers.find((c) => c.name === deps.computer)?.level ?? "ask-risky";
      const level = mine === undefined || !levelAbove(here, mine) ? asked : strictestLevel([asked ?? target.level, mine])!;
      const fileName = routineFileName(name);
      const id = mintRoutineId();
      const text = serializeRoutine({
        id, name, missed, body: instructions, chat, ...(own === undefined ? {} : { own }), ...(unasked ? { unasked: true } : {}),
        triggers: [...(happens === undefined ? [] : [{ type: happens as string, fields: happensWith }]), ...(schedule === undefined ? [] : [{ type: "schedule" as const, spec: schedule }]), ...(webhook ? [{ type: "webhook" as const }] : [])],
        ...(level === undefined ? {} : { level }), ...(timezone === undefined ? {} : { timezone }),
        ...(offline === undefined ? {} : { offline }),
        ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }),
      });
      if (!parseRoutine(text, fileName).ok) return fail("The routine couldn't be written as a file.");
      const treePath = `home/${target.name}/.moss/routines/${botSegment(caller.bot)}/${fileName}.md`;
      const notes: string[] = [];
      // Last before it is written: what would never start it makes nothing, and the bot hears why.
      if (happens !== undefined) {
        try { const said = await deps.routines.checkTrigger(happens as string, happensWith); if (said.summary !== undefined) notes.push(`${said.summary}.`); if (said.says !== undefined) notes.push(said.says.slice(0, 1_500)); }
        catch (err) { return fail(`The routine wasn't created. ${err instanceof Error ? err.message : String(err)}`); }
      }
      let next: number | undefined;
      try {
        if (target.name === deps.computer) {
          const path = routineFilePath(deps.home, caller.bot, fileName);
          if (existsSync(path)) return fail(`${treePath} exists already; edit it with your file tools, or choose another name.`);
          mkdirSync(dirname(path), { recursive: true });
          writeFileSync(path, text, { flag: "wx" });
          await deps.routines.rescan();
          next = schedule === undefined ? undefined : deps.routines.get(id)?.nextRunAt;
          // The file is there now: a URL that can't be had yet is said as such, never as a routine that wasn't created.
          if (webhook) {
            const hook = await deps.routines.webhook(id).then((h) => h.url, (err: unknown) => err instanceof Error ? err : new Error(String(err)));
            notes.push(typeof hook === "string"
              ? `Its webhook URL is ${hook}; its key never reaches you.`
              : `It has no webhook URL yet (${hook.message})${schedule === undefined ? "" : "; it runs on its schedule meanwhile"}.`);
          }
        } else {
          if (!deps.writeRemote) return fail(`This environment can't reach ${target.name}'s files yet; create the routine here, or on ${target.name}.`);
          await deps.writeRemote(target.name, treePath, text);
          if (webhook) notes.push(`${target.name} gives its webhook URL once it loads the file.`);
        }
      } catch (err) {
        return fail(`The routine wasn't created: ${err instanceof Error ? err.message : String(err)}${isContractError(err) ? ` (${err.code})` : ""}`);
      }
      const cost = target.name === deps.computer ? costOf(deps, caller.bot, id) : undefined;
      if (cost !== undefined) notes.push(cost);
      if (level !== undefined && levelAbove(level, target.level)) notes.push(`It asks for ${level}, above ${target.name}'s level (${target.level}): it waits for the user's OK on a card before it runs at it.`);
      if (level !== asked && level === mine) notes.push(`It runs at ${level}, the level you work at now.`);
      return { text: [`Created the routine ${id} in ${treePath}, run by ${environments.said(target.name)}.`, ...(next === undefined ? [] : [`It runs next at ${timeWords(next)}.`]), ...notes].join(" "), isError: false };
    },
  };
}
