// Items become display units: consecutive tool calls fold into one run, a day divider opens each new
// day, and the bot's last word in a stretch is marked so it alone carries the copy button. Pure.
import { dayKey, dayLabel } from "./format";
import { editedFiles, madeBy } from "./edits";
import { sendsAgent } from "./tool-phrases";
import type { BotItem, ConversationFormat, ConversationItem, FileEdit, MadeEdit, SharedTime, ThinkingItem, ToolCall } from "./types";

export type MessageItem = Exclude<ConversationItem, { kind: "tool" } | { kind: "thinking" }>;

export type Unit =
  | { type: "day"; key: string; label: string }
  /** `since`: when its call that runs now began. */
  | { type: "tools"; key: string; at: SharedTime; calls: ToolCall[]; since?: SharedTime }
  | { type: "thinking"; key: string; item: ThinkingItem }
  /** A session of the project that was started here. */
  | { type: "session"; key: string; title: string; session?: string; knows?: true }
  /** A terminal the agent opened beside the conversation. */
  | { type: "terminal"; key: string; title: string; tab: string }
  /** The files the steps over it changed (a coding session's). */
  | { type: "edits"; key: string; files: FileEdit[]; made: MadeEdit[] }
  /** Short view: all the work of a turn on one line, and what that line stands for. */
  | { type: "work"; key: string; at: SharedTime; calls: ToolCall[]; units: Exclude<Unit, { type: "day" | "work" }>[] }
  | { type: "message"; key: string; item: MessageItem; final?: boolean };

/** What follows a bot message inside the same stretch of work, so it is not the last word. */
const CONTINUES_WORK = new Set(["tools", "thinking", "session", "terminal"]);
const CONTINUES_KINDS = new Set(["bot", "approval", "question"]);

function continuesWork(unit: Unit | undefined): boolean {
  if (!unit) return false;
  if (CONTINUES_WORK.has(unit.type)) return true;
  return unit.type === "message" && CONTINUES_KINDS.has(unit.item.kind);
}

export function buildTimeline(items: readonly ConversationItem[], now: SharedTime, format: ConversationFormat = {}): Unit[] {
  const units: Unit[] = [];
  // Days only move forward: a late arrival from yesterday, placed after today's answer (spec §6.4),
  // stays under today's divider rather than reopening yesterday's, so no day shows twice.
  let day: string | undefined;
  for (const item of items) {
    const key = dayKey(item.at, format);
    if (day === undefined || key > day) {
      day = key;
      units.push({ type: "day", key: `day:${key}`, label: dayLabel(item.at, now, format) });
    }
    if (item.kind === "tool" && item.call.started !== undefined && item.call.status !== "interrupted") {
      units.push({ type: "session", key: `session:${item.id}`, ...item.call.started });
      continue;
    }
    if (item.kind === "tool" && item.call.opened !== undefined) {
      units.push({ type: "terminal", key: `terminal:${item.id}`, ...item.call.opened });
      continue;
    }
    if (item.kind === "tool") {
      const last = units[units.length - 1];
      // (A script's steps are drawn in its own row's place; an agent's lie under it, so agents sent off together stay in one row as they begin to work.)
      const apart = (c: ToolCall | undefined) => c?.children !== undefined && !sendsAgent(c);
      if (last?.type === "tools" && !apart(item.call) && !apart(last.calls[0])) last.calls.push(item.call);
      else units.push({ type: "tools", key: `tools:${item.id}`, at: item.at, calls: [item.call] });
      const run = units[units.length - 1] as Extract<Unit, { type: "tools" }>;
      if (item.call.status === "running" && run.since === undefined) run.since = item.at;
      continue;
    }
    if (item.kind === "thinking") {
      units.push({ type: "thinking", key: item.id, item });
      continue;
    }
    units.push({ type: "message", key: item.id, item });
  }
  // The bot's last word: a finished bot message nothing in its stretch of work follows (a day
  // divider is not work).
  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    if (unit?.type !== "message" || unit.item.kind !== "bot" || (unit.item as BotItem).streaming) continue;
    let j = i + 1;
    while (units[j]?.type === "day") j++;
    unit.final = !continuesWork(units[j]);
  }
  return units;
}

/** The timeline with a box after each stretch of steps that changed files. A stretch goes on until somebody says something (the agent's
 *  words, the person's); the one still going has no box yet (`running`), so a box stands where it stays and nothing moves under the reader. */
