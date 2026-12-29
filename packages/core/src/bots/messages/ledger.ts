// The messages between the person and a bot, as the conversation's log has them (spec §6.4 "A bot's own thread"): which records are messages, their ids, and
// what became of them since: corrected, taken back, reacted to, and which of the person's reactions the bot knows of.
//
// A message is what the person wrote and what the bot sent: the log records it as the event it always was, so every message ever written is one, with an id.
// The id is its place in the log and the time it was first written (`m412-k3f9z`): nothing is stored for it, every copy of the log gives the same, and
// a record that came back late from another environment keeps the one it had there.
//
// The ledger is read off the log: with it as the engine starts, then record by record. Nothing of it is written anywhere else.
import type { MessageReactions, MessageReply, ReplyFile } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../../contracts/session-host";

/** The log's own names for what isn't a message's event: a bot's message taken back (clients hear a `message_delivery`), a correction, a reaction. */
export const MESSAGE_TAKEN_BACK_EVENT = "message_taken_back";
export const MESSAGE_CHANGED_EVENT = "message_changed";
export const MESSAGE_REACTION_EVENT = "message_reaction";

const MARK = 36 ** 5;

/** Where a record was first written: on this log, or on the environment it came back from. */
export function placeOf(r: Pick<SessionRecord, "seq" | "ts">): { seq: number; ts: number } {
  const from = (r as { lateFrom?: { seq?: unknown; ts?: unknown } }).lateFrom;
  return typeof from?.seq === "number" && from.seq >= 0 && typeof from.ts === "number" ? { seq: from.seq, ts: from.ts } : { seq: r.seq, ts: r.ts };
}
export function messageIdOf(r: Pick<SessionRecord, "seq" | "ts">): string {
  const at = placeOf(r);
  return `m${at.seq}-${(Math.floor(at.ts) % MARK).toString(36).padStart(5, "0")}`;
}

export type Party = "person" | "bot";
/** One message, as it stands now. */
export interface BotMessage {
  id: string;
  /** The record it is shown under. */
  seq: number;
  /** When it was sent, by the shared clock. */
  at: number;
  by: Party;
  text: string;
  files: string[];
  /** The same with the library's id of each that has one, as the bot reads them. */
  named?: string[];
  replyTo?: MessageReply;
  edited?: number;
  takenBack?: true;
  /** The bot was cut off in it: this is what the person saw. */
  cutOff?: true;
  reactions: MessageReactions;
}

type Event = { type: string; [key: string]: unknown };
const ownThread = (e: Event, session: string): boolean => e["threadId"] === undefined || e["threadId"] === "main" || e["threadId"] === session;
const fileNames = (files: unknown): string[] => (Array.isArray(files) ? files : []).flatMap((f) => {
  const { name, path } = (f ?? {}) as Partial<ReplyFile> & { path?: unknown };
  const said = typeof name === "string" ? name : typeof path === "string" ? path.split(/[/\\]/).at(-1) : undefined;
  return said === undefined || said === "" ? [] : [said];
});

const fileWords = (files: unknown): string[] => (Array.isArray(files) ? files : []).flatMap((f) => fileNames([f]).map((name) => { const id = (f as { file?: unknown }).file; return typeof id === "string" ? `${name} (${id})` : name; }));
const filesOf = (files: unknown): { files: string[]; named?: string[] } => { const names = fileNames(files), named = fileWords(files); return { files: names, ...(named.every((n, i) => n === names[i]) ? {} : { named }) }; };

