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
// level: ask-risky        # optional: the computer's level when left out
// timezone: Europe/London # optional: the user's zone when left out
// missed: run-once        # or skip: what to do about runs missed while the computer was off
// offline: wait           # or local, skip: what a run does with no internet; the setting when left out
// ---
// Read my inbox and post a short brief.
// ```
//
// * **The id** is what the same-id rule and the webhook URL use; a file without one gets one when it is loaded.
// * **Secrets stay out:** a webhook's key lives in the credential store, never in the file.
// * A trigger of a plugin's type (`triggers` point) is `{ type: <its type>, …its fields }`.
// * **`model:` and `effort:` are a coding routine's alone** (one with an `agent:`). A bot's routine runs on its bot's own (the owner, 2026-12-27), so in its file,
//   where they once could stand, they are passed over whatever they say, and no edit touches or writes them.
import { createHash, randomBytes } from "node:crypto";
import { LEVELS, type Level } from "@waifucave/moss-protocol";
import { joinFrontmatter, keyRange, splitFrontmatter } from "../runtime-sdk/host/run-home/frontmatter";
import { ROUTINES_OFFLINE, type RoutineOffline } from "../local-model/offline";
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
  /** What a run does with no internet: it waits for the connection (and runs once), runs on the local model, or is skipped; absent: the setting
   *  (`localModel.routines`). */
  offline?: RoutineOffline;
  /** A coding routine's (`code-routines/`): the agent each run starts, on which model and effort, and the folder it works in (a path of the folder tree).
   *  A bot's has none of them. */
  agent?: string;
  model?: string;
  effort?: string;
  folder?: string;
  /** The coding session whose agent made a coding routine. */
  madeBy?: string;
  /** A bot's: whether its runs begin as a copy of the conversation as it is then (`true`) or with nothing of it. Absent: nothing, as every routine was. */
  chat?: boolean;
  /** Why its bot made it by itself; absent: the person asked for it, or made it. */
  own?: string;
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
  const level = m["level"];
  if (level !== undefined && !(LEVELS as readonly unknown[]).includes(level)) return { ok: false, reason: `its level must be one of ${LEVELS.join(", ")}` };
  const timezone = m["timezone"];
  if (timezone !== undefined && (typeof timezone !== "string" || !isTimeZone(timezone))) return { ok: false, reason: `its time zone "${String(timezone).slice(0, 60)}" isn't one this environment knows` };
  // An older reader neither catches up nor chooses a different model on an
  // unfamiliar policy. Edits patch the original lines, never these fallbacks.
  const future = (v: unknown) => stored && typeof v === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(v);
  let offline = m["offline"];
  if (future(offline) && !(ROUTINES_OFFLINE as readonly unknown[]).includes(offline)) offline = "wait";
  if (offline !== undefined && !(ROUTINES_OFFLINE as readonly unknown[]).includes(offline)) return { ok: false, reason: "`offline` is wait, local or skip" };
  let missed = m["missed"] ?? "run-once";
  if (future(missed) && missed !== "run-once") missed = "skip";
  if (missed !== "run-once" && missed !== "skip") return { ok: false, reason: "`missed` is run-once or skip" };
  const coding = m["agent"] !== undefined, model = coding ? m["model"] : undefined, effort = coding ? m["effort"] : undefined;
  if (model !== undefined && (typeof model !== "string" || model.trim() === "" || model.length > 256)) return { ok: false, reason: "its `model` is a model tag of at most 256 characters" };
  if (effort !== undefined && (typeof effort !== "string" || effort.trim() === "" || effort.length > 128)) return { ok: false, reason: "its `effort` is text of at most 128 characters" };
  const own = (key: string, max: number) => (typeof m[key] === "string" && m[key].trim() !== "" && m[key].length <= max ? { [key]: m[key].trim() } : {});
  for (const key of ["chat", "unasked"]) if (m[key] !== undefined && typeof m[key] !== "boolean") return { ok: false, reason: `\`${key}\` is true or false` };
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
      ...(offline === undefined ? {} : { offline: offline as RoutineOffline }),
      ...(model === undefined ? {} : { model: model as string }),
      ...(effort === undefined ? {} : { effort: effort as string }),
      ...own("agent", 128), ...own("folder", 4096), ...own("madeBy", 200), ...own("own", 300),
      ...(typeof m["chat"] === "boolean" ? { chat: m["chat"] } : {}),
      ...(m["unasked"] === true ? { unasked: true } : {}),
      ...(typeof ran === "string" && ran.trim() !== "" ? { ran: ran.trim().slice(0, 64) } : {}),
      ...(paused === true ? { paused: true } : {}),
      body,
    },
  };
}

const q = (s: string) => JSON.stringify(s);

/** Writes a routine as its file (the `Routine` tool, a migration). */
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
  if (r.chat !== undefined) lines.push(`chat: ${r.chat}`);
  if (r.own !== undefined) lines.push(`own: ${q(r.own)}`);
  if (r.unasked === true) lines.push("unasked: true");
  lines.push(`missed: ${r.missed}`);
  if (r.offline !== undefined) lines.push(`offline: ${r.offline}`);
  if (r.paused === true) lines.push("paused: true");
  return joinFrontmatter({ lines, body: `\n${r.body.trimEnd()}\n`, newline: "\n" });
}

