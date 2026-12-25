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
import { parseSpec } from "./spec";
import { isTimeZone } from "./zone";

export interface RoutineToolDeps {
  home: string;
  /** This computer's name. */
  computer: string;
  routines: Pick<RoutineEngine, "rescan" | "webhook" | "get" | "webhooksAvailable" | "list" | "read" | "edit" | "runs" | "remove" | "running">;
  /** The computers a routine may go to, and each one's level (lane J's registry). */
  computers(): { name: string; level: Level }[];
  environments?: EnvironmentNames;
  /** Writes a file on another computer through the folder tree (lane J's); without it, routines go here only. */
  writeRemote?(computer: string, treePath: string, text: string): Promise<void>;
}

function fail(text: string): { text: string; isError: true } {
  return { text, isError: true };
}

const DOING = ["list", "read", "create", "change", "pause", "remove"] as const;

const quoted = (text: string, max: number) => JSON.stringify(text.length > max ? `${text.slice(0, max)}…` : text);

function lineOf(r: RoutineView, deps: RoutineToolDeps): string {
  const last = deps.routines.runs(r.id, { limit: 1 }).runs[0];
  return `- ${[
    r.id, quoted(r.name, 200), `on ${(deps.environments ?? PLAIN_ENVIRONMENTS).said(r.computer)}`, ...r.triggers.map((t) => t.summary), r.state, `level ${r.level}`,
    ...(r.model === undefined ? [] : [`model ${r.model}${r.effort === undefined ? "" : ` ${r.effort}`}`]), ...(deps.routines.running(r.id) ? ["running now"] : []),
    ...(r.nextRunAt === undefined ? [] : [`next ${timeWords(r.nextRunAt)}`]), ...(last === undefined ? [] : [`last ${timeWords(last.startedAt)}, ${outcomeWord(last.outcome)}`]),
  ].join(" · ")}`;
}

/** Everything but making one: the bot's own routines on this environment, by their ids. */
async function ownRoutines(doing: Exclude<(typeof DOING)[number], "create">, i: Record<string, unknown>, deps: RoutineToolDeps, caller: { bot: string; level?: () => Level | undefined }): Promise<{ text: string; isError: boolean }> {
  const { routines } = deps, words = (k: string) => (typeof i[k] === "string" ? (i[k] as string).trim() : ""), yes = (text: string) => ({ text, isError: false });
  // (Their files are the whole of those elsewhere: no other environment's engine is asked for its times.)
  const others = deps.computers().filter((c) => c.name !== deps.computer).map((c) => `home/${c.name}/.moss/routines/${botSegment(caller.bot)}/`);
  if (doing === "list") {
    const mine = routines.list(caller.bot);
    return yes([...(mine.length === 0 ? ["You have no routine on this environment."] : mine.map((r) => lineOf(r, deps))), ...(others.length === 0 ? [] : [`(Any on another environment is a file there: ${others.join(", ")})`])].join("\n"));
  }
  const id = words("id");
  if (id === "") return fail("Name the routine: its id, from list.");
  const { routine, instructions } = routines.read(id, caller.bot);
  if (doing === "read") {
    const { runs, next } = routines.runs(id, { limit: 10 });
    return yes([lineOf(routine, deps), `What each run is told:\n${instructions.trim()}`, runs.length === 0 ? (routines.running(id) ? "Its first run is going on now." : "It hasn't run yet.")
      : `Its runs, the latest first:\n${runs.map((r) => `- ${timeWords(r.startedAt)} · ${outcomeWord(r.outcome)} · session ${r.session}${r.summary === undefined ? "" : ` · ${quoted(r.summary, 300)}`}`).join("\n")}${next === undefined ? "" : "\n(older runs are not shown)"}`].join("\n\n"));
  }
  if (doing === "remove") {
    await routines.remove(id);
    return yes(`Removed the routine ${id} (${quoted(routine.name, 200)}) and its list of runs.`);
  }
  if (doing === "pause") return yes(`Paused.\n${lineOf(await routines.edit(id, caller.bot, { paused: true }), deps)}`);
  const set = Object.fromEntries((["name", "schedule", "instructions", "model", "effort"] as const).flatMap((k) => (words(k) === "" ? [] : [[k, words(k)]])));
  if (Object.keys(set).length === 0 && routine.state !== "paused") return fail("Name what changes: name, schedule, instructions, model or effort.");
  // A run that works at a lower level than the routine changes nothing of what the routine does at its own.
  const mine = caller.level?.();
  if (mine !== undefined && levelAbove(routine.level as Level, mine)) return fail(`Not changed: the routine works at ${routine.level}, above the level you work at now (${mine}).`);
  return yes(`Changed.\n${lineOf(await routines.edit(id, caller.bot, { ...set, ...(routine.state === "paused" ? { paused: false } : {}) }), deps)}`);
}

