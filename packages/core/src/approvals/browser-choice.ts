// What the person sees when their own browser can't be used by a bot or an agent here, and how a conversation goes on when they
// stop using an app themselves. Both come from OpenSky (`opensky/access`, its `blocked` and `busy` questions; approvals/app-access.ts
// holds the answers about apps).
//
// * **Can't be used** (`blocked`): one small card in the conversation, with what the person can do about it and "Use MOSS's browser".
//   Never steps in a message. A coding agent waits for the answer as it does for an app's card; a bot goes on, and hears it.
//   One card per conversation; "Not now" holds until that turn ends. At read-only, and on a phone, there is none.
// * **macOS's permissions**: "Set up access" opens the guide MOSS Screen has for them. Once both are given, also without this
//   card, its cards go and the conversations hear that they can go on.
// * **The person is using the app** (`busy`): the conversation is told to say so in one line, and hears once when they have stopped.
//   Not a routine's own run, which nobody reads by then.
// * **Connecting it** (browser/own-browser.ts): once, in passing, when an agent had to stop because the person was using their browser,
//   and where it can't be used as an app at all, a card offers "Connect Chrome". The press does what can be done from here; the next
//   card says the one thing left to do in the browser, and goes by itself once it is connected. The conversation hears that.
// * A conversation of another environment gets both where it is (`AccessThere.offer`, app-access-link.ts); what a button does
//   happens here, where the app is.
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { whileCardWaits } from "./card-waits";
import type { MossApprovalBroker, MossApprovalRequest } from "./broker";
import { ACCESS_VERSION, AGENT_WAIT_MS, accessRowId, cardName, type AccessAnswer, type AccessAsker } from "./app-access";
import { APP_ACCESS_OWN_BROWSER } from "@waifucave/moss-protocol";
import { OPENSKY_ROWS } from "./opensky-rows";
import { plainOf } from "./strings";
import type { ApprovalDecision } from "../contracts/approval-broker";
import { browserOfApp, extensionName, type OwnBrowser } from "../browser/own-browser";
import type { CardWords } from "./card-words";

/** The two questions' name in what this side declares (`capabilities.experimental["opensky/access"]`). */
export const BROWSER_CHOICE_TAKES = { blocked: true, busy: true } as const;

export const BLOCKED_WHYS = ["refused", "permissions", "reopen", "unavailable"] as const;
export type BlockedWhy = (typeof BLOCKED_WHYS)[number];
/** The cards of connecting it: this environment's own, never a question of OpenSky's. */
export const CONNECT_WHYS = ["connect", "connect-instead", "adding"] as const;
export type CardWhy = BlockedWhy | (typeof CONNECT_WHYS)[number];
const isConnect = (why: CardWhy): boolean => (CONNECT_WHYS as readonly string[]).includes(why);

const Said = { version: z.literal(ACCESS_VERSION), id: z.string().min(1).max(512), name: z.string().max(512), session: z.string().min(1).max(256) };
export const BlockedQuestion = z.object({ ...Said, kind: z.literal("blocked"), why: z.enum(BLOCKED_WHYS) });
export type BlockedQuestion = z.infer<typeof BlockedQuestion>;
export const BusyQuestion = z.object({ ...Said, kind: z.literal("busy") });
export type BusyQuestion = z.infer<typeof BusyQuestion>;
/** The notification that the person has stopped using it. */
export const FreeNotice = z.object({ ...Said, /** The session got through by itself: it waits no longer, and has nothing to hear. */ through: z.literal(true).optional() });

/** The card's answers: MOSS's own browser, the guide to macOS's permissions, "it is open again", connecting their browser, the page to add
 *  its extension from once more, and none of it. */
export const BROWSER_CHOICES = ["builtin", "setup", "again", "connect", "page", "no"] as const;
export type BrowserChoiceId = (typeof BROWSER_CHOICES)[number];

