// "Sign in" in the session itself: a connector (a plugin's remote MCP server) that waits for the person's sign-in is asked for with
// one small card where it is missed, so the person needn't look for a page. Raised when a session's call ran into it or an agent loaded
// or proposed it (`missed`), and right after a connector was added from a session (`addedFrom`). The yes starts the sign-in and opens its page in the person's own browser on
// this environment; what went wrong comes back as the next card's sentence. Nothing waits on it: the agent was told in words.
//
// One card of a connector at a time, in the conversation that missed it last (a run's and a copy's are its bot's, `placeOf`), gone when
// that conversation is. After "Not now" that session isn't
// asked again until the connector was signed in once. A turn nobody asked for moves no card and raises one only while none waits and
// nobody said "Not now", and it counts as the one thing a day such turns may bring up by themselves (`registry/suggest.ts`).
import type { ApprovalRequest } from "../contracts/approval-broker";
import type { MossApprovalBroker } from "./broker";
import { nameInLine } from "./title-name";

export interface ConnectorAsk {
  session: string;
  bot?: string;
  /** The connector's name: its own text, so a row of its own, never a word of MOSS's sentences. */
  name: string;
  /** The host of its address. */
  site: string;
  /** What went wrong the last time, as MOSS says it. */
  why?: string;
}

export function connectorSignInCard(a: ConnectorAsk): ApprovalRequest {
  return {
    kind: "change", change: "connector-sign-in", session: a.session, ...(a.bot === undefined ? {} : { bot: a.bot }), origin: "user", computers: [], effect: "other",
    fields: {
      title: { type: "text", text: "Sign in to this connector?" },
      what: { type: "text", text: `${a.why === undefined ? "" : `${a.why} `}Its page opens in your browser.` },
      source: { type: "rows", rows: [{ label: "Connector", value: a.name, name: true }, { label: "Address", value: a.site }] },
    },
    words: { title: "Sign in to a connector?", says: `needs you to sign in to ${nameInLine(a.name) ?? "this connector"}`, acts: ["source"] },
    options: [{ id: "later", kind: "deny", label: "Not now" }, { id: "sign-in", kind: "approve", label: "Sign in" }],
  };
}

export interface ConnectorSignInCardsDeps {
  broker(): Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld"> | undefined;
  /** Who the session is, or undefined for one that isn't kept here (it gets no card). */
  sessionOf(id: string): { bot?: string } | undefined;
  /** The connector as the card names it; undefined when it waits for no sign-in now. */
  waiting(pluginId: string, server: string): { name: string; site: string } | undefined;
  /** Starts the sign-in and opens its page; rejects with a sentence. */
  signIn(session: string, pluginId: string, server: string): Promise<void>;
  /** Where a session's card goes: a side thread ends with its task, so its card is the conversation's it came from. */
  placeOf?(session: string): string;
  /** Whether this session's turn is one the person didn't ask for. */
  unasked?(session: string): boolean;
  /** When such a turn last brought something up by itself (epoch ms), shared with what proposes connectors. */
  own?: { get(): number | undefined; set(at: number): void };
  now?(): number;
  log?(line: string): void;
}

export class ConnectorSignInCards {
  /** The open card by session and connector. */
  readonly #open = new Map<string, { card: string; session: string; bot?: string; pluginId: string; server: string }>();
  /** The sessions the person said "Not now" in, by connector. */
  readonly #later = new Set<string>();
  /** Where the running sign-ins were started, so what ends them badly is said there. */
  readonly #started = new Map<string, string>();
  /** The session a connector was just added from, until its server has asked for a sign-in there. */
  readonly #addedFrom = new Map<string, string>();
  readonly #o: ConnectorSignInCardsDeps;

  constructor(o: ConnectorSignInCardsDeps) {
    this.#o = o;
  }

