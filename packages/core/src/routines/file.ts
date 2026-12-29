// A routine is a file (spec §7 "A routine is a file"): Markdown with frontmatter, whose body is the instructions.
// Owner: lane D.
//
// It lives at `home/<Computer>/.moss/routines/<bot>/<name>.md` in the folder tree, which before C5 is
// `<home>/routines/<bot>/<name>.md` on the computer that holds it; that computer runs it. The folder names the bot.
//
// ```markdown
// ---
// id: r_7k2m9q4x1c8v
// name: Morning brief
// triggers:
//   - schedule: "0 8 * * 1-5"
//   - webhook: true
// thread: fork            # main: in the bot's conversation; fork: beside it, as a copy of it; new: beside it, knowing only what stands below
// ---
// Read my inbox and post a short brief.
// ```
//
// * **The id** is what the same-id rule and the webhook URL use; a file without one gets one when it is loaded.
// * **Secrets stay out:** a webhook's key lives in the credential store, never in the file.
// * A trigger of a plugin's type (`triggers` point) is `{ type: <its type>, …its fields }`.
// * **`model:`, `effort:` and `missed:` are a coding routine's alone** (one with an `agent:`). A bot's routine runs as its bot does (the owner, 2026-12-27): in a
//   file from before, those and `offline:` are passed over whatever they say. `chat:` reads as `thread:` (true: fork, else new), an `own:` as `byItself:`, `timezone:` still holds,
//   and so does a `level:` below the environment's, until what the routine does is changed.
import { createHash, randomBytes } from "node:crypto";
import { levelAbove, LEVELS, ROUTINE_THREADS, type Level, type RoutineThread } from "@waifucave/moss-protocol";
import { joinFrontmatter, keyRange, splitFrontmatter } from "../runtime-sdk/host/run-home/frontmatter";
import { isTimeZone } from "./zone";
import { parseWhen, type OnceSpec, type WhenSpec } from "./once";

export type MissedRule = "run-once" | "skip";

export type RoutineTrigger =
  | { type: "schedule"; spec: string; parsed: WhenSpec }
  /** `ingress`: the `webhook.ingress` entry it comes in through (an entry id, such as `waifucave`, or a plugin id);
   *  MOSS's own forwarder when left out. */
  | { type: "webhook"; ingress?: string }
  | { type: string; fields: Record<string, unknown> };

export interface RoutineFile {
  id: string;
  name: string;
  triggers: RoutineTrigger[];
  level?: Level;
  timezone?: string;
  missed: MissedRule;
  /** A coding routine's (`code-routines/`): the agent each run starts, on which model and effort, and the folder it works in (a path of the folder tree).
   *  A bot's has none of them. */
  agent?: string;
  model?: string;
  effort?: string;
  folder?: string;
  /** The creator of a routine, a bot id or a coding session id. */
  madeBy?: string;
  /** Where a bot's routine runs, and what it knows there: `ROUTINE_THREADS`. A coding one has none: each of its runs is a session of its own. */
  thread?: RoutineThread;
  /** Its bot made it in a turn nobody asked for: the switch "Starts things by itself" and the limits on such routines are for it, until the person takes it on. */
  byItself?: boolean;
  /** Made in a turn nobody asked for, and not yet seen or changed by the person: its runs are judged as such turns are (`bots/unasked.ts`). */
  unasked?: boolean;
  /** When its one run began: it never runs again, on whatever environment the file is. */
  ran?: string;
  /** Waiting for the user's review (a routine carried over from an earlier install, §12). */
  paused?: boolean;
  /** The instructions. */
  body: string;
}

/** The largest routine file read. */
export const ROUTINE_FILE_MAX_BYTES = 256 * 1024;
export const ROUTINE_TRIGGERS_MAX = 32;

export function mintRoutineId(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  return `r_${[...randomBytes(12)].map((b) => alphabet[b % alphabet.length]).join("")}`;
}

export function isRoutineId(id: unknown): id is string {
  return typeof id === "string" && /^r_[a-z0-9]{6,40}$/.test(id);
}

