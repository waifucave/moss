// Items become display units: consecutive tool calls fold into one run, a day divider opens each new
// day, and the bot's last word in a stretch is marked so it alone carries the copy button. Pure.
import { dayKey, dayLabel } from "./format";
import type { BotItem, ConversationFormat, ConversationItem, SharedTime, ThinkingItem, ToolCall } from "./types";

export type MessageItem = Exclude<ConversationItem, { kind: "tool" } | { kind: "thinking" }>;

export type Unit =
  | { type: "day"; key: string; label: string }
  /** `since`: when its call that runs now began. */
  | { type: "tools"; key: string; at: SharedTime; calls: ToolCall[]; since?: SharedTime }
  | { type: "thinking"; key: string; item: ThinkingItem }
  | { type: "message"; key: string; item: MessageItem; final?: boolean };

/** What follows a bot message inside the same stretch of work, so it is not the last word. */
const CONTINUES_WORK = new Set(["tools", "thinking"]);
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
    if (item.kind === "tool") {
      const last = units[units.length - 1];
      if (last?.type === "tools" && !item.call.children && !last.calls[0]?.children) last.calls.push(item.call);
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

/** The streaming bot message, if any: the one whose text grows between renders. */
export function streamingText(items: readonly ConversationItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.kind === "bot" && item.streaming) return item.text;
  }
  return undefined;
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