/** What the user's `routine.edit` changes (§7). `model`/`effort`: a coding routine's; a string sets it in the file, null takes it out. For a bot's routine, for
 *  which an app from before 2026-12-27 still sends them, they change nothing. */
export interface RoutinePatch {
  name?: string;
  schedule?: string;
  instructions?: string;
  paused?: boolean;
  model?: string | null;
  effort?: string | null;
  agent?: string;
  folder?: string;
  level?: Level;
  /** null: the setting's. */
  offline?: RoutineOffline | null;
  chat?: boolean;
  /** null: no longer its bot's own idea (the person took it on), or no longer made unasked. */
  own?: string | null;
  unasked?: true | null;
}

/** The file name a routine's name gives (the `Routine` tool's rule): lower-case letters, digits and dashes only, so it
 *  never leaves the bot's folder. */
export function routineFileName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "routine";
}

/** A routine's file text with the user's patch applied, changing ONLY the fields the patch names, in place: every other
 *  line of the frontmatter (comments, keys this build doesn't know, their order, the other triggers) and, unless the
 *  instructions change, the body stay byte for byte. The id stays (the webhook URL and its key, kept in the credential
 *  store, hang off it); a schedule is validated as the `Routine` tool does. A schedule change needs to know which trigger
 *  it means: a routine with more than one schedule, or one written in a form this can't change in place, is refused with
 *  "edit the file", while its name, instructions and pause still change. The result is read again, and anything but the
 *  named fields read differently is refused rather than written. */
export function patchRoutine(text: string, fallbackName: string, patch: RoutinePatch): { ok: true; text: string; routine: RoutineFile } | { ok: false; reason: string } {
  const parsed = parseRoutine(text, fallbackName, true);
  if (!parsed.ok) return parsed;
  if (parsed.minted) return { ok: false, reason: "the file has no id yet; it gets one when it is loaded" };
  const r = parsed.routine;
  if (r.agent === undefined) { const { model: _model, effort: _effort, ...rest } = patch; patch = rest; }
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
  if (patch.chat !== undefined) {
    const at = keyRange(lines, "chat");
    if (at === undefined) lines.push(`chat: ${patch.chat}`);
    else lines.splice(at[0], at[1] - at[0], `chat: ${patch.chat}${trailingComment(lines[at[0]]!)}`);
  }
  if (patch.unasked !== undefined) {
    const at = keyRange(lines, "unasked");
    if (at !== undefined) lines.splice(at[0], at[1] - at[0]);
    if (patch.unasked === true) lines.push("unasked: true");
  }
  // Another moment for one that ran: it is to run then.
  if (patch.schedule !== undefined) {
    const at = keyRange(lines, "ran");
    if (at !== undefined) lines.splice(at[0], at[1] - at[0]);
  }
  // Set or taken out in place like `paused` above.
  for (const [key, value, max] of [["model", patch.model, 256], ["effort", patch.effort, 128], ["offline", patch.offline, 16], ["agent", patch.agent, 128], ["folder", patch.folder, 4096], ["level", patch.level, 16], ["own", patch.own, 300]] as const) {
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
  if (patch.schedule !== undefined) {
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
    id: r.id, missed: r.missed, level: patch.level ?? r.level, madeBy: r.madeBy, timezone: r.timezone,
    model: patch.model === undefined ? r.model : patch.model === null ? undefined : patch.model.trim(),
    effort: patch.effort === undefined ? r.effort : patch.effort === null ? undefined : patch.effort.trim(),
    offline: patch.offline === undefined ? r.offline : patch.offline ?? undefined,
    agent: patch.agent === undefined ? r.agent : patch.agent.trim(), folder: patch.folder === undefined ? r.folder : patch.folder.trim(),
    name: patch.name === undefined ? r.name : patch.name.trim(),
    paused: patch.paused ?? r.paused === true, chat: patch.chat ?? r.chat, own: patch.own === undefined ? r.own : patch.own === null ? undefined : patch.own.trim(),
    unasked: patch.unasked === undefined ? r.unasked : patch.unasked ?? undefined, ran: patch.schedule === undefined ? r.ran : undefined,
    body: patch.instructions === undefined ? r.body : n.body,
    triggers: r.triggers.map((t) => (t.type === "schedule" && "spec" in t && patch.schedule !== undefined ? { type: "schedule", spec: patch.schedule.trim() } : triggerKey(t))),
  };
  const got = { id: n.id, missed: n.missed, level: n.level, madeBy: n.madeBy, timezone: n.timezone, model: n.model, effort: n.effort, offline: n.offline, agent: n.agent, folder: n.folder, name: n.name, paused: n.paused === true, chat: n.chat, own: n.own, unasked: n.unasked, ran: n.ran, body: n.body, triggers: n.triggers.map(triggerKey) };
  if (patch.schedule !== undefined && !r.triggers.some((t) => t.type === "schedule")) want.triggers.unshift({ type: "schedule", spec: patch.schedule.trim() });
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

/** A short summary of a trigger, for `RoutineView.triggers`. */
export function triggerSummary(t: RoutineTrigger): { type: string; summary: string } {
  if (t.type === "schedule" && "spec" in t) return { type: "schedule", summary: t.spec };
  if (t.type === "webhook") return { type: "webhook", summary: `a webhook URL with its key${"ingress" in t && typeof t.ingress === "string" ? `, through ${t.ingress}` : ""}` };
  return { type: t.type, summary: JSON.stringify("fields" in t ? t.fields : {}).slice(0, 500) };
}