export function withEdits(units: readonly Unit[], running: boolean): Unit[] {
  const out: Unit[] = [];
  let calls: ToolCall[] = [];
  let first: string | undefined;
  /** Where the box goes: after the stretch's last step or thought, before what else stands at its end (a note, an answered card). */
  let at = 0;
  const close = () => {
    const files = first === undefined ? [] : editedFiles(calls);
    if (files.length > 0) out.splice(at, 0, { type: "edits", key: `edits:${first}`, files, made: madeBy(calls) });
    calls = [];
    first = undefined;
  };
  for (const unit of units) {
    if (unit.type === "message" && (unit.item.kind === "bot" || unit.item.kind === "user")) close();
    out.push(unit);
    if (unit.type === "tools") {
      first ??= unit.key;
      calls.push(...unit.calls);
    }
    if (unit.type === "tools" || unit.type === "thinking") at = out.length;
  }
  if (!running) close();
  return out;
}

/** Work of a turn that a short view folds into its line: steps, thoughts, changed files, and what others reported into it. */
const FOLDS_AWAY = new Set(["agent-report", "task-notification"]);

/** The timeline as the short view has it: per turn one line for its work, then the last words said (the answer; while it works, the latest),
 *  with whatever else stands there on its own (a question, a note, files). A turn that took no steps is as it was, but for its thoughts. */
export function shortened(units: readonly Unit[]): Unit[] {
  const out: Unit[] = [];
  let turn: Exclude<Unit, { type: "day" | "work" }>[] = [];
  const close = () => {
    const steps = turn.flatMap((u) => (u.type === "tools" ? [u] : []));
    if (steps.length === 0) out.push(...turn.filter((u) => u.type !== "thinking"));
    else {
      const answer = turn.findLastIndex((u) => u.type === "message" && u.item.kind === "bot");
      const folds = (u: Unit, i: number) => (u.type === "message" ? FOLDS_AWAY.has(u.item.kind) || (u.item.kind === "bot" && i !== answer && u.item.files === undefined) : u.type !== "session");
      out.push({ type: "work", key: `work:${steps[0]!.key}`, at: steps[0]!.at, calls: steps.flatMap((u) => u.calls), units: turn.filter(folds) }, ...turn.filter((u, i) => !folds(u, i)));
    }
    turn = [];
  };
  for (const unit of units) {
    // What begins a turn: the person, a day, or a report that didn't join one already running.
    const begins = unit.type === "day" || (unit.type === "message" && (unit.item.kind === "user" || unit.item.kind === "routine-result" || (FOLDS_AWAY.has(unit.item.kind) && (unit.item as { folded?: boolean }).folded !== true)));
    if (!begins && unit.type !== "work") turn.push(unit);
    else {
      close();
      out.push(unit);
    }
  }
  close();
  return out;
}

/** The streaming bot message, if any: the one whose text grows between renders. */
export function streamingText(items: readonly ConversationItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.kind === "bot" && item.streaming) return item.text;
  }
  return undefined;
}

/** How many letters the turn that began at `since` has written so far: its answers and its thinking. */
export function writtenSince(items: readonly ConversationItem[], since: number): number {
  let n = 0;
  for (let i = items.length - 1; i >= 0 && items[i]!.at >= since; i--) {
    const item = items[i]!;
    if (item.kind === "bot" || item.kind === "thinking") n += item.text?.length ?? 0;
  }
  return n;
}

/** A turn's count of tokens between two that its agent tells. */
export interface TokenCount { turn: number; told: number; /** The letters written when it was told. */ at: number; shown: number }

/** The count goes on from the last one told by what has been written since, four letters to a token, and never back when the next one comes. */
export function countOn(was: TokenCount | undefined, turn: number, told: number, written: number): TokenCount {
  const mine = was?.turn === turn ? was : undefined;
  const at = mine?.told === told ? mine.at : written;
  return { turn, told, at, shown: Math.max(mine?.shown ?? 0, told + Math.floor(Math.max(0, written - at) / 4)) };
}

/** Whether two values hold the same data: plain objects, arrays and primitives, compared all the way down. */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (!Object.hasOwn(b, k) || !sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

/** The timeline again, each unit that holds the same data as before kept as the very object it was, so a row whose
 *  unit didn't change isn't drawn again (a streamed word changes the streaming row alone, not the transcript). */
export function keepUnchanged(previous: ReadonlyMap<string, Unit>, built: readonly Unit[]): { units: Unit[]; byKey: Map<string, Unit> } {
  const byKey = new Map<string, Unit>();
  const units = built.map((u) => {
    const was = previous.get(u.key);
    const kept = was !== undefined && sameData(was, u) ? was : u;
    byKey.set(u.key, kept);
    return kept;
  });
  return { units, byKey };
}
