// A coding session's browser tab on ANOTHER of the person's computers, shown in this computer's browser panel (the coordinator's ruling of 2026-12-23: the page of a
// server that runs there, as the phone shows it). The page runs in that computer's own browser and stays there; what comes here is its newest picture, live once they
// take the tab over, and what goes there is then the person's input. Nothing new crosses the link but the one press that opens an address (`session.openPage`):
//
//   open, another address   session.openPage, answered by the computer that runs the session (`open`, given by the daemon)
//   the picture             browser.picture there, once a second while the panel shows the tab: nothing is streamed for a page that is only watched
//   the person's input      browser.stream there (as jpeg pictures) and browser.take on their first press, then a browser.input link stream; browser.giveBack
//                           ends them, and the pictures come again. That press only takes the tab: it was made on a picture, and the page can be another by
//                           now, so what they do counts from the first live picture on
//   its address and title   the tab_changed and tab_closed that computer tells the devices that use a tab
//
// Here such a tab is a tab of the session's own with an id of this computer's (`AWAY_TAB_PREFIX`), so the panel lists, shows and hides it like any other. Only the
// person's calls reach one: an agent works in the browser where its session runs, and never through here.
import { randomBytes } from "node:crypto";
import { AWAY_TAB_PREFIX, BROWSER_INPUT_LABEL, BROWSER_INPUT_LINE_MAX, BROWSER_METHODS, type TabInputEvent, type TabOwner, type TabView, type Viewport } from "@waifucave/moss-protocol";
import { z } from "zod";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkStream, LinkTransport } from "../contracts/link-transport";
import type { AsPerson } from "../links/as-person";
import type { TabFrame } from "../host/tab-frames";
import { PICTURE_MS } from "../screen/bot-screen";
import { BrowserError, sameOwner } from "./policy";
import type { BrowserEvent } from "./service";
import { encodeStreamAck, STREAM_LINK_LABEL, StreamFrameReader } from "./stream";

/** The pictures that may be on the way at once: enough for a link with a long round trip. */
const WINDOW = 4;
const STREAM_WAIT_MS = 10_000;
/** What that computer answers a call its MOSS doesn't know. */
/** A plain light ground, where the page a tab is on has no picture yet. */
const NO_PAGE = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL8AH//Z";
const UNKNOWN_THERE: ReadonlySet<string> = new Set(["refused", "invalid"]);

export interface ElsewhereOptions {
  transport: Pick<LinkTransport, "connect" | "onStream" | "onNotify" | "watch">;
  /** A computer of the person's by name. */
  computer(name: string): { device: string; online: boolean } | undefined;
  /** Opens an address in the session's browser on the computer that runs it, as the person's press (`session.openPage`). */
  open(session: string, page: { url: string; tab?: string }): Promise<TabView>;
  /** The person's own call there (links/as-person.ts). */
  call: AsPerson;
  log?(line: string): void;
  streamWaitMs?: number;
  pictureMs?: number;
}

interface Watch {
  readers: Set<(f: TabFrame) => void>;
  seq: number;
  latest?: TabFrame;
  /** That computer's id for the stream, once it answered. */
  stream?: string;
  link?: LinkStream;
  /** The page's own size, which the input's points are in: the stream's config. */
  size?: Viewport;
  ended: boolean;
  /** The number of the picture shown last. */
  number?: number;
  /** Pictures are being asked for. */
  looking?: boolean;
  /** The page is streamed: the person has it, or that computer's MOSS is older and gives no single pictures (`older`). */
  live: boolean;
  /** A picture of the stream is here: the person sees the page as it is. */
  framed?: boolean;
  /** The page it is on has no picture yet, and the panel says that it loads. */
  loading?: boolean;
  older?: true;
  /** The stream being started or shown now; an earlier one says nothing any more. */
  run?: object;
}
interface Away {
  id: string;
  computer: string;
  device: string;
  /** Its id there. */
  there: string;
  view: TabView;
  watch?: Watch;
  taking?: Promise<LinkStream>;
  /** Where the person's input goes, once the tab is theirs. */
  input?: LinkStream;
  /** That computer has said the tab is the person's since they took it here: only then does its "nobody's" end what was taken (one
   *  sent before the press can arrive after it). */
  heldThere?: boolean;
}

const Meta = z.object({ stream: z.string().min(1).max(128) });
const Answer = z.object({ stream: z.string().min(1).max(128) });
const Shown = BROWSER_METHODS.browserPicture.result;

