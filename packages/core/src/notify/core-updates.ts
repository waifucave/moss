// The core's own updates for the notifiers (spec §10; `NotifierUpdate.kind`): what happened in a conversation that the
// user hasn't seen, handed to every `notifiers` entry through `NotifyService.core`. Watches the session host live (nothing
// replayed: a daemon boot raises no banner for what happened before it).
//
// A bot's conversation (`sessionKind: "bot"`, the MOSS phones' pushes):
// * a bot's turn the user didn't start ends normally having said something (its origin is `bot`, `agent`, `plugin`,
//   `peer` or `routine` — a routine's write-up of its report)                                            -> `message`
// * an agent's report reaches the bot's conversation (a `task-notification` input)                      -> `agent-finished`
// * a routine's raw result is posted into the bot's conversation (a posted `routine` input, the fallback when
//   its bot could not write it up; `failed` as it says)                                                  -> `routine-result`
// * a card or a question now waits in a conversation (`needsYou` went up)                                -> `card`, `question`
// * the user answers in it (their message, a card or a question taken off)                              -> `answered`: the count
//   starts again and the notifiers' banners go.
//
// A coding session or a background agent (`sessionKind: "coding"` / `"agent"`, the MOSS Code phones' pushes; the update names
// the session, never a bot, and its count is the session's own). What is pushed, in the spirit of no noise:
// * a card or a question now waits in it                                                                -> `card`, `question`
//   (the session needs the person, whoever started its turn)
// * a turn of it ends after running at least `FINISH_MIN_MS` (a long one the person has likely walked away from), normally
//   or failed (a refusal, an error: it needs the person too), in a session the person started                -> `agent-finished`
// * the session's agent tells the person something itself (`say`, its `NotifyPerson` tool)               -> `message`
//   (once in a turn and at most `NOTES_PER_HOUR` an hour; its words go the sealed phone path alone, under the session's
//   name as an agent's; a turn that ends within `FINISH_MIN_MS` of it is not announced a second time)
// * the user answers in it (their message, a card or question taken off) -> `answered`, as above.
// Nothing for the rest: no progress, no tool call, no status change, no short turn, no turn the person interrupted or
// stopped, no finish of an agent a bot or a routine started (its report reaches the bot's conversation, which pushes it to the
// MOSS phones above), and nothing for a side thread (a routine's run: its result reaches the bot's conversation).
//
// A user-started reply is for the sealed phone path alone when away. Plugins hear no preview. Nor are the turns an
// agent's report starts (its own kind said it). A turn that ends having said nothing (a routine's report the bot
// deliberately left quiet: nothing for the person in it) announces no message either.
import type { Unsubscribe } from "../contracts/common";
import type { SessionKind, SessionView } from "@waifucave/moss-protocol";
import type { SessionHost, SessionRecord } from "../contracts/session-host";
import type { NotifierUpdate } from "@waifucave/moss-plugin-sdk";
import { NOTE_MAX, NOTES_PER_HOUR, type PhoneStanding } from "./note";
import { notifyLine } from "./service";

export interface CoreNoticeSink {
  core(update: { kind: Exclude<NotifierUpdate["kind"], "notification">; bot?: string; session?: string; sessionKind?: SessionKind; failed?: boolean }): void;
  /** The user caught up: `key` is the bot's id for a bot's conversation, the session's id for a coding session or an agent. */
  answered(key: string): void;
}

/** The origins whose turn's end is a bot's message to the user. */
const MESSAGE_ORIGINS: ReadonlySet<string> = new Set(["bot", "agent", "plugin", "peer", "routine"]);

/** A coding session's or an agent's turn is announced as finished only when it ran at least this long: a shorter one is
 *  the person's own wait, in front of the app. */
export const FINISH_MIN_MS = 60_000;
/** The ends of a turn that leave the session needing the person: it finished, or it failed or was refused. An interrupt, a
 *  cancel or a stop is the person's (or the engine's) own doing. */
const FINISH_REASONS: ReadonlySet<string> = new Set(["end_turn", "failed", "refusal"]);

/** Whether a session's agent may tell the person something (`CoreNotices.say`): one the person started, and no side chat. */
export const mayTellPerson = (view: Told): boolean => {
  const as = followedAs(view);
  return as !== undefined && as !== "bot" && startedByPerson(view);
};

/** The title of an agent's own words: the session's name, said to be an agent's so it never reads as MOSS's. */
export const noteTitle = (session: string | undefined): string => {
  const name = notifyLine(session ?? "", 60);
  return name === "" ? "Agent" : `Agent · ${name}`;
};

