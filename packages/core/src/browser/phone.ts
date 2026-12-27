// The person's phone as a place for tabs (`browser.phone`, packages/protocol/src/browser.ts holds the messages). Where a
// computer's tabs live in its app, a paired phone's live in the phone's own web view, only while MOSS is open on it. The
// engine reaches it over a link stream it opens itself (`browser.phone`, `control` priority): JSON requests out, answers
// and tab events back. `PhoneBrowsers` is the service's view of the person's phones: which phones there are and under
// what name the Browser tool picks one, and, for each, an `AppTabPort` (`open`, `command`, `list`, `configure`) that
// carries the app port's calls to the phone. `BrowserService` keeps a phone's tab like any other (who owns it, whether
// the person holds it, its events), with that port in place of the app's.
//
// * A phone that isn't reachable, or doesn't say `ready` on the stream (MOSS isn't open on it, or it is an older app),
//   is asleep to the engine: every call says so, in `PHONE_BROWSER_ASLEEP`'s words.
// * A tab's events come from the phone that holds it only: `tab.changed`, `tab.closed`, `tab.held` (the person took the
//   tab on the phone, or left it) and `tab.stalled`.
import {
  PHONE_BROWSER_ASLEEP, PHONE_BROWSER_FRAME_BYTES, PHONE_BROWSER_LABEL, PHONE_BROWSER_MESSAGE_BYTES, PhoneBrowserEvent, PhoneBrowserPart, PhoneBrowserReply, TabView as TabViewSchema,
} from "@waifucave/moss-protocol";
import type { LinkStream, LinkTransport } from "../contracts/link-transport";
import type { AppTabCommand, BrowserNetworkConfig, TabOwner, TabPlace, TabView } from "./contract";
import { BrowserError, type BrowserErrorCode } from "./policy";
import type { AppTabPort } from "./service";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** How long a phone has to say `ready` after the engine opens the stream, and to answer one request. */
export const PHONE_READY_MS = 4_000;
export const PHONE_ASK_MS = 30_000;

/** A paired phone, as the registry has it. */
export interface PhoneDevice {
  device: string;
  /** The name the person gave it ("Sam's iPhone"). */
  name: string;
  /** Its OS, when the registry knows it. */
  os?: "ios" | "android";
}

/** A phone as an environment for agents (`list_environments`): its place name, the person's name for it, its OS, and whether
 *  it is online: its link is up, which it is only while its MOSS app is open and connected. */
export interface PhonePlace {
  name: string;
  device: string;
  online: boolean;
  os?: "ios" | "android";
  alias?: string;
  /** Confirmed by the app, separately from the link which may stay up in the background. */
  browser?: boolean;
}

/** What a phone's events do to the service, for the tab's own phone only. */
export interface PhoneSink {
  changed(device: string, tab: TabView): void;
  closed(device: string, id: string, by: "user" | "page" | "crash"): void;
  held(device: string, id: string, held: boolean): void;
  stalled(device: string, id: string, sinceMs: number): void;
  /** The phone's stream ended (it slept, MOSS closed on it, the link went, it broke the format) or the phone was
   *  unpaired: the tabs it held are gone from the engine's side. */
  gone(device: string): void;
}

export interface PhoneBrowsersOptions {
  /** `links`, when given, says which phones are online now (`environments`). */
  transport: Pick<LinkTransport, "connect" | "watch"> & Partial<Pick<LinkTransport, "links">>;
  /** The person's paired, unrevoked phones now. */
  list(): readonly PhoneDevice[];
  /** Whether `name` is one of the person's computers: a phone never takes a computer's name. */
  computerNamed?(name: string): boolean;
  sink: PhoneSink;
  readyMs?: number;
  askMs?: number;
  log?: (line: string) => void;
}

/** The name the Browser tool picks a phone by: its device name as a computer-style name (letters, digits and single
 *  hyphens, at most 63), and `-phone` after it where that would be a computer's name or empty. */
export function phonePlaceName(name: string, taken: (candidate: string) => boolean = () => false): string {
  const base = name.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56);
  const plain = base.length > 0 ? base : "phone";
  return taken(plain) || base.length === 0 ? `${plain === "phone" ? "my" : plain}-phone` : plain;
}

const KNOWN_CODES: ReadonlySet<string> = new Set<BrowserErrorCode>([
  "no_tab", "tab_closed", "held", "not_yours", "url_refused", "method_refused", "bad_viewport", "stalled", "app_failed", "no_app", "needs_ok", "read_only",
] as BrowserErrorCode[]);