/** What the card asks, by why the browser can't be used. `app`: the name on the window the person reads it in. */
function cardOf(why: CardWhy, name: string, id: string, app: string): { title: string; note: string; words: CardWords; options: NonNullable<MossApprovalRequest["options"]> } {
  const builtin = { id: "builtin", kind: "approve", label: `Use ${app}'s browser` } as const;
  const no = { id: "no", kind: "deny", label: "Not now" } as const;
  const kind = browserOfApp(id), called = kind?.name ?? name;
  const connect = { id: "connect", kind: "approve", label: `Connect ${called}` } as const;
  const instead: CardWords = { title: `Use ${app}'s browser instead?`, does: `go on in ${app}'s own browser` };
  switch (why) {
    case "connect": return { words: { title: `Connect ${called}?`, does: `work in ${called} behind your windows` }, title: `Let agents work in ${called} behind your windows?`, note: `They get tabs of their own and leave yours alone. It adds ${extensionName(kind ?? { key: "" })}.`, options: [connect, no] };
    case "connect-instead": return { words: { title: `Connect ${called}?`, does: `use ${called} from ${app}` }, title: `Connect ${called} to ${app}?`, note: `In this desktop session your agents can only use it through ${extensionName(kind ?? { key: "" })}.`, options: [connect, builtin, { ...no, more: true }] };
    case "adding": return { words: { title: "Add its extension?", does: `work in ${called} through its extension` }, title: `Add ${extensionName(kind ?? { key: "" })}`, note: `${name} shows its page now. Everything goes on by itself once it is added.`, options: [{ id: "page", kind: "approve", label: "Show the page again" }, builtin, { ...no, more: true }] };
    case "refused": return { words: instead, title: `Use ${app}'s browser instead?`, note: `You don't let bots and agents use ${name}. You can change that in Settings.`, options: [builtin, no] };
    case "permissions": return { words: { title: "Set up access?", does: `use ${name}` }, title: `Allow ${app} to use ${name}?`, note: "macOS asks you for two permissions first.", options: [{ id: "setup", kind: "approve", label: "Set up access" }, builtin, { ...no, more: true }] };
    case "reopen": return { words: { title: `Open ${called} again?`, says: `can use ${name} once you have closed it and opened it again` }, title: `Close ${name} and open it again once`, note: "Then your bots and agents can use it.", options: [{ id: "again", kind: "approve", label: "It's open again" }, builtin, { ...no, more: true }] };
    case "unavailable": return { words: instead, title: `Use ${app}'s browser instead?`, note: `${name} can't be used here right now.`, options: [builtin, no] };
  }
}

/** The card, raised where the conversation is. `on`: the browser's environment, when that is another one. */
export function blockedRequest(q: { id: string; name: string; why: CardWhy }, who: { session: string; bot?: string; waits: boolean }, computer: string, on?: string): MossApprovalRequest {
  const name = cardName(q.id, q.name);
  const { title, note, words, options } = cardOf(q.why, on === undefined ? name : `${name} on ${on}`, q.id, who.bot === undefined ? "MOSS Code" : "MOSS");
  return {
    kind: "tool", session: who.session, ...(who.bot === undefined ? {} : { bot: who.bot }), origin: who.waits ? "user" : "bot", computers: [computer], effect: "screen", cardAlways: true,
    // Its app wasn't looked up when macOS's permissions are missing or MOSS Screen can't run (it is then known by its name alone): the card has the browser's own mark.
    // A card about its extension has OpenSky's logo: that is what is added.
    access: { kind: "app", row: isConnect(q.why) ? OPENSKY_ROWS.connect : accessRowId(q.why === "permissions" || q.id === q.name ? APP_ACCESS_OWN_BROWSER : q.id), name, title },
    fields: { reason: { type: "text", text: plainOf(note) }, computer: { type: "text", text: plainOf(computer) } },
    options, words,
  };
}

export const browserChoiceOf = (d: ApprovalDecision): BrowserChoiceId | undefined => {
  const c = d.by === "card" ? BROWSER_CHOICES.find((x) => x === d.optionId) : undefined;
  return c === undefined || (c !== "no") !== d.allowed ? undefined : c;
};

/** What the conversation's own environment is told, by its name on the wire too: "busy" and "through" are for its sign alone. */
export const BROWSER_WORDS = ["builtin", "ready", "again", "free", "connected", "busy", "through"] as const;
export type BrowserWord = (typeof BROWSER_WORDS)[number];
/** The app as the person calls it, for the line under a conversation that waits for them to stop using it. */
export const calledApp = (q: { id: string; name: string }): string => cardName(q.id, q.name).replace(/^(?:Google|Microsoft) (?=\S)/, "");

