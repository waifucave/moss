// `moss` alone: a simple chat with the person's bots in the terminal. This is what it knows, without a screen (app.tsx draws
// it, run.ts connects it). It keeps nothing: the conversation is the engine's, the same one MOSS's window shows, and each
// line here is read from its events.
import { stripVTControlCharacters } from "node:util";
import { stepOfTool } from "@waifucave/moss-protocol/status-line";
import { cardLine, cardQuestion } from "../engine-words";
import { t } from "../words";

export type Event = Record<string, unknown>;

/** One thing said or done, once it is whole. It is printed once and stays in the terminal's own scrollback. */
export interface Line { id: string; kind: "you" | "bot" | "step" | "note"; text: string }

export interface Question { question: string; options: { label: string; description?: string }[]; multiSelect: boolean; placeholder?: string }
export interface Asked { callId: string; questions: Question[] }

/** A card that waits for the person, as the engine words it. It is only read here. */
export interface CardShown { id: string; title: string; line: string; acts: string[] }

export interface Chat {
  lines: Line[];
  /** The answer as it is being written. */
  live: string;
  running: boolean;
  questions: Asked[];
  cards: CardShown[];
  /** The newest event read from the log. */
  seq: number;
}

export const emptyChat = (): Chat => ({ lines: [], live: "", running: false, questions: [], cards: [], seq: -1 });

/** Text from a model, a file or a person as a terminal may show it: no escape sequence or other control character moves the
 *  cursor, sets a title or colours what isn't its own. */
export function plain(text: string): string {
  return stripVTControlCharacters(text).replace(/\r\n?/g, "\n").replace(/\t/g, "    ").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "");
}