/** One open stream to one phone: requests out, answers and events back, long messages in parts. */
class PhoneStream {
  private next = 0;
  private readonly asked = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; timer: ReturnType<typeof setTimeout> }>();
  private parts: string[] = [];
  private partsOf = 0;
  private partBytes = 0;
  private done = false;
  /** The phone's `ready` came: nothing before it counts. */
  private readySeen = false;
  available = false;
  private check?: Promise<void>;
  private unavailable = PHONE_BROWSER_ASLEEP;
  readonly ready: Promise<void>;
  private readyResolve!: () => void;
  private readyReject!: (e: unknown) => void;
  private readyTimer: ReturnType<typeof setTimeout>;

  constructor(private readonly stream: LinkStream, private readonly o: { readyMs: number; askMs: number; event(e: PhoneBrowserEvent): void; ended(): void; log(line: string): void }) {
    this.ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready.catch(() => undefined);
    this.readyTimer = setTimeout(() => this.fail(new BrowserError("no_app", PHONE_BROWSER_ASLEEP)), o.readyMs);
    stream.onData((bytes) => this.onBytes(bytes));
    stream.onEnd(() => this.fail(new BrowserError("no_app", PHONE_BROWSER_ASLEEP), false));
  }

  get live(): boolean {
    return !this.done;
  }

  /** The shared phone core says ready even on older builds with no browser UI. Only the app can answer tab.list.
   *  It repeats ready when it goes to the background or comes back. An older engine ignores the repeat. */
  checkApp(): void {
    this.available = false;
    const check = this.ask("tab.list", {}, this.o.readyMs).then((value) => {
      if (this.check === check) this.available = Array.isArray((value as { tabs?: unknown })?.tabs);
    }, (e: unknown) => {
      if (this.check === check) this.unavailable = e instanceof BrowserError && e.code === "no_app" ? e.message : PHONE_BROWSER_ASLEEP;
    });
    this.check = check;
  }

  async requireApp(): Promise<void> {
    while (this.check && !this.available) {
      const current = this.check;
      await current;
      if (current === this.check && !this.available) throw new BrowserError("no_app", this.unavailable);
    }
  }

  async ask(method: string, params: Record<string, unknown>, timeout = this.o.askMs): Promise<unknown> {
    if (this.done) throw new BrowserError("no_app", PHONE_BROWSER_ASLEEP);
    const id = ++this.next;
    const answer = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.asked.delete(id);
        reject(new BrowserError("app_failed", method === "tab.command"
          ? "the phone didn't answer in time: the page in this tab may be stuck. Close the tab, or open another one."
          : "the phone didn't answer in time"));
      }, timeout);
      this.asked.set(id, { resolve, reject, timer });
    });
    this.send({ id, method, params });
    return answer;
  }

  close(): void {
    this.fail(new BrowserError("no_app", PHONE_BROWSER_ASLEEP));
  }

  private send(msg: unknown): void {
    const text = JSON.stringify(msg);
    const bytes = enc.encode(text);
    if (bytes.byteLength <= PHONE_BROWSER_FRAME_BYTES) {
      void this.stream.write(bytes).catch(() => this.fail(new BrowserError("no_app", PHONE_BROWSER_ASLEEP)));
      return;
    }
    // Cut on character boundaries so each piece is text of its own (a piece is at most the frame size in UTF-8 bytes).
    const pieces: string[] = [];
    let from = 0;
    while (from < text.length) {
      let to = Math.min(text.length, from + Math.floor(PHONE_BROWSER_FRAME_BYTES / 4) - 64);
      if (to < text.length && text.charCodeAt(to - 1) >= 0xd800 && text.charCodeAt(to - 1) <= 0xdbff) to--;
      pieces.push(text.slice(from, to));
      from = to;
    }
    pieces.forEach((data, part) => void this.stream.write(enc.encode(JSON.stringify({ part, of: pieces.length, data }))).catch(() => this.fail(new BrowserError("no_app", PHONE_BROWSER_ASLEEP))));
  }

  private onBytes(bytes: Uint8Array): void {
    if (bytes.byteLength > PHONE_BROWSER_FRAME_BYTES + 1024) return this.fail(new BrowserError("app_failed", "the phone sent a frame that is too large"));
    let msg: unknown;
    try {
      msg = JSON.parse(dec.decode(bytes));
    } catch {
      return this.fail(new BrowserError("app_failed", "the phone sent something that isn't a message"));
    }
    const part = PhoneBrowserPart.safeParse(msg);
    // Parts of one message are never interleaved with another message.
    if (!part.success && this.parts.length > 0) return this.fail(new BrowserError("app_failed", "the phone sent a message in the middle of another"));
    if (part.success) {
      const p = part.data;
      if (p.part === 0) {
        this.parts = [];
        this.partsOf = p.of;
        this.partBytes = 0;
      }
      if (p.of !== this.partsOf || p.part !== this.parts.length) return this.fail(new BrowserError("app_failed", "the phone's message parts came out of order"));
      this.partBytes += p.data.length;
      if (this.partBytes > PHONE_BROWSER_MESSAGE_BYTES) return this.fail(new BrowserError("app_failed", "the phone sent a message that is too large"));
      this.parts.push(p.data);
      if (this.parts.length < this.partsOf) return;
      const whole = this.parts.join("");
      this.parts = [];
      try {
        msg = JSON.parse(whole);
      } catch {
        return this.fail(new BrowserError("app_failed", "the phone sent something that isn't a message"));
      }
    }
    this.onMessage(msg);
  }

  private onMessage(msg: unknown): void {
    if (!this.readySeen) {
      // The phone speaks first with `ready`; a reply or an event before it is nothing (it never answered a request, and
      // no tab of the engine's is the phone's yet).
      const first = PhoneBrowserEvent.safeParse(msg);
      if (first.success && first.data.ev === "ready") {
        this.readySeen = true;
        clearTimeout(this.readyTimer);
        this.readyResolve();
      }
      return;
    }
    const reply = PhoneBrowserReply.safeParse(msg);
    if (reply.success) {
      const r = reply.data;
      const waiting = this.asked.get(r.id);
      if (waiting === undefined) return;
      this.asked.delete(r.id);
      clearTimeout(waiting.timer);
      if (r.ok) waiting.resolve(r.value);
      else waiting.reject(new BrowserError((KNOWN_CODES.has(r.error.code) ? r.error.code : "app_failed") as BrowserErrorCode, r.error.message));
      return;
    }
    const ev = PhoneBrowserEvent.safeParse(msg);
    if (!ev.success) return;
    if (ev.data.ev === "ready") { this.checkApp(); return; }
    this.o.event(ev.data);
  }

  private fail(e: unknown, endStream = true): void {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.readyTimer);
    this.readyReject(e);
    for (const [, w] of this.asked) {
      clearTimeout(w.timer);
      w.reject(e);
    }
    this.asked.clear();
    if (endStream) {
      try { this.stream.end(); } catch { /* gone */ }
    }
    this.o.ended();
  }
}