/** What the conversation is told when something changed after its call ended. `name`: the app's, with its environment where that is another. */
export function browserWord(what: Exclude<BrowserWord, "busy" | "through">, name: string): string {
  switch (what) {
    case "builtin": return `The person wants you to use MOSS's own browser instead of ${name}: cua.browsers.get("builtin"). Go on there with what you needed it for.`;
    case "ready": return `${name} can be used now. Go on with what you needed it for.`;
    case "again": return `The person has closed ${name} and opened it again. Try it again and go on with what you needed it for.`;
    case "connected": return `${name} is connected now. Work there in tabs of your own from here on: cua.browsers.get("extension"). They stay behind what the person does.`;
    case "free": return `The person has stopped using ${name}. Look at it again and go on where you were.`;
  }
}

/** `given`: apps can be used. `missing`: macOS wants the person's permissions first. `none`: MOSS Screen can't run here, or doesn't answer. */
export type ScreenAccess = "given" | "missing" | "none";

export interface BrowserChoiceOptions {
  broker(): Pick<MossApprovalBroker, "raiseHeld" | "withdrawHeld"> | undefined;
  computer(): string;
  /** What macOS lets MOSS Screen do here, and the guide to its permissions; none on another system. */
  screen(): { access(): Promise<ScreenAccess>; guide(): Promise<void>; watch(fn: (open: boolean) => void): () => void } | undefined;
  /** Connecting the person's browser, where that is offered (browser/own-browser.ts). */
  own?: Pick<OwnBrowser, "offers" | "takeOffer" | "connect" | "page">;
  /** Whether the conversation's call now running may only look. */
  readOnly(session: string): boolean;
  tell(session: string, text: string): void;
  /** The conversation waits for the person to stop using this app, or no longer. */
  waits?(session: string, app: string | undefined): void;
  log?(line: string): void;
  /** Tests: a shorter wait. */
  agentWaitMs?: number;
}

/** How long "Not now" holds at most. */
const NOT_NOW_MS = 5 * 60_000;

interface Open {
  ask: string;
  q: { id: string; name: string; session: string; why: CardWhy };
  who: AccessAsker;
  cardId?: string;
  waiting: Set<(a: AccessAnswer) => void>;
  /** A call went on without the answer: the conversation hears it. */
  tell: boolean;
  /** The person chose to set macOS's permissions up: the card is gone, the conversation waits for them. */
  setup?: boolean;
}

export class BrowserChoice {
  readonly #o: BrowserChoiceOptions;
  readonly #open = new Map<string, Open>();
  /** Conversations whose person said "Not now", and when: until their turn ends, or a few minutes (another environment's turn ends unheard). */
  readonly #notNow = new Map<string, number>();
  /** By the session as its own environment names it: who waits for the person to stop. */
  readonly #busy = new Map<string, { who: AccessAsker; q: { id: string; name: string } }>();
  #watched: (() => void) | undefined;