type Followable = "bot" | "coding" | "agent";

/** What the rules below read of a session: a live one's view, or one still opening (it has no status yet). */
export type Told = Pick<SessionView, "kind" | "bot" | "parent" | "sideOf" | "startedBy"> & Partial<Pick<SessionView, "status">>;

/** What a session is followed as, or undefined for one that is left alone (a side thread, a bot's view with no bot, one that
 *  has ended). */
function followedAs(view: Told): Followable | undefined {
  // A side chat is answered where it is asked: the person is in front of it.
  if (view.sideOf !== undefined) return undefined;
  if (view.kind === "bot") return view.bot === undefined ? undefined : "bot";
  if (view.kind === "coding" || view.kind === "agent") return view.status === "stopped" || view.status === "failed" ? undefined : view.kind;
  return undefined;
}

/** Whether the person started this session: a coding session with no starter recorded is theirs (spec revision 20, §9.5), an
 *  agent's starter is read from its record only. */
function startedByPerson(view: Told): boolean {
  if (view.startedBy !== undefined) return view.startedBy.kind === "user";
  return view.kind === "coding" && view.parent === undefined && view.bot === undefined;
}

interface Followed {
  /** What `answered` counts by: the bot, or the session. */
  key: string;
  as: Followable;
  bot?: string;
  off: Unsubscribe;
  origin?: string;
  /** When the running turn started, on the shared clock. */
  turnStartedAt?: number;
  /** Whether the running turn has said anything visible (an assistant text or delta with words in it). */
  said?: boolean;
  preview?: string;
  /** Whether the end of a turn here is announced (a coding session or an agent the person started). */
  finishes: boolean;
  cards: number;
  questions: number;
  title?: string;
  /** When the agent told the person something itself, in the last hour, oldest first; and whether it did in this turn. */
  notes: number[];
  noted?: boolean;
}

export class CoreNotices {
  readonly #followed = new Map<string, Followed>();
  readonly #offWatch: Unsubscribe;

  constructor(private readonly o: { host: Pick<SessionHost, "watch" | "list" | "subscribe">; sink: CoreNoticeSink; phone?: (update: Parameters<CoreNoticeSink["core"]>[0], preview?: string, title?: string) => void;
    /** How the MOSS Code phones stand for an update now (`PhoneAlerts.standing`), and the shared time: what `say` needs. */
    standing?: (update: Parameters<CoreNoticeSink["core"]>[0]) => PhoneStanding; now?: () => number; log?: (line: string) => void }) {
    this.#offWatch = o.host.watch((view) => this.#view(view));
    for (const kind of ["bot", "coding", "agent"] as const) for (const view of o.host.list({ kind })) this.#view(view);
  }

  close(): void {
    this.#offWatch();
    for (const f of this.#followed.values()) f.off();
    this.#followed.clear();
  }

  /** The update's own words: a bot's names its bot, a session's names only the session and its kind. */
  #named(f: Followed, id: string): { bot?: string; session: string; sessionKind: SessionKind } {
    return f.as === "bot" ? { bot: f.bot as string, session: id, sessionKind: "bot" } : { session: id, sessionKind: f.as };
  }

