// The engine's session titles (spec revision 20, §9.5 "Titles"; contract `SessionTitles`, contracts/session-titles.ts).
// Owner: lane CG.
//
// A code session (`coding` or `agent`) with no title is titled once a turn of it ends, from its first message, on the
// light model of its own model's family (`lightModelFor`: lane LM's light model, the default's as the fallback). The
// person's title and a spawn's are never replaced by the engine; a titler that fails, or answers nothing, leaves the
// session untitled and is tried again at its next turn's end (one try in flight per session). A bot's conversation and a
// side thread are never titled. A title is one line, trimmed, at most 200 characters (`titleLine`).
//
// Where titles live is the store's (`TitleStore`): the session host keeps them in each session's meta, with who gave
// them, so a restart never retitles one; with none they live in memory.
import { displayText } from "@waifucave/moss-plugin-sdk/plain";
import { Listeners, type Unsubscribe } from "../contracts/common";
import { listedBackendOf, MOSS_BACKEND } from "../runtime-sdk/turn-loop/only-backends";
import { titleLine, type SessionTitles, type TitleSource } from "../contracts/session-titles";

/** The longest title the engine's titler gives (a tab's and a sidebar row's width: 2-4 words); the person's and a spawn's may
 *  be as long as the contract's `titleLine` (200). Only new titles: a title already given is never retitled. */
export const ENGINE_TITLE_MAX = 32;

/** A title as every list shows it (it is a model's words, or a client's): its first line, made plain (control
 *  characters with ESC, bidirectional overrides and isolates, zero-width and the like dropped, `displayText`'s rules),
 *  with no angle brackets, whitespace runs one space, at most `max` characters; empty is no title. */
export function titleText(raw: string, max: number): string {
  // A terminal's escape sequences (CSI `ESC [ … final`, OSC `ESC ] … BEL|ST`, a two-character `ESC x`) go whole.
  const unescaped = raw.slice(0, max * 8)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "");
  const first = titleLine(unescaped.replace(/[\u2028\u2029\u0085]/g, "\n"));
  return displayText(first.replace(/[<>\uFF1C\uFF1E]/g, " "), max) ?? "";
}

export type TitleKind = "bot" | "side-thread" | "agent" | "coding";

/** Where titles are kept: the host's metas, or memory. */
export interface TitleStore {
  get(session: string): { title: string; by: TitleSource } | undefined;
  put(session: string, title: string, by: TitleSource): void;
}

/** What the titler is asked: the session's first message, on a model tag. */
export type Titler = (text: string, model: string) => Promise<string>;

export class MemoryTitleStore implements TitleStore {
  readonly #titles = new Map<string, { title: string; by: TitleSource }>();
  get(session: string): { title: string; by: TitleSource } | undefined {
    return this.#titles.get(session);
  }
  put(session: string, title: string, by: TitleSource): void {
    this.#titles.set(session, { title, by });
  }
}

export class EngineSessionTitles implements SessionTitles {
  readonly #titler: Titler;
  readonly #lightModelFor: (model: string | undefined) => string;
  readonly #store: TitleStore;
  readonly #warn: (line: string) => void;
  readonly #changes = new Listeners<{ session: string; title: string; by: TitleSource }>();
  /** Sessions whose title is being made: a turn that ends meanwhile doesn't ask again. */
  readonly #inFlight = new Set<string>();
  /** Sessions whose failed try has been said: once each, so a home with titles turned off doesn't log every turn. */
  readonly #said = new Set<string>();

  constructor(o: { titler: Titler; lightModelFor: (model: string | undefined) => string; store?: TitleStore; warn?: (line: string) => void }) {
    this.#titler = o.titler;
    this.#lightModelFor = o.lightModelFor;
    this.#store = o.store ?? new MemoryTitleStore();
    this.#warn = o.warn ?? (() => {});
  }

  async turnEnded(s: { session: string; kind: TitleKind; model?: string; backend?: string; firstMessage?: string }): Promise<void> {
    if (s.kind !== "coding" && s.kind !== "agent") return;
    if (this.#store.get(s.session) !== undefined || this.#inFlight.has(s.session)) return;
    const first = s.firstMessage?.trim() ?? "";
    if (first === "") return;
    this.#inFlight.add(s.session);
    try {
      let model: string;
      let made: string;
      try {
        // A session on MOSS's own runtime names a model of MOSS's providers: its title runs on that model's family's light model
        // on ITS provider, or not at all. An outside agent's model is its own name (a provider/model of its own account, such as
        // OpenCode's) and no key of MOSS's: its title is the titles job's usual answer, on MOSS's own providers as before.
        model = this.#lightModelFor(s.backend === undefined || listedBackendOf(s.backend) === MOSS_BACKEND ? s.model : undefined);
        made = titleText(await this.#titler(first, model), ENGINE_TITLE_MAX);
      } catch (err) {
        // Never the turn's failure: the session stays untitled and its next turn's end tries again (said once a session).
        if (this.#said.has(s.session)) return;
        this.#said.add(s.session);
        this.#warn(`session ${s.session}: no title yet (${err instanceof Error ? err.message.slice(0, 200) : "the titler failed"}); tried again after its next turn`);
        return;
      }
      // Titled meanwhile (the person, a spawn): theirs stays.
      if (made === "" || this.#store.get(s.session) !== undefined) return;
      this.#put(s.session, made, "engine");
    } finally {
      this.#inFlight.delete(s.session);
    }
  }

  set(session: string, title: string, by: "user" | "spawn"): void {
    const line = titleText(title, 200);
    if (line === "") return;
    const old = this.#store.get(session);
    if (by === "spawn" && old !== undefined && old.by === "user") return;
    this.#put(session, line, by);
  }

  #put(session: string, title: string, by: TitleSource): void {
    this.#store.put(session, title, by);
    this.#changes.emit({ session, title, by });
  }

  title(session: string): { title: string; by: TitleSource } | undefined {
    return this.#store.get(session);
  }

  watch(fn: (change: { session: string; title: string; by: TitleSource }) => void): Unsubscribe {
    return this.#changes.add(fn);
  }
}