  constructor(o: BrowserChoiceOptions) { this.#o = o; }

  /** `accept`: MOSS's browser. `cancel`: the card is there, or the person is setting it up. `decline`: nothing is shown, or "Not now". */
  async blocked(q: BlockedQuestion, who: AccessAsker): Promise<AccessAnswer> {
    return this.#ask(q.why === "unavailable" && this.#o.own?.offers(q.id) === true ? { ...q, why: "connect-instead" } : q, who);
  }

  async #ask(q: Open["q"], who: AccessAsker): Promise<AccessAnswer> {
    if (this.#o.readOnly(who.session) || Date.now() - (this.#notNow.get(who.session) ?? Number.NEGATIVE_INFINITY) < NOT_NOW_MS) return "decline";
    if (who.there !== undefined && who.there.offer === undefined) return "decline";
    if (q.why === "permissions") {
      const screen = this.#o.screen(), access = await screen?.access().catch((): ScreenAccess => "none") ?? "given";
      // Both are given: the helper is only starting again, and the server's own words say so.
      if (access === "given") return "decline";
      // Without MOSS Screen there is nothing to set up, and trying again changes nothing: the person hears it, and has MOSS's browser.
      if (access === "none") q = { ...q, why: "unavailable" };
      else this.#watched ??= screen!.watch((open) => { if (!open) void this.#permissions(); });
    }
    let open = this.#open.get(who.session);
    if (open !== undefined && (open.q.id !== q.id || open.q.why !== q.why)) { this.#end(open, "cancel"); open = undefined; }
    if (open === undefined) {
      const fresh: Open = open = { ask: randomBytes(12).toString("hex"), q, who, waiting: new Set(), tell: false };
      this.#open.set(who.session, fresh);
      const shown = who.there === undefined ? this.#raise(fresh)
        : await who.there.offer!({ ask: fresh.ask, id: q.id, name: q.name, why: q.why }).then(() => true, () => false);
      if (!shown) { if (this.#open.get(who.session) === fresh) this.#open.delete(who.session); return "decline"; }
      if (this.#open.get(who.session) !== fresh) return "cancel";
    }
    if (!who.waits || open.setup === true) { open.tell = true; return "cancel"; }
    return this.#wait(open);
  }

  #raise(open: Open): boolean {
    const cardId = this.#o.broker()?.raiseHeld(blockedRequest(open.q, open.who, this.#o.computer()), (d) => {
      if (this.#open.get(open.who.session) === open) this.#chosen(open, browserChoiceOf(d));
    });
    if (cardId === undefined) return false;
    open.cardId = cardId;
    return true;
  }

  #wait(open: Open): Promise<AccessAnswer> {
    return whileCardWaits(() => new Promise((resolve) => {
      const done = (a: AccessAnswer) => { clearTimeout(timer); open.waiting.delete(done); resolve(a); };
      const timer = setTimeout(() => { open.tell = true; done("cancel"); }, this.#o.agentWaitMs ?? AGENT_WAIT_MS);
      (timer as { unref?: () => void }).unref?.();
      open.waiting.add(done);
    }));
  }

  /** The person's answer on the card another environment showed. */
  answered(session: string, ask: string, choice: BrowserChoiceId | undefined): void {
    const open = this.#open.get(session);
    if (open !== undefined && open.ask === ask && open.who.there !== undefined) this.#chosen(open, choice, false);
  }

  #chosen(open: Open, choice: BrowserChoiceId | undefined, close = true): void {
    if (choice === "setup") {
      open.setup = true;
      open.cardId = undefined;
      open.tell = true;
      for (const w of [...open.waiting]) w("cancel");
      void this.#o.screen()?.guide().catch((err: unknown) => this.#o.log?.(`[app access] the permission window didn't open: ${err instanceof Error ? err.message : String(err)}`));
      return;
    }
    if (choice === "connect" || choice === "page") {
      const own = this.#o.own;
      open.cardId = undefined;
      open.tell = true;
      for (const w of [...open.waiting]) w("cancel");
      void (choice === "connect" ? own?.connect(open.q.id) ?? Promise.reject(new Error("it isn't offered here")) : own?.page() ?? Promise.resolve())
        .then(() => this.#again(open, "adding"), (err: unknown) => {
          this.#o.log?.(`[app access] their browser wasn't connected: ${err instanceof Error ? err.message : String(err)}`);
          this.#end(open, "cancel");
        });
      return;
    }
    if (choice === "no") this.#notNow.set(open.who.session, Date.now());
    open.cardId = undefined;
    this.#end(open, choice === undefined ? "cancel" : choice, close);
  }

  /** The same question's next card. */
  async #again(open: Open, why: CardWhy): Promise<void> {
    if (this.#open.get(open.who.session) !== open) return;
    open.q = { ...open.q, why };
    open.ask = randomBytes(12).toString("hex");
    const shown = open.who.there === undefined ? this.#raise(open)
      : await open.who.there.offer?.({ ask: open.ask, id: open.q.id, name: open.q.name, why }).then(() => true, () => false);
    if (shown !== true) this.#end(open, "cancel");
  }

  /** Their browser is connected: every conversation with a card about that goes on there. */
  connected(): void {
    for (const open of [...this.#open.values()]) if (isConnect(open.q.why)) {
      open.tell = true;
      this.#end(open, "connected");
      // It works behind what the person does from here on: it waits no longer for them to stop.
      const was = this.#busy.get(open.q.session);
      if (was !== undefined) { this.#busy.delete(open.q.session); this.#over(was.who, was.q); }
    }
  }

  /** Ends the question: waiting calls hear it, and a conversation that went on without it is told. */
  #end(open: Open, how: BrowserChoiceId | "ready" | "connected" | "cancel", close = true): void {
    if (this.#open.get(open.who.session) === open) this.#open.delete(open.who.session);
    const waited = open.waiting.size > 0;
    // Ready, or opened again: the call that waits has already failed, so it hears that something was chosen, and the message says what.
    for (const w of [...open.waiting]) w(how === "builtin" ? "accept" : how === "no" ? "decline" : "cancel");
    if (open.cardId !== undefined) this.#o.broker()?.withdrawHeld({ cardId: open.cardId });
    if (close && open.who.there !== undefined) open.who.there.unoffer?.(open.ask);
    if (how === "cancel" || how === "no" || how === "setup" || how === "connect" || how === "page") return;
    if (open.tell || (waited && how !== "builtin")) this.#tell(open.who, how, open.q);
  }

  #tell(who: AccessAsker, what: Exclude<BrowserWord, "busy" | "through">, q: { id: string; name: string }): void {
    if (who.there !== undefined) { who.there.word?.(what, q.id, q.name); return; }
    this.#o.tell(who.session, browserWord(what, toldBrowser(q)));
  }

  /** The guide to macOS's permissions closed: with both given, every conversation that waited for them goes on. */
  async #permissions(): Promise<void> {
    const given = await this.#o.screen()?.access().catch(() => "none") === "given";
    for (const open of [...this.#open.values()]) {
      if (open.q.why !== "permissions") continue;
      if (given) { if (open.waiting.size === 0) open.tell = true; this.#end(open, "ready"); }
      // Closed without them: the next try shows the card again.
      else if (open.setup === true) this.#end(open, "cancel");
    }
  }

  /** `accept`: the conversation will hear when the person has stopped. */
  busy(q: BusyQuestion, who: AccessAsker, heard: boolean): AccessAnswer {
    if (!heard || (who.there !== undefined && who.there.word === undefined)) return "cancel";
    this.#busy.set(q.session, { who, q: { id: q.id, name: q.name } });
    this.#waits(who, q);
    if (this.#open.get(who.session) === undefined && !this.#o.readOnly(who.session) && this.#o.own?.takeOffer(q.id) === true) void this.#ask({ id: q.id, name: q.name, session: q.session, why: "connect" }, { ...who, waits: false });
    return "accept";
  }

  /** The person has stopped. `session`: as the server knows it. */
  free(q: { id: string; name: string; session: string; through?: true | undefined }): void {
    const who = this.#busy.get(q.session)?.who;
    if (who === undefined) return;
    this.#busy.delete(q.session);
    this.#over(who, q);
    if (q.through !== true) this.#tell(who, "free", q);
  }

  /** Its conversation waits no longer. An environment elsewhere takes the sign away here, and says its word after it. */
  #over(who: AccessAsker, q: { id: string; name: string }): void {
    if (who.there === undefined) this.#o.waits?.(who.session, undefined);
    else who.there.word?.("through", q.id, q.name);
  }

  #waits(who: AccessAsker, q: { id: string; name: string }): void {
    if (who.there === undefined) this.#o.waits?.(who.session, calledApp(q));
    else who.there.word?.("busy", q.id, q.name);
  }

  /** The server these sessions asked is gone, and with it the look at whether the person has stopped: nobody waits for it. */
  gone(sessions: readonly string[]): void {
    for (const session of sessions) {
      const was = this.#busy.get(session);
      if (was === undefined) continue;
      this.#busy.delete(session);
      this.#over(was.who, was.q);
    }
  }

  turnEnded(session: string): void { this.#notNow.delete(session); }

  sessionEnded(session: string): void {
    this.#notNow.delete(session);
    for (const [s, { who }] of [...this.#busy]) if (who.session === session) this.#busy.delete(s);
    const open = this.#open.get(session);
    if (open !== undefined) this.#end(open, "cancel");
  }

  botGone(bot: string): void {
    for (const open of [...this.#open.values()]) if (open.who.bot === bot) this.#end(open, "cancel");
    for (const [s, { who }] of [...this.#busy]) if (who.bot === bot) this.#busy.delete(s);
  }
}

/** The app as a message to the agent names it. */
export const toldBrowser = (q: { id: string; name: string }): string => cardName(q.id, q.name).replace(/^your /, "their ");
