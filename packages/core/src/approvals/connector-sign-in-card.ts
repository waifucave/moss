// "Sign in" in the session itself: a connector (a plugin's remote MCP server) that waits for the person's sign-in is asked for with
// one small card where it is missed, so the person needn't look for a page. Raised when a session's call ran into it, and right after
// a connector was added from a session (`addedFrom`). The yes starts the sign-in and opens its page in the person's own browser on
// this environment; what went wrong comes back as the next card's sentence. Nothing waits on it: the agent was told in words.
//
// One card per session and connector at a time. After "Not now" that session isn't asked again until the connector was signed in once.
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
  log?(line: string): void;
}

export class ConnectorSignInCards {
  /** The open card by session and connector. */
  readonly #open = new Map<string, { card: string; pluginId: string; server: string }>();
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
  offer(session: string, pluginId: string, server: string, why?: string): boolean {
    const key = JSON.stringify([session, pluginId, server]);
    if (this.#open.has(key)) return true;
    if (this.#later.has(key) || this.#started.get(connectorOf(pluginId, server)) === session) return false;
    const who = this.#o.sessionOf(session);
    const what = this.#o.waiting(pluginId, server);
    if (who === undefined || what === undefined) return false;
    const card = this.#o.broker()?.raiseHeld(connectorSignInCard({ session, ...(who.bot === undefined ? {} : { bot: who.bot }), ...what, ...(why === undefined ? {} : { why }) }), (d) => {
      this.#open.delete(key);
      if (d.by !== "card") return;
      if (!d.allowed) return void this.#later.add(key);
      void this.start(session, pluginId, server).catch((err: unknown) => {
        this.offer(session, pluginId, server, err instanceof Error ? err.message : "The sign-in couldn't start.");
      });
    });
    if (card === undefined) return false;
    this.#open.set(key, { card, pluginId, server });
    return true;
  }

  /** The person said yes, in this session, to adding this connector: should its server ask for a sign-in, that session shows it at once. */
  addedFrom(session: string, pluginId: string): void {
    this.#addedFrom.set(pluginId, session);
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
    for (const [key, o] of [...this.#open]) {
      if (o.pluginId !== pluginId) continue;
      this.#open.delete(key);
      this.#o.broker()?.withdrawHeld({ cardId: o.card });
    }
    const ours = (at: string): boolean => (JSON.parse(at) as string[]).at(-2) === pluginId;
    for (const key of [...this.#later]) if (ours(key)) this.#later.delete(key);
    for (const at of [...this.#started.keys()]) if (ours(at)) this.#started.delete(at);
    this.#addedFrom.delete(pluginId);
  }

  /** The person's press on "Sign in" in this session, on the card or in its connectors row. */
  async start(session: string, pluginId: string, server: string): Promise<void> {
    const at = connectorOf(pluginId, server);
    this.#started.set(at, session);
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

const connectorOf = (pluginId: string, server: string): string => JSON.stringify([pluginId, server]);