const VISUAL = /^ {0,3}(`{3,}|~{3,})[ \t]*(?:openui-lang|moss-bot)\b[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|(?![\s\S]))/gm;
/** A bot's reply: what it draws in MOSS (a chart, buttons, a form) is named, not printed as code. */
export const replyText = (text: string): string => plain(text).replace(VISUAL, t("cli.chat.shown")).trim();

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const main = (e: Event): boolean => e.threadId === undefined || e.threadId === "main" || e.threadId === e.sessionId;

export function askedOf(e: Event): Asked | undefined {
  const callId = str(e.callId);
  const questions = (Array.isArray(e.questions) ? (e.questions as Event[]) : []).flatMap((q): Question[] => {
    const question = str(q?.question);
    if (question === undefined) return [];
    const options = (Array.isArray(q.options) ? (q.options as Event[]) : []).flatMap((o) => {
      const label = str(o?.label), description = str(o?.description);
      return label === undefined ? [] : [{ label, ...(description === undefined ? {} : { description }) }];
    });
    const placeholder = str(q.placeholder);
    return [{ question, options, multiSelect: q.multiSelect === true && options.length > 0, ...(placeholder === undefined ? {} : { placeholder }) }];
  });
  return callId === undefined || questions.length === 0 ? undefined : { callId, questions };
}

const names = (v: unknown): string => (Array.isArray(v) ? (v as Event[]).flatMap((f) => str(f?.name) ?? []).map(plain).join(", ") : "");

/** What an event of the log prints. `past`: it was there before this chat opened; its steps are left out, as MOSS leaves them. */
export function lineOf(e: Event, past = false): Line | undefined {
  const id = `${String(e.seq)}`, text = str(e.text);
  switch (e.type) {
    case "user_message": return text === undefined ? undefined : { id, kind: "you", text: plain(text).trim() };
    case "assistant_message": {
      const files = names(e.files), said = replyText(text ?? ""), all = [said, files === "" ? "" : t("cli.chat.files", { names: files })].filter((t) => t !== "").join("\n");
      return !main(e) || all === "" ? undefined : { id, kind: "bot", text: all };
    }
    case "reply_files": { const files = names(e.files); return files === "" ? undefined : { id, kind: "bot", text: [str(e.caption) === undefined ? "" : plain(str(e.caption)!), t("cli.chat.files", { names: files })].filter((t) => t !== "").join("\n") }; }
    case "tool_call": {
      const name = str(e.name);
      // The question it asks stands there itself.
      if (past || !main(e) || name === undefined || e.parentCallId !== undefined || /AskUserQuestion$/i.test(name)) return undefined;
      return { id, kind: "step", text: plain(stepOfTool(name, str(e.argsJson), str(e.displayTitle))) };
    }
    case "agent_error": { const message = str(e.message); return message === undefined ? undefined : { id, kind: "note", text: plain(message).slice(0, 500) }; }
    case "continuity_warning": return text === undefined ? undefined : { id, kind: "note", text: plain(text).slice(0, 500) };
    case "turn_completed": return e.stopReason === "error" && main(e) ? { id, kind: "note", text: t("cli.chat.turnError") } : e.stopReason === "aborted" && main(e) && !past ? { id, kind: "note", text: t("cli.chat.stopped") } : undefined;
    default: return undefined;
  }
}

/** The chat after one more event. What was read already changes nothing. */
export function heard(c: Chat, e: Event, past = false): Chat {
  // (A piece of the answer carries the log's last number, not one of its own.)
  if (e.type === "assistant_delta") return main(e) && typeof e.delta === "string" ? { ...c, running: true, live: c.live + e.delta } : c;
  if (typeof e.seq !== "number" || e.seq <= c.seq || (e.seq >= PLACES_END && c.lines.some((l) => l.id === String(e.seq)))) return c;
  const next: Chat = { ...c, ...(e.seq < PLACES_END ? { seq: e.seq } : {}) };
  if (main(e)) {
    if (e.type === "turn_started") { next.running = true; next.live = ""; }
    if (e.type === "turn_completed") {
      // What the person read of an answer that was cut off stays there.
      if (c.live.trim() !== "") next.lines = [...next.lines, { id: `${e.seq} cut`, kind: "bot", text: replyText(c.live) }];
      next.running = false;
      next.live = "";
    }
    if (e.type === "assistant_message") next.live = "";
  }
  if (e.type === "question_asked") { const asked = askedOf(e); if (asked !== undefined) next.questions = [...c.questions.filter((q) => q.callId !== asked.callId), asked]; }
  if (e.type === "question_resolved") next.questions = c.questions.filter((q) => q.callId !== e.callId);
  const line = lineOf(e, past);
  if (line !== undefined) next.lines = [...next.lines, line];
  return next;
}

/** From here on a number isn't a place in the log: the engine shows under these what another environment has yet to copy. */
export const PLACES_END = 2 ** 50;

/** The conversation as it stands when it is opened: its newest `most` messages. */
export function opened(events: readonly Event[], running: boolean, most = 30): Chat {
  const c = events.reduce<Chat>((all, e) => heard(all, e, true), emptyChat());
  return { ...c, lines: c.lines.slice(-most), running, live: "" };
}

type Value = { type?: string; text?: string; code?: string; items?: string[]; rows?: { label?: string; value?: string }[] };
const valueText = (v: Value | undefined): string => (v === undefined ? "" : v.text ?? v.code ?? v.items?.join("\n") ?? v.rows?.map((r) => `${r.label}: ${r.value}`).join("\n") ?? "");
const ACT_LINES = 8, ACT_LINE = 400;

/** A card in a few lines: what is asked, by whom, and the command or the file. `bot`: the name of the bot whose card it is. */
export function cardShown(card: Event, bot?: string): CardShown | undefined {
  const id = str(card.id);
  if (id === undefined) return undefined;
  const say = (card.say ?? {}) as { title?: string; line?: string; ask?: string; acts?: string[]; words?: string }, fields = (card.fields ?? {}) as Record<string, Value>;
  const line = say.line ?? say.ask ?? valueText(fields.title);
  const places = [card.computer, valueText(fields.computer)].filter((p): p is string => typeof p === "string" && p !== "");
  const names = Object.values(fields).flatMap((v) => [v.text ?? "", ...(v.rows ?? []).map((r) => r.value ?? "")]);
  // `words` says that the sentence is what the bot wrote of its own call: it stays as it was written.
  const asked = say.words === undefined ? cardLine(line, { ...(bot === undefined ? {} : { name: bot }), places }) : line;
  const all = (say.acts ?? ["command", "paths"]).flatMap((name) => plain(valueText(fields[name])).split("\n")).filter((l) => l.trim() !== "").map((l) => (l.length > ACT_LINE ? `${l.slice(0, ACT_LINE)} ${t("cli.chat.rest")}` : l));
  return { id, title: plain(say.title === undefined ? t("cli.chat.needsOk") : cardQuestion(say.title, names)), line: plain(asked), acts: all.length > ACT_LINES ? [...all.slice(0, ACT_LINES), t("cli.chat.moreLines", { count: all.length - ACT_LINES })] : all };
}

/** What the person typed under a question: its numbers as the choices they stand for, anything else as their own words. */
export function answerOf(q: Question, typed: string): string | undefined {
  const text = typed.trim();
  if (text === "") return undefined;
  const parts = q.multiSelect ? text.split(",").map((p) => p.trim()).filter((p) => p !== "") : [text];
  if (parts.every((p) => /^\d+$/.test(p)) && q.options.length > 0) {
    const picked = parts.map((p) => q.options[Number(p) - 1]?.label);
    return picked.every((p) => p !== undefined) ? [...new Set(picked)].join(", ") : undefined;
  }
  return parts.map((p) => (/^\d+$/.test(p) ? q.options[Number(p) - 1]?.label ?? p : p)).join(", ");
}

/** The last rows of a text at a width: what the screen shows of an answer still being written, so it never outgrows the terminal. */
export function lastRows(text: string, columns: number, rows: number): string {
  const all = text.split("\n").flatMap((l) => { const out: string[] = []; for (let i = 0; i < Math.max(1, l.length); i += columns) out.push(l.slice(i, i + columns)); return out; });
  return all.slice(-Math.max(1, rows)).join("\n");
}

export type CtrlC = "stop" | "leave" | "warn";
/** Ctrl+C: it stops what runs; pressed again within `AGAIN_MS`, or twice with nothing running, it leaves. */
export const AGAIN_MS = 2_000;
export function ctrlC(running: boolean, last: number | undefined, now: number): CtrlC {
  if (last !== undefined && now - last <= AGAIN_MS) return "leave";
  return running ? "stop" : "warn";
}