/** Which message a record is, as it was written; undefined for any other record. */
export function messageOf(r: SessionRecord): BotMessage | undefined {
  if (r.type === "input") {
    if (r.input.from !== "user" || r.requeues !== undefined) return undefined;
    const { text, sentAt, replyTo } = r.input;
    return { id: messageIdOf(r), seq: r.seq, at: sentAt, by: "person", text, ...filesOf([...(r.input.images ?? []), ...(r.input.files ?? [])]), ...(replyTo === undefined ? {} : { replyTo: { message: replyTo.message, thread: replyTo.thread, ...(replyTo.on === undefined ? {} : { on: replyTo.on }) } }), reactions: {} };
  }
  if (r.type !== "driver" || !ownThread(r.event, r.sessionId)) return undefined;
  const e = r.event;
  const text = e.type === "assistant_message" ? e["text"] : e.type === "reply_files" && e["of"] === undefined ? e["caption"] ?? "" : undefined;
  if (typeof text !== "string" || (e.type === "assistant_message" && text.trim() === "")) return undefined;
  const replyTo = e["replyTo"] as MessageReply | undefined;
  return { id: messageIdOf(r), seq: r.seq, at: placeOf(r).ts, by: "bot", text, ...filesOf(e["files"]), ...(replyTo === undefined ? {} : { replyTo }), ...(e["cutOff"] === true ? { cutOff: true as const } : {}), reactions: {} };
}

interface Marks { text?: string; edited?: number; takenBack?: true; reactions: MessageReactions; files?: string[]; named?: string[] }
/** A reaction of the person's the bot hasn't been told of, on the piece that says `words`. `latest`: to what was the bot's newest message then. */
export interface Untold { message: string; piece?: string; words?: string; emoji: string | null; at: number; latest: boolean }
/** What a piece of a message is known by here; the first bubble by the message alone. */
const pieceKey = (message: string, piece: unknown): string => (typeof piece === "string" && piece !== "0" ? `${message}/${piece}` : message);
/** The message's reactions on its words, or those on the files sent with it. */
export function reactionsOn(r: MessageReactions, what: "words" | "files"): MessageReactions {
  const { pieces: all = {}, ...whole } = r;
  const pieces = Object.fromEntries(Object.entries(all).filter(([p]) => p.startsWith("f") === (what === "files")));
  return { ...(what === "words" ? whole : {}), ...(Object.keys(pieces).length === 0 ? {} : { pieces }) };
}

export class MessageLedger {
  /** The log is read up to here. */
  upTo = 0;
  /** When the person last wrote or reacted: they had seen what stood there. */
  personAt = -1;
  /** The bot said more here than its greeting; and it sent something with its tool (`sent` on the record), so it knows of its own thread. */
  talked = false;
  sent = false;
  readonly #marks = new Map<string, Marks>();
  /** The records that came back late, by the id they have had. */
  readonly #late = new Map<string, number>();
  /** The replies of each thread, by its first message, in the log's order. */
  readonly #threads = new Map<string, number[]>();
  readonly #untold = new Map<string, Untold>();
  /** The person's reactions as the bot knows them. */
  readonly #told = new Map<string, string>();
  /** Send order, so taking back a message reveals its predecessor without rereading the log. */
  readonly #sentIds: string[] = [];