export class PhoneBrowsers {
  private readonly streams = new Map<string, PhoneStream>();
  private readonly opening = new Map<string, Promise<PhoneStream>>();
  private readonly offWatch: () => void;

  constructor(private readonly opts: PhoneBrowsersOptions) {
    this.offWatch = opts.transport.watch((view) => {
      if (!view.up) this.streams.get(view.peer)?.close();
      else this.discover(view.peer);
    });
  }

  private discover(device: string): void {
    // Android pairings can omit the OS. An app response, never the OS label, proves availability.
    if (!this.streams.has(device) && !this.opening.has(device) && this.opts.list().some((p) => p.device === device)) {
      void this.stream(device).catch(() => undefined);
    }
  }

  /** The phones, each under the name the Browser tool picks it by. */
  places(): { name: string; device: string }[] {
    const isComputer = (c: string) => this.opts.computerNamed?.(c) === true;
    const out: { name: string; device: string }[] = [];
    const used = new Set<string>();
    for (const p of this.opts.list()) {
      let name = phonePlaceName(p.name, (c) => isComputer(c) || used.has(c));
      for (let n = 2; used.has(name); n++) name = `${phonePlaceName(p.name).slice(0, 55)}-${n}`;
      used.add(name);
      out.push({ name, device: p.device });
    }
    return out;
  }

  /** The phones as environments: each place, online only while its link is up (its app open and connected). In memory. */
  environments(): PhonePlace[] {
    const up = new Set((this.opts.transport.links?.() ?? []).filter((v) => v.up).map((v) => v.peer));
    const byDevice = new Map(this.opts.list().map((p) => [p.device, p]));
    return this.places().map((p) => {
      const d = byDevice.get(p.device);
      const online = up.has(p.device);
      if (online) this.discover(p.device);
      return { name: p.name, device: p.device, online, browser: online && this.streams.get(p.device)?.available === true,
        ...(d?.os === undefined ? {} : { os: d.os }), ...(d === undefined || d.name === p.name ? {} : { alias: d.name }) };
    });
  }