/** The file's hash, which a raised level's OK is bound to (§7). */
export function routineHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export type ParseResult = { ok: true; routine: RoutineFile; minted: boolean } | { ok: false; reason: string };

/** Reads a routine file's text. `fallbackName` is its file name without `.md`. */
export function parseRoutine(text: string, fallbackName: string, stored = false): ParseResult {
  const doc = splitFrontmatter(text);
  if (!doc) return { ok: false, reason: "it has no frontmatter (a `---` block with its triggers)" };
  let meta: unknown;
  try {
    meta = Bun.YAML.parse(doc.lines.join("\n"));
  } catch (err) {
    return { ok: false, reason: `its frontmatter isn't YAML: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (meta === null || meta === undefined) meta = {};
  if (typeof meta !== "object" || Array.isArray(meta)) return { ok: false, reason: "its frontmatter isn't a set of fields" };
  const m = meta as Record<string, unknown>;
  let minted = false;
  let id: unknown = m["id"];
  if (id === undefined) {
    id = mintRoutineId();
    minted = true;
  } else if (!isRoutineId(id)) return { ok: false, reason: `its id "${String(id).slice(0, 60)}" isn't a routine id (r_ and letters and digits)` };
  const name = m["name"] === undefined ? fallbackName : m["name"];
  if (typeof name !== "string" || name.trim() === "" || name.length > 200) return { ok: false, reason: "its name must be text of at most 200 characters" };
  const rawTriggers = m["triggers"] ?? [];
  if (!Array.isArray(rawTriggers)) return { ok: false, reason: "`triggers` must be a list" };
  if (rawTriggers.length > ROUTINE_TRIGGERS_MAX) return { ok: false, reason: `it has more than ${ROUTINE_TRIGGERS_MAX} triggers` };
  const triggers: RoutineTrigger[] = [];
  for (const t of rawTriggers) {
    if (t === null || typeof t !== "object" || Array.isArray(t)) return { ok: false, reason: "each trigger is a set of fields" };
    const tr = t as Record<string, unknown>;
    if (typeof tr["schedule"] === "string") {
      try {
        triggers.push({ type: "schedule", spec: tr["schedule"], parsed: parseWhen(tr["schedule"]) });
      } catch (err) {
        return { ok: false, reason: `its schedule "${tr["schedule"].slice(0, 80)}" doesn't read: ${err instanceof Error ? err.message : String(err)}` };
      }
    } else if (tr["webhook"] === true) {
      const ingress = tr["ingress"];
      if (ingress !== undefined && (typeof ingress !== "string" || !/^[a-z0-9][a-z0-9/._-]{0,127}$/.test(ingress))) return { ok: false, reason: "a webhook's `ingress` names a webhook.ingress entry or its plugin" };
      triggers.push({ type: "webhook", ...(ingress === undefined ? {} : { ingress }) });
    }
    else if (typeof tr["type"] === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(tr["type"])) {
      const { type, ...fields } = tr;
      triggers.push({ type: type as string, fields });
    } else return { ok: false, reason: "a trigger is `schedule: <spec>`, `webhook: true` or `type: <a plugin's trigger type>`" };
  }
  const coding = m["agent"] !== undefined;
  const level = m["level"];
  if (level !== undefined && !(LEVELS as readonly unknown[]).includes(level)) return { ok: false, reason: `its level must be one of ${LEVELS.join(", ")}` };
  const timezone = m["timezone"];
  if (timezone !== undefined && (typeof timezone !== "string" || !isTimeZone(timezone))) return { ok: false, reason: `its time zone "${String(timezone).slice(0, 60)}" isn't one this environment knows` };
  // An older reader neither catches up nor chooses a different model on an
  // unfamiliar policy. Edits patch the original lines, never these fallbacks.
  const future = (v: unknown) => stored && typeof v === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(v);
  let missed = coding ? m["missed"] ?? "run-once" : "skip";
  if (future(missed) && missed !== "run-once") missed = "skip";
  if (missed !== "run-once" && missed !== "skip") return { ok: false, reason: "`missed` is run-once or skip" };
  const model = coding ? m["model"] : undefined, effort = coding ? m["effort"] : undefined;
  if (model !== undefined && (typeof model !== "string" || model.trim() === "" || model.length > 256)) return { ok: false, reason: "its `model` is a model tag of at most 256 characters" };
  if (effort !== undefined && (typeof effort !== "string" || effort.trim() === "" || effort.length > 128)) return { ok: false, reason: "its `effort` is text of at most 128 characters" };
  const own = (key: string, max: number) => (typeof m[key] === "string" && m[key].trim() !== "" && m[key].length <= max ? { [key]: m[key].trim() } : {});
  const thread = coding ? undefined : m["thread"] ?? (m["chat"] === true ? "fork" : "new");
  // (One a later MOSS knows and this one doesn't: beside the conversation, knowing nothing of it, reads and says least.)
  if (thread !== undefined && !future(thread) && !(ROUTINE_THREADS as readonly unknown[]).includes(thread)) return { ok: false, reason: `\`thread\` is ${ROUTINE_THREADS.join(", ")}` };
  const ran = m["ran"] instanceof Date ? m["ran"].toISOString() : m["ran"];
  const paused = m["paused"];
  if (paused !== undefined && typeof paused !== "boolean") return { ok: false, reason: "`paused` is true or false" };
  const body = doc.body.replace(/^\r?\n/, "");
  return {
    ok: true, minted,
    routine: {
      id: id as string, name: name.trim(), triggers, missed,
      ...(level === undefined ? {} : { level: level as Level }),
      ...(timezone === undefined ? {} : { timezone: timezone as string }),
      ...(model === undefined ? {} : { model: model as string }),
      ...(effort === undefined ? {} : { effort: effort as string }),
      ...own("agent", 128), ...own("folder", 4096), ...own("madeBy", 200),
      ...(thread === undefined ? {} : { thread: ROUTINE_THREADS.find((t) => t === thread) ?? "new" }),
      ...(!coding && (m["byItself"] === true || typeof m["own"] === "string") ? { byItself: true } : {}),
      ...(m["unasked"] === true ? { unasked: true } : {}),
      ...(typeof ran === "string" && ran.trim() !== "" ? { ran: ran.trim().slice(0, 64) } : {}),
      ...(paused === true ? { paused: true } : {}),
      body,
    },
  };
}

const q = (s: string) => JSON.stringify(s);

/** Writes a routine as its file (`CreateRoutine`, a routine made by hand, a migration). */
export function serializeRoutine(r: Omit<RoutineFile, "triggers"> & { triggers: (Omit<Extract<RoutineTrigger, { type: "schedule" }>, "parsed"> | { type: "webhook"; ingress?: string } | { type: string; fields: Record<string, unknown> })[] }): string {
  const lines = [`id: ${r.id}`, `name: ${q(r.name)}`, "triggers:"];
  if (r.triggers.length === 0) lines[lines.length - 1] = "triggers: []";
  for (const t of r.triggers) {
    if (t.type === "schedule" && "spec" in t) lines.push(`  - schedule: ${q(t.spec)}`);
    else if (t.type === "webhook") {
      lines.push("  - webhook: true");
      if ("ingress" in t && typeof t.ingress === "string") lines.push(`    ingress: ${q(t.ingress)}`);
    }
    else if ("fields" in t) lines.push(`  - ${JSON.stringify({ type: t.type, ...t.fields })}`);
  }
  if (r.level !== undefined) lines.push(`level: ${r.level}`);
  if (r.timezone !== undefined) lines.push(`timezone: ${q(r.timezone)}`);
  if (r.model !== undefined) lines.push(`model: ${q(r.model)}`);
  if (r.effort !== undefined) lines.push(`effort: ${q(r.effort)}`);
  if (r.agent !== undefined) lines.push(`agent: ${q(r.agent)}`);
  if (r.folder !== undefined) lines.push(`folder: ${q(r.folder)}`);
  if (r.madeBy !== undefined) lines.push(`madeBy: ${q(r.madeBy)}`);
  if (r.thread !== undefined) lines.push(`thread: ${r.thread}`);
  if (r.byItself === true) lines.push("byItself: true");
  if (r.unasked === true) lines.push("unasked: true");
  if (r.agent !== undefined) lines.push(`missed: ${r.missed}`);
  if (r.paused === true) lines.push("paused: true");
  return joinFrontmatter({ lines, body: `\n${r.body.trimEnd()}\n`, newline: "\n" });
}

/** What the user's `routine.edit` and the bot's `EditRoutine` change (§7). `model`, `effort`, `agent`, `folder`, `level`: a coding routine's; a string sets one in
 *  the file, null takes it out. For a bot's routine, for which an app from before 2026-12-27 still sends some, they change nothing. */
export interface RoutinePatch {
  name?: string;
  schedule?: string;
  /** What starts it from now on, alone, instead of whatever did: `schedule` (its `spec`), `webhook`, or a plugin's type with its fields. */
  trigger?: { type: string; fields: Record<string, unknown> };
  instructions?: string;
  paused?: boolean;
  thread?: RoutineThread;
  model?: string | null;
  effort?: string | null;
  agent?: string;
  folder?: string;
  level?: Level;
  /** A bot's: the change is made inside a run that works at this level, below its environment's. What the routine does then stays at that at most. */
  heldAt?: Level;
  /** null: the person took it on, or saw it. */
  byItself?: null;
  unasked?: true | null;
}

/** The file name a routine's name gives (`RoutineEngine.create`): lower-case letters, digits and dashes only, so it
 *  never leaves the bot's folder. */
export function routineFileName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "routine";
}

/** A routine's file text with the user's patch applied, changing ONLY the fields the patch names, in place: every other
 *  line of the frontmatter (comments, keys this build doesn't know, their order, the other triggers) and, unless the
 *  instructions change, the body stay byte for byte. The id stays (the webhook URL and its key, kept in the credential
 *  store, hang off it); a schedule is validated as a new one's is. A schedule change needs to know which trigger
 *  it means: a routine with more than one schedule, or one written in a form this can't change in place, is refused with
 *  "edit the file", while its name, instructions and pause still change. The result is read again, and anything but the
 *  named fields read differently is refused rather than written. */
export function patchRoutine(text: string, fallbackName: string, patch: RoutinePatch): { ok: true; text: string; routine: RoutineFile } | { ok: false; reason: string } {
  const parsed = parseRoutine(text, fallbackName, true);
  if (!parsed.ok) return parsed;
  if (parsed.minted) return { ok: false, reason: "the file has no id yet; it gets one when it is loaded" };
  const r = parsed.routine;
  if (r.agent === undefined) { const { model: _model, effort: _effort, agent: _agent, folder: _folder, level: _level, ...rest } = patch; patch = rest; }
  const doc = splitFrontmatter(text)!;
  const lines = [...doc.lines];
  let body = doc.body;
  const editFile = "edit the routine's file to change it";
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name === "" || name.length > 200) return { ok: false, reason: "a routine's name is text of at most 200 characters" };
    const at = keyRange(lines, "name");
    const line = `name: ${q(name)}`;
    if (at === undefined) {
      const id = keyRange(lines, "id");
      lines.splice(id === undefined ? 0 : id[1], 0, line);
    } else lines.splice(at[0], at[1] - at[0], `${line}${trailingComment(lines[at[0]]!)}`);
  }
  if (patch.instructions !== undefined) {
    const instructions = patch.instructions.trim();
    if (instructions === "") return { ok: false, reason: "a routine needs its instructions" };
    const lead = /^(?:\r?\n)*/.exec(body)?.[0] ?? "";
    body = `${lead}${instructions.split(/\r?\n/).join(doc.newline)}${doc.newline}`;
  }
  if (patch.paused !== undefined) {
    const at = keyRange(lines, "paused");
    if (patch.paused) {
      if (at === undefined) lines.push("paused: true");
      else lines.splice(at[0], at[1] - at[0], `paused: true${trailingComment(lines[at[0]]!)}`);
    } else if (at !== undefined) lines.splice(at[0], at[1] - at[0]);
  }
  const drop = (key: string): void => { const at = keyRange(lines, key); if (at !== undefined) lines.splice(at[0], at[1] - at[0]); };
  if (patch.thread !== undefined) {
    const at = keyRange(lines, "thread");
    if (at === undefined) lines.push(`thread: ${patch.thread}`);
    else lines.splice(at[0], at[1] - at[0], `thread: ${patch.thread}${trailingComment(lines[at[0]]!)}`);
    drop("chat");
  }
  // What a bot's routine does or when is changed: a level of its own from before goes, and a schedule is in the person's own time zone from now on.
  const does = patch.schedule !== undefined || patch.trigger !== undefined || patch.instructions !== undefined || patch.thread !== undefined;
  const held = patch.heldAt === undefined ? undefined : r.level !== undefined && !levelAbove(r.level, patch.heldAt) ? r.level : patch.heldAt;
  if (r.agent === undefined && does) { drop("level"); if (held !== undefined) lines.push(`level: ${held}`); }
  if (r.agent === undefined && (patch.schedule !== undefined || patch.trigger !== undefined)) drop("timezone");
  if (patch.byItself === null) { drop("byItself"); drop("own"); }
  if (patch.unasked !== undefined) {
    const at = keyRange(lines, "unasked");
    if (at !== undefined) lines.splice(at[0], at[1] - at[0]);
    if (patch.unasked === true) lines.push("unasked: true");
  }
  // Another moment for one that ran: it is to run then.
  if (patch.schedule !== undefined || patch.trigger !== undefined) {
    const at = keyRange(lines, "ran");
    if (at !== undefined) lines.splice(at[0], at[1] - at[0]);
  }
  // Set or taken out in place like `paused` above.
  for (const [key, value, max] of [["model", patch.model, 256], ["effort", patch.effort, 128], ["agent", patch.agent, 128], ["folder", patch.folder, 4096], ["level", patch.level, 16]] as const) {
    if (value === undefined) continue;
    const at = keyRange(lines, key);
    if (value === null) {
      if (at !== undefined) lines.splice(at[0], at[1] - at[0]);
      continue;
    }
    const v = value.trim();
    if (v === "" || v.length > max) return { ok: false, reason: `a routine's ${key} is text of at most ${max} characters` };
    if (at === undefined) lines.push(`${key}: ${q(v)}`);
    else lines.splice(at[0], at[1] - at[0], `${key}: ${q(v)}${trailingComment(lines[at[0]]!)}`);
  }
  if (patch.trigger !== undefined) {
    const at = keyRange(lines, "triggers"), now = ["triggers:", patch.trigger.type === "schedule" ? `  - schedule: ${q(String(patch.trigger.fields["spec"]))}` : patch.trigger.type === "webhook" ? "  - webhook: true" : `  - ${JSON.stringify({ type: patch.trigger.type, ...patch.trigger.fields })}`];
    if (at === undefined) lines.push(...now); else lines.splice(at[0], at[1] - at[0], ...now);
  } else if (patch.schedule !== undefined) {
    const schedule = patch.schedule.trim();
    try {
      parseWhen(schedule);
    } catch (err) {
      return { ok: false, reason: `the schedule doesn't read: ${err instanceof Error ? err.message : String(err)}` };
    }
    const schedules = r.triggers.filter((t) => t.type === "schedule").length;
    if (schedules > 1) return { ok: false, reason: `the routine has ${schedules} schedules, and a change can't say which one it means: ${editFile}` };
    const at = keyRange(lines, "triggers");
    if (schedules === 1) {
      const items = at === undefined ? [] : lines.map((l, i) => ({ l, i })).filter(({ l, i }) => i >= at[0] && i < at[1] && /^\s*-\s*schedule\s*:/.test(l));
      if (items.length !== 1) return { ok: false, reason: `its schedule isn't written as one \`- schedule:\` line: ${editFile}` };
      const { l, i } = items[0]!;
      const head = /^(\s*-\s*schedule\s*:\s*)/.exec(l)![1]!;
      lines[i] = `${head}${q(schedule)}${trailingComment(l)}`;
    } else if (at === undefined) {
      lines.push("triggers:", `  - schedule: ${q(schedule)}`);
    } else if (/^triggers\s*:\s*\[\s*\]\s*(#.*)?$/.test(lines[at[0]]!)) {
      lines.splice(at[0], 1, `triggers:${trailingComment(lines[at[0]]!)}`, `  - schedule: ${q(schedule)}`);
    } else if (/^triggers\s*:\s*(#.*)?$/.test(lines[at[0]]!)) {
      const item = lines.slice(at[0] + 1, at[1]).find((x) => /^\s*-/.test(x));
      const indent = item === undefined ? "  " : /^(\s*)/.exec(item)![1]!;
      lines.splice(at[0] + 1, 0, `${indent}- schedule: ${q(schedule)}`);
    } else return { ok: false, reason: `its triggers aren't written as a list of lines: ${editFile}` };
  }
  const out = joinFrontmatter({ lines, body, newline: doc.newline });
  const again = parseRoutine(out, fallbackName, true);
  if (!again.ok) return { ok: false, reason: `the change wouldn't read as a routine (${again.reason}): ${editFile}` };
  // What the patch didn't name reads exactly as before; what it named reads as asked.
  const n = again.routine;
  const want = {
    id: r.id, missed: r.missed, level: r.agent === undefined && does ? held : patch.level ?? r.level, madeBy: r.madeBy,
    timezone: r.agent === undefined && (patch.schedule !== undefined || patch.trigger !== undefined) ? undefined : r.timezone,
    model: patch.model === undefined ? r.model : patch.model === null ? undefined : patch.model.trim(),
    effort: patch.effort === undefined ? r.effort : patch.effort === null ? undefined : patch.effort.trim(),
    agent: patch.agent === undefined ? r.agent : patch.agent.trim(), folder: patch.folder === undefined ? r.folder : patch.folder.trim(),
    name: patch.name === undefined ? r.name : patch.name.trim(),
    paused: patch.paused ?? r.paused === true, thread: patch.thread ?? r.thread, byItself: patch.byItself === null ? undefined : r.byItself,
    unasked: patch.unasked === undefined ? r.unasked : patch.unasked ?? undefined, ran: patch.schedule === undefined && patch.trigger === undefined ? r.ran : undefined,
    body: patch.instructions === undefined ? r.body : n.body,
    triggers: patch.trigger !== undefined ? [patch.trigger.type === "webhook" ? { type: "webhook" } : patch.trigger.type === "schedule" ? { type: "schedule", spec: patch.trigger.fields["spec"] } : { type: patch.trigger.type, fields: patch.trigger.fields }] : r.triggers.map((t) => (t.type === "schedule" && "spec" in t && patch.schedule !== undefined ? { type: "schedule", spec: patch.schedule.trim() } : triggerKey(t))),
  };
  const got = { id: n.id, missed: n.missed, level: n.level, madeBy: n.madeBy, timezone: n.timezone, model: n.model, effort: n.effort, agent: n.agent, folder: n.folder, name: n.name, paused: n.paused === true, thread: n.thread, byItself: n.byItself, unasked: n.unasked, ran: n.ran, body: n.body, triggers: n.triggers.map(triggerKey) };
  if (patch.trigger === undefined && patch.schedule !== undefined && !r.triggers.some((t) => t.type === "schedule")) want.triggers.unshift({ type: "schedule", spec: patch.schedule.trim() });
  if (JSON.stringify(want) !== JSON.stringify(got)) return { ok: false, reason: `the change would read as more than it says: ${editFile}` };
  if (patch.instructions !== undefined && n.body.trim() !== patch.instructions.trim()) return { ok: false, reason: `the instructions wouldn't read back as written: ${editFile}` };
  return { ok: true, text: out, routine: n };
}

/** A trigger as compared before and after an edit. */
function triggerKey(t: RoutineTrigger): Record<string, unknown> {
  if (t.type === "schedule" && "spec" in t) return { type: "schedule", spec: t.spec };
  if (t.type === "webhook" && !("fields" in t)) return { type: "webhook", ...("ingress" in t && t.ingress !== undefined ? { ingress: t.ingress } : {}) };
  return { type: t.type, fields: "fields" in t ? t.fields : {} };
}

/** A line's own trailing YAML comment (` # …` after its value), kept when the value changes. */
function trailingComment(line: string): string {
  const m = /\s+#[^"']*$/.exec(line);
  return m === null ? "" : m[0];
}

/** The file with its minted id written in, its other lines as they were (§7 "a file without one gets one"). */
/** The text with `paused: true` in its frontmatter (MOSS pausing it; the user resumes by taking it out). */
export function withPaused(text: string): string {
  const doc = splitFrontmatter(text);
  if (!doc) return text;
  return joinFrontmatter({ ...doc, lines: [...doc.lines.filter((l) => !/^paused\s*:/.test(l)), "paused: true"] });
}

/** The text with the time zone its schedule is read in. */
export function withZone(text: string, zone: string): string {
  const doc = splitFrontmatter(text);
  if (!doc) return text;
  return joinFrontmatter({ ...doc, lines: [...doc.lines.filter((l) => !/^timezone\s*:/.test(l)), `timezone: ${q(zone)}`] });
}

/** The text with the moment its one run began. */
export function withRan(text: string, at: string): string {
  const doc = splitFrontmatter(text);
  if (!doc) return text;
  return joinFrontmatter({ ...doc, lines: [...doc.lines.filter((l) => !/^ran\s*:/.test(l)), `ran: ${q(at)}`] });
}

/** Its one-time trigger, when it has one. */
export function onceOf(r: Pick<RoutineFile, "triggers">): OnceSpec | undefined {
  for (const t of r.triggers) if (t.type === "schedule" && "parsed" in t && t.parsed.kind === "once") return t.parsed;
  return undefined;
}

export function withId(text: string, id: string): string {
  const doc = splitFrontmatter(text);
  if (!doc) return text;
  return joinFrontmatter({ ...doc, lines: [`id: ${id}`, ...doc.lines] });
}

/** What a trigger's values are called where they are ids, by the value: the plugin says it, and the file keeps it as `names` beside them. */
export function namesOf(fields: Record<string, unknown>): Record<string, string> {
  const n = fields["names"];
  return n === null || typeof n !== "object" || Array.isArray(n) ? {}
    : Object.fromEntries(Object.entries(n).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== "").map(([id, name]) => [id, name.replace(/\s+/g, " ").trim().slice(0, 200).toWellFormed()]));
}
/** The fields as somebody reads them: "Anna Example (U0…)". The plugin takes that back too. */
export function namedFields(fields: Record<string, unknown>): Record<string, unknown> {
  const names = namesOf(fields), { names: _names, ...rest } = fields;
  return Object.keys(names).length === 0 ? fields : Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === "string" && Object.hasOwn(names, v) ? `${names[v]} (${v})` : v]));
}
/** The fields to write after the plugin's check: its own where it gave any it can be read by, else as they were written. */
export function checkedFields(typed: Record<string, unknown>, checked: unknown): Record<string, unknown> {
  if (checked === null || typeof checked !== "object" || Array.isArray(checked) || JSON.stringify(checked).length > 16_384) return typed;
  const { type: _type, names: _names, ...fields } = checked as Record<string, unknown>, all = namesOf(checked as Record<string, unknown>), values = new Set(Object.values(fields));
  const names = Object.fromEntries(Object.entries(all).filter(([id]) => values.has(id)));
  return { ...fields, ...(Object.keys(names).length === 0 ? {} : { names }) };
}
/** A short summary of a trigger, for `RoutineView.triggers`. */
export function triggerSummary(t: RoutineTrigger): { type: string; summary: string } {
  if (t.type === "schedule" && "spec" in t) return { type: "schedule", summary: t.spec };
  if (t.type === "webhook") return { type: "webhook", summary: `a webhook URL with its key${"ingress" in t && typeof t.ingress === "string" ? `, through ${t.ingress}` : ""}` };
  return { type: t.type, summary: JSON.stringify("fields" in t ? namedFields(t.fields) : {}).slice(0, 500) };
}