  /** Asks in this session. Whether a card is there now. */
  offer(from: string, pluginId: string, server: string, why?: string): boolean {
    const session = this.#place(from);
    const key = JSON.stringify([session, pluginId, server]);
    if (this.#open.has(key)) return true;
    if (this.#later.has(key) || this.#started.get(connectorOf(pluginId, server)) === session) return false;
    const who = this.#o.sessionOf(session);
    const what = this.#o.waiting(pluginId, server);
    if (who === undefined || what === undefined) return false;
    this.#withdraw((o) => o.pluginId === pluginId && o.server === server);
    const card = this.#o.broker()?.raiseHeld(connectorSignInCard({ session, ...(who.bot === undefined ? {} : { bot: who.bot }), ...what, ...(why === undefined ? {} : { why }) }), (d) => {
      if (this.#open.get(key)?.card === d.cardId) this.#open.delete(key);
      if (d.by !== "card") return;
      if (!d.allowed) return void this.#later.add(key);
      void this.start(session, pluginId, server).catch((err: unknown) => {
        this.offer(session, pluginId, server, err instanceof Error ? err.message : "The sign-in couldn't start.");
      });
    });
    if (card === undefined) return false;
    this.#open.set(key, { card, session, ...(who.bot === undefined ? {} : { bot: who.bot }), pluginId, server });
    return true;
  }

  /** A turn of this session's ran into the sign-in, or was told of it. Whether its card is there now. */
  missed(session: string, pluginId: string, server: string): boolean {
    if (this.#open.has(JSON.stringify([this.#place(session), pluginId, server])) || this.#o.unasked?.(session) !== true) return this.offer(session, pluginId, server);
    const ours = (key: string): boolean => key.endsWith(`,${JSON.stringify(pluginId)},${JSON.stringify(server)}]`);
    const now = (this.#o.now ?? Date.now)();
    if ([...this.#open.keys(), ...this.#later].some(ours) || now - (this.#o.own?.get() ?? 0) < DAY_MS) return false;
    if (!this.offer(session, pluginId, server)) return false;
    this.#o.own?.set(now);
    return true;
  }

  #place(session: string): string { return this.#o.placeOf?.(session) ?? session; }

  /** The session is over or gone: its cards go with it. */
  sessionEnded(session: string): void {
    this.#withdraw((o) => o.session === session);
    for (const [pluginId, at] of [...this.#addedFrom]) if (at === session) this.#addedFrom.delete(pluginId);
  }

  /** The bot is removed or deleted: its cards go. */
  botGone(bot: string): void {
    this.#withdraw((o) => o.bot === bot);
  }

  #withdraw(which: (o: { session: string; bot?: string; pluginId: string; server: string }) => boolean): void {
    for (const [key, o] of [...this.#open]) {
      if (!which(o)) continue;
      this.#open.delete(key);
      this.#o.broker()?.withdrawHeld({ cardId: o.card });
    }
  }

  /** The person said yes, in this session, to adding this connector: should its server ask for a sign-in, that session shows it at once. */
  addedFrom(session: string, pluginId: string): void {
    this.#addedFrom.set(pluginId, this.#place(session));
  }

  /** A server asks for a sign-in now. */
  asks(pluginId: string, server: string): void {
    const session = this.#addedFrom.get(pluginId);
    if (session !== undefined && this.offer(session, pluginId, server)) this.#addedFrom.delete(pluginId);
  }

  /** A sign-in was given up with no ending of its own (a sign-out): the session it was started in may be asked again. */
  dropped(pluginId: string, server: string): void {
    this.#started.delete(connectorOf(pluginId, server));
  }

  /** The connector is gone: its cards go (a "Sign in" for it would do nothing), and nothing of it is remembered. */
  removed(pluginId: string): void {
    this.#withdraw((o) => o.pluginId === pluginId);
    const ours = (at: string): boolean => (JSON.parse(at) as string[]).at(-2) === pluginId;
    for (const key of [...this.#later]) if (ours(key)) this.#later.delete(key);
    for (const at of [...this.#started.keys()]) if (ours(at)) this.#started.delete(at);
    this.#addedFrom.delete(pluginId);
  }

  /** The person's press on "Sign in" in this session, on the card or in its connectors row. */
  async start(session: string, pluginId: string, server: string): Promise<void> {
    const at = connectorOf(pluginId, server);
    this.#started.set(at, this.#place(session));
    try {
      await this.#o.signIn(session, pluginId, server);
    } catch (err) {
      this.#started.delete(at);
      this.#o.log?.(`connectors: the sign-in to ${pluginId}/${server} couldn't start`);
      throw err;
    }
  }

  /** A sign-in ended. Made: the cards about it go. Else the session it was started in is asked again, with why. */
  ended(pluginId: string, server: string, why?: string): void {
    const at = connectorOf(pluginId, server);
    const session = this.#started.get(at);
    this.#started.delete(at);
    if (why !== undefined) {
      if (session !== undefined) this.offer(session, pluginId, server, why);
      return;
    }
    for (const o of [...this.#open.values()]) if (o.pluginId === pluginId && o.server === server) this.#o.broker()?.withdrawHeld({ cardId: o.card });
    for (const key of [...this.#later]) if (key.endsWith(`,${JSON.stringify(pluginId)},${JSON.stringify(server)}]`)) this.#later.delete(key);
  }
}

type Thread = { id: string; kind?: string; parent?: string; status?: string };

/** The conversation a session's card belongs in: a side thread (a routine's run, a fork) ends with its task, so its card is the
 *  one it came from. */
export function conversationOf(get: (id: string) => Thread | undefined, id: string): string {
  let v = get(id);
  for (let n = 0; n < 8 && v?.kind === "side-thread" && v.parent !== undefined; n++) v = get(v.parent);
  return v?.id ?? id;
}

/** Whether a session's status takes its cards with it. A bot's conversation goes on after a failed turn and after Stop, so it
 *  takes none this way: it goes with the conversation or the bot. */
export const takesItsCards = (view: Thread): boolean => view.kind !== "bot" && (view.status === "stopped" || view.status === "failed");

const DAY_MS = 24 * 60 * 60_000;
const connectorOf = (pluginId: string, server: string): string => JSON.stringify([pluginId, server]);