  /** The phone a place name picks (the name the tool uses, or the phone's device name as the person wrote it). */
  resolve(name: string): { name: string; device: string } | undefined {
    const places = this.places();
    const exact = places.find((p) => p.name === name);
    if (exact !== undefined) return exact;
    const lower = name.toLowerCase();
    const byDevice = this.opts.list().find((p) => p.name === name || p.name.toLowerCase() === lower);
    return byDevice === undefined ? undefined : places.find((p) => p.device === byDevice.device);
  }

  /** The app port's calls, carried to `device`. */
  port(device: string): AppTabPort {
    const ask = async (method: "tab.open" | "tab.command" | "tab.list", params: Record<string, unknown>) => {
      const stream = await this.stream(device);
      try {
        await stream.requireApp();
        return await stream.ask(method, params);
      } catch (e) {
        // A background app can still hold the tab. A no_app on a lost stream forgets all its tabs;
        // a refusal on the same live stream must leave them there for the return to the foreground.
        if (method === "tab.command" && stream.live && e instanceof BrowserError && e.code === "no_app") {
          throw new BrowserError("method_refused", e.message);
        }
        throw e;
      }
    };
    return {
      open: async (args: { id: string; owner: TabOwner; url?: string; place: TabPlace }): Promise<TabView> => {
        const answer = await ask("tab.open", { id: args.id, owner: args.owner, ...(args.url !== undefined ? { url: args.url } : {}) });
        return tabOf(answer);
      },
      command: (id: string, command: AppTabCommand) => ask("tab.command", { id, command }),
      list: async (): Promise<TabView[]> => {
        const answer = (await ask("tab.list", {})) as { tabs?: unknown };
        return (Array.isArray(answer?.tabs) ? answer.tabs : []).map(tabOf);
      },
      // The phone keeps its own network settings.
      configure: async (_config: BrowserNetworkConfig) => {},
    };
  }

  /** The phone was unpaired or revoked: its `browser.phone` stream is closed at once and gets no more commands. */
  deviceGone(device: string): void {
    this.streams.get(device)?.close();
    this.streams.delete(device);
  }

  dispose(): void {
    this.offWatch();
    for (const s of [...this.streams.values()]) s.close();
    this.streams.clear();
  }

  private async stream(device: string): Promise<PhoneStream> {
    // A phone still paired, unrevoked and a phone is the only one reached: a stream already open to one that no longer
    // is, is closed, never reused.
    if (!this.opts.list().some((p) => p.device === device)) {
      this.deviceGone(device);
      throw new BrowserError("no_computer", "that phone isn't paired with this environment any more");
    }
    let pending = this.opening.get(device);
    const live = this.streams.get(device);
    if (!pending && live?.live) return live;
    if (pending === undefined) {
      pending = this.openStream(device).finally(() => this.opening.delete(device));
      this.opening.set(device, pending);
    }
    return pending;
  }

  private async openStream(device: string): Promise<PhoneStream> {
    let link;
    try {
      link = await this.opts.transport.connect(device);
    } catch {
      throw new BrowserError("no_app", PHONE_BROWSER_ASLEEP);
    }
    const raw = link.openStream(PHONE_BROWSER_LABEL, "control", { v: 1 });
    const s = new PhoneStream(raw, {
      readyMs: this.opts.readyMs ?? PHONE_READY_MS,
      askMs: this.opts.askMs ?? PHONE_ASK_MS,
      log: (line) => this.opts.log?.(`[browser] phone: ${line}`),
      event: (e) => this.onEvent(device, e),
      ended: () => {
        if (this.streams.get(device) === s) this.streams.delete(device);
        this.opts.sink.gone(device);
      },
    });
    this.streams.set(device, s);
    try {
      await s.ready;
      s.checkApp();
    } catch (e) {
      this.streams.delete(device);
      try { raw.end(); } catch { /* gone */ }
      throw e;
    }
    return s;
  }

  private onEvent(device: string, e: PhoneBrowserEvent): void {
    const sink = this.opts.sink;
    switch (e.ev) {
      case "tab.changed": {
        const tab = TabViewSchema.safeParse(e.tab);
        if (tab.success) sink.changed(device, tab.data as TabView);
        return;
      }
      case "tab.closed":
        sink.closed(device, e.id, e.by ?? "user");
        return;
      case "tab.held":
        sink.held(device, e.id, e.held);
        return;
      case "tab.stalled":
        sink.stalled(device, e.id, e.sinceMs);
        return;
      case "ready":
        return;
    }
  }
}

function tabOf(raw: unknown): TabView {
  const tab = TabViewSchema.safeParse(raw);
  if (!tab.success) throw new BrowserError("app_failed", "the phone described a tab in a way the engine doesn't take");
  return tab.data as TabView;
}