export class TabsElsewhere {
  readonly #tabs = new Map<string, Away>();
  /** Picture streams, by `<device>|<stream>`: those that came before the answer naming them, and who waits for one. */
  readonly #early = new Map<string, { stream: LinkStream; timer: ReturnType<typeof setTimeout> }>();
  readonly #waiting = new Map<string, (s: LinkStream) => void>();
  readonly #offs: Unsubscribe[] = [];

  constructor(private readonly o: ElsewhereOptions, private readonly emit: (event: BrowserEvent) => void) {
    const t = o.transport;
    this.#offs.push(t.onStream(STREAM_LINK_LABEL, (stream, meta, from) => this.#stream(stream, meta, from)));
    this.#offs.push(t.onNotify("tab_changed", (params, from) => {
      const tab = (params as { tab?: TabView } | undefined)?.tab;
      const a = tab === undefined ? undefined : this.#there(from, tab.id);
      if (tab !== undefined && a !== undefined) this.#heard(a, tab);
    }));
    this.#offs.push(t.onNotify("tab_closed", (params, from) => {
      const a = this.#there(from, String((params as { id?: unknown } | undefined)?.id));
      if (a !== undefined) this.#gone(a);
    }));
    this.#offs.push(t.watch((view) => {
      const mine = [...this.#tabs.values()].filter((a) => a.device === view.peer);
      if (!view.up) for (const a of mine) { this.#unwatch(a, false); this.#patch(a, { heldByUser: false, loading: false }); }
      else if (mine.length > 0) void this.#back(mine);
    }));
  }

  has(id: string): boolean { return this.#tabs.has(id); }
  view(id: string): TabView | undefined { const a = this.#tabs.get(id); return a === undefined ? undefined : { ...a.view }; }
  views(owner?: TabOwner): TabView[] {
    return [...this.#tabs.values()].filter((a) => owner === undefined || sameOwner(a.view.owner, owner)).map((a) => ({ ...a.view }));
  }

  /** The person opens `url` in the session's browser on `computer`. */
  async open(session: string, computer: string, url: string): Promise<TabView> {
    const tab = await this.#open(session, { url });
    const { device } = this.#where(computer);
    const a = this.#there(device, tab.id) ?? this.#add(session, computer, device, tab);
    this.#heard(a, tab);
    return { ...a.view };
  }

  async navigate(id: string, url: string): Promise<TabView> {
    const a = this.#get(id);
    this.#heard(a, await this.#open((a.view.owner as { session: string }).session, { url, tab: a.there }));
    return { ...a.view };
  }

  /** Shown in the panel's view here: its picture starts when the window asks for it (`subscribe`). One tab per view. */
  show(id: string, view: string): TabView {
    const a = this.#get(id);
    this.leave(view, id);
    this.#patch(a, { place: "shown", view });
    const w = a.watch;
    if (w !== undefined && w.readers.size > 0) void (w.older === true ? this.#start(a, w) : this.#look(a, w));
    return { ...a.view };
  }

  hide(id: string): TabView {
    const a = this.#get(id);
    this.#patch(a, { place: "headless", view: undefined });
    if (a.taking !== undefined) void this.giveBack(id);
    if (a.watch?.live) this.#stopStream(a, a.watch);
    return { ...a.view };
  }

  /** Another tab takes the view `view`. */
  leave(view: string, except?: string): void {
    for (const a of [...this.#tabs.values()]) if (a.id !== except && a.view.view === view) this.hide(a.id);
  }

  /** The panel's tab is closed: it is let go of here; the page stays the session's, there. */
  close(id: string): void {
    const a = this.#get(id);
    if (a.view.heldByUser) void this.giveBack(id);
    this.#gone(a);
  }

  subscribe(id: string, fn: (f: TabFrame) => void): Unsubscribe {
    const a = this.#tabs.get(id);
    if (a === undefined) return () => {};
    const w = (a.watch ??= { readers: new Set(), seq: 0, ended: true, live: false });
    w.readers.add(fn);
    if (a.view.place === "shown" && w.latest !== undefined) fn(w.latest);
    if (a.view.place === "shown" && w.readers.size === 1) void (w.older === true ? this.#start(a, w) : this.#look(a, w));
    return () => {
      if (w.readers.delete(fn) && w.readers.size === 0 && a.watch === w) this.#unwatch(a, true);
    };
  }

  /** The person's input to the picture. Their first press takes the tab over there and does nothing else; a move or a scroll alone doesn't. */
  async input(id: string, events: readonly TabInputEvent[]): Promise<void> {
    const a = this.#get(id);
    if (a.taking === undefined) {
      if (!events.some((e) => e.kind === "ime" || ((e.kind === "mouse" || e.kind === "key") && e.type === "down"))) return;
      a.taking = this.#take(a);
      const taking = a.taking;
      taking.catch((e: unknown) => { if (a.taking === taking) this.#letGo(a); this.o.log?.(`a tab on ${a.computer} wasn't taken over: ${said(e)}`); });
      await taking;
      return;
    }
    const link = a.input;
    if (link === undefined || a.watch?.framed !== true) return;
    for (const e of events) {
      const line = new TextEncoder().encode(`${JSON.stringify(e)}\n`);
      if (line.byteLength <= BROWSER_INPUT_LINE_MAX) await link.write(line);
    }
  }

  async giveBack(id: string): Promise<void> {
    const a = this.#get(id);
    const taking = this.#letGo(a);
    this.#patch(a, { heldByUser: false });
    if (taking === undefined) return;
    await taking.catch(() => undefined);
    await this.#call(a.computer, "browser.giveBack", { id: a.there }).catch((e: unknown) => this.o.log?.(`a tab on ${a.computer} wasn't given back: ${said(e)}`));
  }

  dispose(): void {
    for (const off of this.#offs.splice(0)) off();
    for (const a of [...this.#tabs.values()]) this.#unwatch(a, true);
    for (const e of this.#early.values()) { clearTimeout(e.timer); e.stream.abort("the engine is closing"); }
    this.#early.clear();
    this.#tabs.clear();
  }

  // -----------------------------------------------------------------------------------------------

  #get(id: string): Away {
    const a = this.#tabs.get(id);
    if (a === undefined) throw new BrowserError("no_tab", `there's no tab ${id.slice(0, 64)} that this caller can use`);
    return a;
  }
  /** Their computer is back: what became of each tab meanwhile, and a panel that still shows one gets its picture again. */
  async #back(mine: Away[]): Promise<void> {
    const r = await this.#call(mine[0]!.computer, "browser.watchable", {}).catch(() => undefined) as { tabs?: TabView[] } | undefined;
    if (r?.tabs === undefined) return;
    for (const a of mine) {
      const now = r.tabs.find((t) => t.id === a.there);
      if (!this.#tabs.has(a.id)) continue;
      if (now === undefined) { this.#gone(a); continue; }
      this.#heard(a, now);
      const w = a.watch;
      if (w === undefined) continue;
      w.number = undefined;
      if (a.view.place === "shown" && w.older === true && w.ended) void this.#start(a, w);
    }
  }
  #there(device: string, id: string): Away | undefined {
    return [...this.#tabs.values()].find((a) => a.device === device && a.there === id);
  }
  #where(computer: string): { device: string } {
    const c = this.o.computer(computer);
    if (c === undefined) throw new BrowserError("no_computer", `there's no environment called ${computer.slice(0, 128)} among yours`);
    if (!c.online) throw new BrowserError("computer_offline", `${computer} can't be reached now, so its browser can't either. Try again when it's back.`);
    return c;
  }
  async #open(session: string, page: { url: string; tab?: string }): Promise<TabView> {
    try {
      return await this.o.open(session, page);
    } catch (e) {
      throw e instanceof BrowserError ? e : new BrowserError("app_failed", said(e));
    }
  }

  #add(session: string, computer: string, device: string, tab: TabView): Away {
    const a: Away = { id: `${AWAY_TAB_PREFIX}${randomBytes(9).toString("base64url")}`, computer, device, there: tab.id, view: { ...tab, owner: { kind: "session", session }, computer, place: "headless", heldByUser: false } };
    delete a.view.view;
    a.view.id = a.id;
    this.#tabs.set(a.id, a);
    return a;
  }

  /** What that computer says of the tab: its page is its own; where it is shown, and whether the person has it, is this computer's. */
  #heard(a: Away, tab: TabView): void {
    const { icon: _icon, ...rest } = a.view;
    a.view = { ...rest, url: tab.url, title: tab.title, loading: tab.loading || a.watch?.loading === true, viewport: tab.viewport, ...(tab.icon !== undefined ? { icon: tab.icon } : {}) };
    if (tab.heldByUser) { if (a.taking !== undefined) a.heldThere = true; }
    // Given back there (its own person took it, its page went): what was taken from here is over.
    else if (a.heldThere === true) this.#letGo(a);
    this.emit({ type: "tab_changed", tab: { ...a.view } });
  }
  /** What was taken from here is over: its input ends, and the next press takes the tab anew. */
  #letGo(a: Away): Promise<LinkStream> | undefined {
    const { taking } = a;
    a.taking = a.input = undefined;
    a.heldThere = undefined;
    a.view.heldByUser = false;
    this.#still(a);
    void taking?.then((s) => s.end(), () => undefined);
    return taking;
  }
  #patch(a: Away, patch: { heldByUser?: boolean; loading?: boolean; place?: TabView["place"]; view?: string | undefined }): void {
    const { view, ...rest } = { ...a.view, ...patch };
    a.view = { ...rest, ...(view !== undefined ? { view } : {}) };
    if (this.#tabs.has(a.id)) this.emit({ type: "tab_changed", tab: { ...a.view } });
  }
  #gone(a: Away): void {
    this.#unwatch(a, true);
    if (this.#tabs.delete(a.id)) this.emit({ type: "tab_closed", id: a.id, computer: a.computer });
  }

  async #call(computer: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    this.#where(computer);
    return this.o.call(computer, method, params);
  }

  /** The tab's newest picture, and each new one, for as long as the panel shows it and nobody here has taken it over. */
  async #look(a: Away, w: Watch): Promise<void> {
    if (w.looking === true) return;
    w.looking = true;
    const wanted = (): boolean => a.watch === w && a.view.place === "shown" && w.readers.size > 0 && !w.live;
    try {
      while (wanted()) {
        try {
          const { image, loading } = Shown.parse(await this.#call(a.computer, "browser.picture", { id: a.there, ...(w.number === undefined ? {} : { after: w.number }) }));
          if (!wanted()) break;
          if (loading === true && w.loading !== true) {
            w.loading = true;
            w.number = undefined;
            this.#show(a, w, NO_PAGE, a.view.viewport);
            this.#patch(a, { loading: true });
          }
          if (image !== undefined) {
            w.number = image.number;
            this.#show(a, w, image.data, a.view.viewport);
            if (w.loading === true) { w.loading = false; this.#patch(a, { loading: false }); }
          }
        } catch (e) {
          if (wanted() && e instanceof ContractError && UNKNOWN_THERE.has(e.code)) {
            this.o.log?.(`${a.computer} gives no single pictures of a tab (${said(e)}); it is streamed`);
            w.older = true;
            void this.#start(a, w);
            break;
          }
          // (Out of reach, or busy: its picture comes again when it is back.)
        }
        await new Promise<void>((done) => { (setTimeout(done, this.o.pictureMs ?? PICTURE_MS) as { unref?: () => void }).unref?.(); });
      }
    } finally { w.looking = false; }
  }
  #show(a: Away, w: Watch, data: string, size: Viewport): void {
    w.latest = { tab: a.id, seq: ++w.seq, format: "jpeg", width: size.width, height: size.height, data, at: Date.now() };
    for (const fn of w.readers) { try { fn(w.latest); } catch { /* a reader's own */ } }
  }
  /** The page is the agent's again: its stream ends, and what is seen of it are pictures. */
  #still(a: Away): void {
    const w = a.watch;
    if (w === undefined || !w.live || w.older === true) return;
    this.#stopStream(a, w);
    w.number = undefined;
    void this.#look(a, w);
  }
  #stopStream(a: Away, w: Watch): void {
    w.live = w.framed = false;
    w.ended = true;
    w.run = w.link = w.stream = undefined;
    this.#stopThere(a);
  }

  async #start(a: Away, w: Watch): Promise<void> {
    if (!w.ended || a.view.place !== "shown") return;
    w.ended = false;
    w.live = true;
    w.framed = false;
    const run = w.run = {};
    try {
      const { stream } = Answer.parse(await this.#call(a.computer, "browser.stream", { id: a.there, on: true, codecs: ["jpeg"], window: WINDOW }));
      const link = await this.#arrives(a.device, stream);
      // (Whoever let go of it told that computer.)
      if (a.watch !== w || w.run !== run) { link.abort("nobody watches"); return; }
      w.stream = stream;
      w.link = link;
      const reader = new StreamFrameReader();
      const over = (): void => {
        if (w.link !== link) return;
        w.ended = true;
        w.link = w.stream = undefined;
        w.framed = false;
        if (a.watch === w && a.taking !== undefined) {
          this.#letGo(a);
          this.#patch(a, { heldByUser: false });
        }
      };
      link.onEnd(over);
      link.onData((bytes) => {
        let chunks;
        try { chunks = reader.push(bytes); } catch (e) { this.o.log?.(`the picture of a tab on ${a.computer} broke: ${said(e)}`); over(); link.abort("not a picture stream"); return; }
        for (const c of chunks) {
          if (w.link !== link) return;
          if (c.kind === "ended") { over(); return; }
          if (c.kind === "config") { w.size = { width: c.width, height: c.height }; continue; }
          void Promise.resolve(link.write(encodeStreamAck(c.timestamp))).catch(() => undefined);
          w.framed = true;
          if (w.loading === true) { w.loading = false; this.#patch(a, { loading: false }); }
          this.#show(a, w, Buffer.from(c.data).toString("base64"), w.size ?? a.view.viewport);
        }
      });
    } catch (e) {
      if (w.run === run) w.ended = true;
      this.o.log?.(`no picture of a tab on ${a.computer}: ${said(e)}`);
    }
  }

  /** The picture stops: nobody shows it (`tell`: that computer hears so), or its link went. */
  #unwatch(a: Away, tell: boolean): void {
    const w = a.watch, held = a.view.heldByUser;
    if (tell) a.watch = undefined;
    this.#letGo(a);
    if (held) this.#patch(a, { heldByUser: false });
    if (w === undefined) return;
    if (w.loading === true) { w.loading = false; this.#patch(a, { loading: false }); }
    if (tell) { if (w.live) this.#stopStream(a, w); }
    // (An older one's stream is started again when it is back.)
    else if (w.older === true) { w.ended = true; w.link = undefined; }
  }
  #stopThere(a: Away): void {
    void this.#call(a.computer, "browser.stream", { id: a.there, on: false }).catch(() => undefined);
  }

  async #take(a: Away): Promise<LinkStream> {
    const w = a.watch;
    if (w !== undefined) await this.#start(a, w);
    const stream = w?.stream;
    if (stream === undefined || w?.link === undefined) throw new BrowserError("app_failed", "the page's picture isn't here yet");
    await this.#call(a.computer, "browser.take", { id: a.there, stream });
    const link = await this.o.transport.connect(a.device);
    const input = link.openStream(BROWSER_INPUT_LABEL, "control", { stream });
    // (Given back while it was being taken: the stream ends as it opens.)
    if (a.taking !== undefined) { a.input = input; this.#patch(a, { heldByUser: true }); }
    // (One that ends after another was opened says nothing of that one.)
    const mine = a.taking;
    input.onEnd(() => { if (a.taking !== undefined && a.taking === mine) { this.#letGo(a); this.#patch(a, { heldByUser: false }); } });
    return input;
  }

  #arrives(device: string, stream: string): Promise<LinkStream> {
    const key = `${device}|${stream}`;
    const got = this.#early.get(key);
    if (got !== undefined) { clearTimeout(got.timer); this.#early.delete(key); return Promise.resolve(got.stream); }
    return new Promise((done, fail) => {
      const timer = setTimeout(() => { this.#waiting.delete(key); fail(new BrowserError("app_failed", "the page's picture didn't arrive")); }, this.o.streamWaitMs ?? STREAM_WAIT_MS);
      this.#waiting.set(key, (s) => { clearTimeout(timer); done(s); });
    });
  }
  #stream(stream: LinkStream, meta: unknown, from: string): void {
    const m = Meta.safeParse(meta);
    if (!m.success || ![...this.#tabs.values()].some((a) => a.device === from)) { stream.abort("not a picture this environment asked for"); return; }
    const key = `${from}|${m.data.stream}`;
    const waiter = this.#waiting.get(key);
    if (waiter !== undefined) { this.#waiting.delete(key); waiter(stream); return; }
    const timer = setTimeout(() => { this.#early.delete(key); stream.abort("no panel here asked for it"); }, this.o.streamWaitMs ?? STREAM_WAIT_MS);
    this.#early.set(key, { stream, timer });
  }
}

const said = (e: unknown): string => (e instanceof ContractError || e instanceof Error ? e.message : String(e));