  /** The person's reaction to a piece of a message now. */
  on(message: string, piece: string): string | undefined { return this.#marks.get(message)?.reactions.pieces?.[piece]; }
  /** The bot's newest message to the person that still stands. */
  get latest(): string | undefined { return this.#sentIds.at(-1); }
  /** The person's reactions the bot hasn't been told of, the oldest first. */
  untold(): Untold[] { return [...this.#untold.values()].sort((a, b) => a.at - b.at); }

  apply(r: SessionRecord): void {
    this.upTo = r.seq + 1;
    const late = (r as { late?: unknown }).late === true;
    const said = messageOf(r);
    if (said !== undefined) {
      if (late) this.#late.set(said.id, r.seq);
      if (said.by === "person") this.personAt = Math.max(this.personAt, said.at);
      if (said.by === "bot" && r.type === "driver" && r.event["greeting"] !== true) this[r.event["sent"] === true ? "sent" : "talked"] = true;
      if (said.by === "bot") this.#sentIds.push(said.id);
      if (said.replyTo !== undefined) this.#threads.set(said.replyTo.thread, [...(this.#threads.get(said.replyTo.thread) ?? []), r.seq]);
    }
    if (r.type === "input") {
      const { input } = r;
      if (input.from === "reaction") this.#know(pieceKey(input.message, input.piece), input.emoji);
      else if (input.from === "user") for (const x of input.reactions ?? []) this.#know(pieceKey(x.message, x.piece), x.emoji);
      return;
    }
    if (r.type !== "driver") return;
    const e = r.event, message = e["message"];
    if (e.type === "reply_files" && typeof e["of"] === "string") { const m = this.#of(e["of"]); m.files = [...(m.files ?? []), ...fileNames(e["files"])]; m.named = [...(m.named ?? []), ...fileWords(e["files"])]; return; }
    if (typeof message !== "string") return;
    if (e.type === MESSAGE_CHANGED_EVENT && typeof e["text"] === "string") Object.assign(this.#of(message), { text: e["text"], edited: r.ts });
    else if (e.type === MESSAGE_TAKEN_BACK_EVENT) {
      this.#of(message).takenBack = true;
      for (const [key, x] of this.#untold) if (x.message === message) this.#untold.delete(key);
      while (this.latest !== undefined && this.#marks.get(this.latest)?.takenBack === true) this.#sentIds.pop();
    } else if (e.type === MESSAGE_REACTION_EVENT) {
      const by: Party = e["by"] === "bot" ? "bot" : "person", emoji = typeof e["emoji"] === "string" ? e["emoji"] : null;
      const { reactions } = this.#of(message), piece = by === "person" && typeof e["piece"] === "string" ? e["piece"] : "0", key = pieceKey(message, piece);
      if (piece === "0") { if (emoji === null) delete reactions[by]; else reactions[by] = emoji; }
      if (by === "person") {
        const pieces = { ...reactions.pieces, [piece]: emoji };
        const left = Object.fromEntries(Object.entries(pieces).filter((x): x is [string, string] => x[1] !== null));
        if (Object.keys(left).length === 0) delete reactions.pieces; else reactions.pieces = left;
      }
      if (by === "bot" || late) return;
      this.personAt = Math.max(this.personAt, r.ts);
      // Back to what the bot knows of already: nothing to tell.
      if ((this.#told.get(key) ?? null) === emoji) this.#untold.delete(key);
      else this.#untold.set(key, { message, ...(piece === "0" ? {} : { piece }), ...(typeof e["words"] === "string" ? { words: e["words"] } : {}), emoji, at: r.ts, latest: this.latest === message });
    }
  }

  #of(id: string): Marks { let m = this.#marks.get(id); if (m === undefined) this.#marks.set(id, m = { reactions: {} }); return m; }
  #know(id: string, emoji: string | null): void {
    if (emoji === null) this.#told.delete(id); else this.#told.set(id, emoji);
    if ((this.#untold.get(id)?.emoji ?? emoji) === emoji) this.#untold.delete(id);
  }

  /** The record a message is shown under; undefined for an id of no message (`read` gives a record of the log). */
  seqOf(id: string, read: (seq: number) => SessionRecord | undefined): number | undefined {
    const late = this.#late.get(id);
    if (late !== undefined) return late;
    const seq = Number(/^m(\d{1,15})-/.exec(id)?.[1] ?? Number.NaN);
    if (!Number.isSafeInteger(seq)) return undefined;
    const r = read(seq), said = r === undefined ? undefined : messageOf(r);
    return said?.id === id ? seq : undefined;
  }

  /** A message with what became of it. */
  asItStands(m: BotMessage): BotMessage {
    const marks = this.#marks.get(m.id);
    if (marks === undefined) return m;
    return {
      ...m, ...(marks.text === undefined ? {} : { text: marks.text }), ...(marks.edited === undefined ? {} : { edited: marks.edited }), ...(marks.takenBack === true ? { takenBack: true as const } : {}),
      files: [...m.files, ...(marks.files ?? [])], ...(m.named === undefined && marks.named === undefined ? {} : { named: [...(m.named ?? m.files), ...(marks.named ?? [])] }), reactions: { ...marks.reactions },
    };
  }

  /** The replies in a thread, by its first message, oldest first. */
  repliesIn(thread: string): readonly number[] { return this.#threads.get(thread) ?? []; }
}