export function routineToolDef(deps: RoutineToolDeps, caller: { bot: string; /** The level of the routine's run that calls, now. */ level?: () => Level | undefined }): CoreToolDef {
  return {
    name: "Routine",
    description: [
      "Your routines. `list` them, `read` one with its last runs, `create` one, `change` one, `pause` one (a change starts it again) or `remove` one; one on another",
      "environment you change as its file there. A routine is saved instructions that run in a side thread of yours when a trigger fires, on a schedule",
      "(`every 15m`, or a 5-field cron like `0 8 * * 1-5`, in the routine's time zone) or when its webhook URL is called.",
      "Choose the environment that runs it: a routine that must always run belongs on an always-on environment, such as a",
      "cloud computer. Its report comes to you as a notification only you see, and you tell the person about it in",
      "your own words — or, when it holds nothing the person needs to know, you end that turn saying nothing at all",
      "and nothing appears in the conversation (write that wish into the routine's instructions yourself when you",
      "make one, such as: if nothing new was found, don't reply). You may name a model (and effort) for its runs — a stronger or a weaker one than yours — by",
      "giving `model`; without one it runs on your own model.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        do: { type: "string", enum: [...DOING] },
        id: { type: "string", description: "For read, change, pause and remove: its id, from list." },
        name: { type: "string", description: "For create and change: a short name; it also names the file." },
        instructions: { type: "string", description: "For create and change: what to do when it runs, written to stand on its own." },
        schedule: { type: "string", description: "For create and change: when it runs: `every <N><s|m|h|d>` or a 5-field cron." },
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
      const schedule = typeof i["schedule"] === "string" ? i["schedule"].trim() : undefined;
      const webhook = i["webhook"] === true;
      if (schedule === undefined && !webhook) return fail("Routine needs a trigger: a schedule, a webhook, or both.");
      // Before anything is written or a key minted: a webhook trigger that can't work here makes nothing.
      if (webhook && !deps.routines.webhooksAvailable()) {
        return fail(`${WEBHOOKS_UNAVAILABLE}, so nothing was created. It can run on a schedule instead: call Routine again with a \`schedule\` and without \`webhook\`.`);
      }
      if (schedule !== undefined) {
        try {
          parseSpec(schedule);
        } catch (err) {
          return fail(`The schedule doesn't read: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const timezone = typeof i["timezone"] === "string" ? i["timezone"] : undefined;
      if (timezone !== undefined && !isTimeZone(timezone)) return fail(`"${timezone}" isn't a time zone (try Europe/London or America/New_York).`);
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
        id, name, missed, body: instructions,
        triggers: [...(schedule === undefined ? [] : [{ type: "schedule" as const, spec: schedule }]), ...(webhook ? [{ type: "webhook" as const }] : [])],
        ...(level === undefined ? {} : { level }), ...(timezone === undefined ? {} : { timezone }),
        ...(offline === undefined ? {} : { offline }),
        ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }),
      });
      if (!parseRoutine(text, fileName).ok) return fail("The routine couldn't be written as a file.");
      const treePath = `home/${target.name}/.moss/routines/${botSegment(caller.bot)}/${fileName}.md`;
      const notes: string[] = [];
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
      if (level !== undefined && levelAbove(level, target.level)) notes.push(`It asks for ${level}, above ${target.name}'s level (${target.level}): it waits for the user's OK on a card before it runs at it.`);
      if (level !== asked && level === mine) notes.push(`It runs at ${level}, the level you work at now.`);
      return { text: [`Created the routine ${id} in ${treePath}, run by ${environments.said(target.name)}.`, ...(next === undefined ? [] : [`It runs next at ${timeWords(next)}.`]), ...notes].join(" "), isError: false };
    },
  };
}