  #announce(update: Parameters<CoreNoticeSink["core"]>[0], preview?: string, title?: string) {
    this.o.sink.core(update);
    this.o.phone?.(update, preview, title);
  }

  /** An agent tells the person something itself (its `NotifyPerson` tool). Answers what the agent is told. */
  say(id: string, words: string): string {
    const f = this.#followed.get(id);
    if (f === undefined || f.as === "bot" || !f.finishes) return "Not sent: this session can't notify the user.";
    const text = notifyLine(words, NOTE_MAX);
    if (text === "") return "Not sent: it has no words.";
    if (f.noted === true) return "Not sent: you notified the user in this turn already. Say it in your reply.";
    const now = (this.o.now ?? Date.now)();
    f.notes = f.notes.filter((t) => now - t < 3_600_000);
    if (f.notes.length >= NOTES_PER_HOUR) return `Not sent: ${NOTES_PER_HOUR} notifications an hour is the most a session may send. Say it in your reply.`;
    const update = { kind: "message" as const, ...this.#named(f, id) };
    const standing = this.o.standing?.(update) ?? "ready";
    if (standing === "front") return "Not sent: the user has MOSS Code in front of them. Say it in your reply.";
    if (standing === "off") return "Not sent: the user turned these notifications off. Say it in your reply.";
    f.noted = true;
    f.notes.push(now);
    this.#announce(update, text, noteTitle(f.title));
    return standing === "none" ? "No phone of theirs is set up to show it, so say it in your reply too." : "Sent to the user's phone.";
  }

  #view(view: SessionView): void {
    const as = followedAs(view);
    let f = this.#followed.get(view.id);
    if (as === undefined) {
      // A coding session or an agent that has ended is let go of; a bot's conversation is followed for good.
      if (f !== undefined && f.as !== "bot") {
        f.off();
        this.#followed.delete(view.id);
      }
      return;
    }
    if (f === undefined) {
      try {
        const off = this.o.host.subscribe(view.id, (record) => this.#record(view.id, record));
        f = { key: as === "bot" ? (view.bot as string) : view.id, as, ...(as === "bot" ? { bot: view.bot as string } : {}), off, finishes: as !== "bot" && startedByPerson(view), notes: [], ...(view.title === undefined ? {} : { title: view.title }), cards: view.needsYou?.cards ?? 0, questions: view.needsYou?.questions ?? 0 };
      } catch (err) {
        this.o.log?.(`[notify] not following ${view.id}: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      this.#followed.set(view.id, f);
      return;
    }
    if (as !== "bot") f.finishes = startedByPerson(view);
    f.title = view.title;
    const cards = view.needsYou?.cards ?? 0;
    const questions = view.needsYou?.questions ?? 0;
    if (cards > f.cards) this.#announce({ kind: "card", ...this.#named(f, view.id) });
    if (questions > f.questions) this.#announce({ kind: "question", ...this.#named(f, view.id) });
    // Something taken off (answered, withdrawn, timed out): the user has caught up with it.
    if (cards < f.cards || questions < f.questions) this.o.sink.answered(f.key);
    f.cards = cards;
    f.questions = questions;
  }

  #record(id: string, record: SessionRecord): void {
    const f = this.#followed.get(id);
    if (f === undefined) return;
    switch (record.type) {
      case "input": {
        const input = record.input;
        if (input.from === "user") this.o.sink.answered(f.key);
        // A bot's conversation hears an agent's report and a routine's result; a coding session or an agent is told neither.
        else if (f.as !== "bot") return;
        else if (input.from === "task-notification") this.#announce({ kind: "agent-finished", ...this.#named(f, id) });
        // A routine report given as a notification is the bot's to write up (its turn's end is the message above);
        // a posted result — the fallback, or one written before the flag — is the person's in the conversation.
        else if (input.from === "routine" && input.notify !== true) this.#announce({ kind: "routine-result", ...this.#named(f, id), ...(input.failed === undefined ? {} : { failed: input.failed }) });
        return;
      }
      case "driver": {
        // Whether this turn said anything the person can see (its words are never read beyond that).
        const event = record.event;
        const said = event.type === "assistant_message" && typeof event["text"] === "string" ? event["text"] : event.type === "assistant_delta" && typeof event["delta"] === "string" ? event["delta"] : undefined;
        if (said !== undefined && said.trim() !== "") f.said = true;
        if (this.o.phone && said !== undefined && f.as === "bot") {
          f.preview = ((event.type === "assistant_delta" ? f.preview ?? "" : "") + said).slice(0, 512);
        }
        return;
      }
      case "turn_started":
        f.origin = record.origin;
        f.turnStartedAt = record.ts;
        f.said = false;
        f.noted = false;
        f.preview = "";
        return;
      case "turn_ended": {
        const ran = f.turnStartedAt === undefined ? 0 : record.ts - f.turnStartedAt;
        if (f.as === "bot") {
          // A turn that ended quietly (nothing said, its end text empty too) is no message to announce.
          const said = f.said === true || (record.end.text ?? "").trim() !== "";
          if (record.end.reason === "end_turn" && f.origin !== undefined && said) {
            const update = { kind: "message" as const, ...this.#named(f, id) };
            const text = record.end.text?.trim() || f.preview;
            if (MESSAGE_ORIGINS.has(f.origin)) this.#announce(update, text);
            else if (f.origin === "user") this.o.phone?.(update, text);
          }
          f.preview = undefined;
        } else if (f.finishes && FINISH_REASONS.has(record.end.reason) && ran >= FINISH_MIN_MS
          // The agent just said it itself: one notice for one thing. A failure is news either way.
          && !(record.end.reason === "end_turn" && f.noted === true && record.ts - (f.notes.at(-1) ?? 0) < FINISH_MIN_MS)) {
          this.#announce({ kind: "agent-finished", ...this.#named(f, id) });
        }
        f.origin = undefined;
        f.turnStartedAt = undefined;
        f.said = undefined;
        return;
      }
      default:
        return;
    }
  }
}
