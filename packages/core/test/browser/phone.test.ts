// The person's phone as a place for the Browser tool's tabs (`phone.ts`): a fake phone speaks `browser.phone` on an
// in-memory link stream (`packages/protocol/src/browser.ts` holds the messages), and the tool's own `browser.*` calls
// (`browserApiHandlers`) open a tab on it, read it, click it; an asleep phone says so; a tab the person holds on the
// phone refuses the bot; the phone's tab events reach the service. No network, no browser.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller, LinkView } from "@waifucave/moss-protocol";
import { PHONE_BROWSER_ASLEEP, PHONE_BROWSER_FRAME_BYTES, PHONE_BROWSER_LABEL, PHONE_BROWSER_LIMITS } from "@waifucave/moss-protocol";
import type { Link, LinkPriority, LinkStream, LinkTransport } from "../../src/contracts/link-transport";
import { BrowserService, PhoneBrowsers, phonePlaceName, type PhoneSink } from "../../src/browser";
import type { AppTabCommand, TabView } from "../../src/browser/contract";
import { browserApiHandlers } from "../../src/browser/api-handlers";
import type { ApiCallContext, ApiHandler } from "../../src/plugin-host/api/router";
import { startBrowserAttach } from "../../src/browser/attach";
import { ownerTold, tabGivenBackText, tabHandback, tabTakenText } from "../../src/browser/handback";
import type { DeliveredInput } from "../../src/contracts/session-host";
import { FakeApp } from "./fakes";

const enc = new TextEncoder();
const dec = new TextDecoder();
const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const PHONE = "p".repeat(32);
const alpha: Caller = { kind: "session", sessionId: "s-alpha", sessionKind: "bot", bot: "alpha" };

/** The phone's end of the `browser.phone` stream, as the phone's app would serve it. */
class FakePhone {
  /** MOSS isn't open on the phone: the link is up but nothing serves the stream. */
  serving = true;
  /** The link itself is down. */
  offline = false;
  readonly tabs = new Map<string, TabView>();
  readonly commands: { id: string; command: AppTabCommand }[] = [];
  readonly opened: string[] = [];
  /** What `Runtime.evaluate` answers. */
  pageText = "Hello from the phone's page";
  bigScreenshot = false;
  /** Which document the tab shows: a new one at every page (`WebKitBrowserBackend`'s `loader`), there by the time "navigate" answers. */
  loader = 1;
  /** The phone reads but answers nothing: a test says what it sends. */
  silent = false;
  /** Messages the phone sends before it says ready. */
  preReady: unknown[] = [];
  private engine: { onData: Set<(b: Uint8Array) => void>; onEnd: Set<(e?: Error) => void> } | undefined;
  private partsIn: string[] = [];

  /** The engine's end of a new stream: what it writes comes here. */
  attach(stream: PhoneEngineStream): void {
    this.engine = { onData: stream.dataFns, onEnd: stream.endFns };
    stream.toPhone = (bytes) => this.fromEngine(bytes);
    if (this.serving) queueMicrotask(() => { for (const m of this.preReady) this.say(m); this.say({ ev: "ready", v: 1 }); });
  }

  say(msg: unknown): void {
    const text = JSON.stringify(msg);
    const bytes = enc.encode(text);
    if (bytes.byteLength <= PHONE_BROWSER_FRAME_BYTES) return this.push(bytes);
    const size = 100_000;
    const pieces: string[] = [];
    for (let i = 0; i < text.length; i += size) pieces.push(text.slice(i, i + size));
    pieces.forEach((data, part) => this.push(enc.encode(JSON.stringify({ part, of: pieces.length, data }))));
  }

  /** Bytes as they are, whatever they are. */
  raw(bytes: Uint8Array): void {
    this.push(bytes);
  }

  private push(bytes: Uint8Array): void {
    for (const fn of this.engine?.onData ?? []) fn(bytes);
  }

  closeStream(): void {
    for (const fn of this.engine?.onEnd ?? []) fn(new Error("closed"));
  }

  private fromEngine(bytes: Uint8Array): void {
    let msg = JSON.parse(dec.decode(bytes)) as { id?: number; method?: string; params?: Record<string, unknown>; part?: number; of?: number; data?: string };
    if (msg.part !== undefined) {
      this.partsIn.push(msg.data!);
      if (this.partsIn.length < msg.of!) return;
      msg = JSON.parse(this.partsIn.join(""));
      this.partsIn = [];
    }
    if (this.silent) return;
    const id = msg.id!;
    const p = msg.params ?? {};
    const ok = (value: unknown) => this.say({ id, ok: true, value });
    const no = (code: string, message: string) => this.say({ id, ok: false, error: { code, message } });
    switch (msg.method) {
      case "tab.open": {
        const view: TabView = {
          id: p.id as string, computer: "ignored", owner: p.owner as TabView["owner"], partition: "ignored", url: (p.url as string | undefined) ?? "about:blank", title: "",
          place: "headless", viewport: { width: 390, height: 844 }, loading: false, heldByUser: false,
        };
        this.tabs.set(view.id, view);
        this.opened.push(view.id);
        return ok(view);
      }
      case "tab.list":
        return ok({ tabs: [...this.tabs.values()] });
      case "tab.command": {
        const id = p.id as string;
        const command = p.command as AppTabCommand;
        this.commands.push({ id, command });
        const tab = this.tabs.get(id);
        if (tab === undefined) return no("no_tab", "the phone has no such tab");
        if (command.kind === "navigate") { this.loader++; this.tabs.set(id, { ...tab, url: command.url }); }
        if (command.kind === "close") this.tabs.delete(id);
        if (command.kind === "screenshot") return ok({ format: "jpeg", data: this.bigScreenshot ? "A".repeat(700_000) : "AAAA", width: 390, height: 844, takenAt: 1 });
        if (command.kind === "cdp" && command.method === "Page.getFrameTree") return ok({ frameTree: { frame: { id: "f1", loaderId: `L${this.loader}` } } });
        if (command.kind === "cdp" && command.method === "Page.createIsolatedWorld") return ok({ executionContextId: 7 });
        if (command.kind === "cdp" && command.method === "Runtime.evaluate") return ok({ result: { type: "string", value: command.params?.expression === "document.readyState" ? "complete" : this.pageText } });
        return ok(null);
      }
    }
    return no("bad_method", "no such method");
  }
}

/** The engine's end of a stream to the phone. */
class PhoneEngineStream implements LinkStream {
  readonly id = "ps_1";
  readonly priority: LinkPriority = "control";
  readonly dataFns = new Set<(b: Uint8Array) => void>();
  readonly endFns = new Set<(e?: Error) => void>();
  toPhone: (bytes: Uint8Array) => void = () => {};
  ended = false;
  constructor(readonly label: string, readonly meta: unknown) {}
  private last = new Uint8Array(0);
  lastWritten(): Uint8Array { return this.last; }
  write(chunk: Uint8Array): Promise<void> {
    const copy = chunk.slice();
    this.last = copy;
    queueMicrotask(() => this.toPhone(copy));
    return Promise.resolve();
  }
  end(): void { this.ended = true; }
  abort(): void { this.ended = true; }
  onData(fn: (b: Uint8Array) => void): () => void { this.dataFns.add(fn); return () => this.dataFns.delete(fn); }
  onEnd(fn: (e?: Error) => void): () => void { this.endFns.add(fn); return () => this.endFns.delete(fn); }
}

class Wire implements Pick<LinkTransport, "connect" | "watch"> {
  readonly phone = new FakePhone();
  readonly streams: PhoneEngineStream[] = [];
  private watchers = new Set<(v: LinkView) => void>();
  async connect(peer: string): Promise<Link> {
    if (this.phone.offline) throw new Error(`${peer} can't be reached`);
    return {
      peer,
      view: () => ({ peer, up: true }) as LinkView,
      request: async () => undefined as never,
      notify: () => {},
      openStream: (label: string, _priority: LinkPriority, meta?: unknown) => {
        const s = new PhoneEngineStream(label, meta);
        this.streams.push(s);
        this.phone.attach(s);
        return s;
      },
    };
  }
  watch(fn: (v: LinkView) => void): () => void { this.watchers.add(fn); return () => this.watchers.delete(fn); }
  /** The link to the phone is up while the phone is reachable (its app open and connected). */
  links(): LinkView[] { return this.phone.offline ? [] : [{ peer: PHONE, up: true } as LinkView]; }
  /** The link to the phone goes down: its streams end, the transport tells its watchers, and nothing connects after. */
  down(peer: string): void {
    this.phone.offline = true;
    for (const s of this.streams) for (const fn of [...s.endFns]) fn(new Error("closed"));
    for (const fn of this.watchers) fn({ peer, up: false } as LinkView);
  }
}

function setup(opts: { readyMs?: number; askMs?: number } = {}) {
  const app = new FakeApp();
  const wire = new Wire();
  /** The phones the registry has paired, and its revocations. */
  const paired = [{ device: PHONE, name: "Sam's iPhone" }];
  const revokedWatchers = new Set<(c: { type: "revoked"; id: string }) => void>();
  const devices = { watch: (fn: (c: { type: "revoked"; id: string }) => void) => { revokedWatchers.add(fn); return () => void revokedWatchers.delete(fn); } };
  const revoke = (id: string) => { const at = paired.findIndex((p) => p.device === id); if (at >= 0) paired.splice(at, 1); for (const fn of revokedWatchers) fn({ type: "revoked", id }); };
  let n = 0;
  const events: { type: string; id?: string; tab?: TabView; computer?: string }[] = [];
  /** Where each session is attached (the sessions' book, by place name): its new tab opens there. */
  const places = new Map<string, string>();
  const service = new BrowserService({
    computer: "Studio", app: () => app, newId: () => `tab_${++n}`, emit: (e) => events.push(e as never),
    phones: { transport: wire, list: () => paired, devices: devices as never, readyMs: opts.readyMs ?? 200, askMs: opts.askMs ?? 2000 },
    placeOf: (session) => places.get(session),
  });
  service.servePlaces((session) => places.get(session), (session) => places.has(session));
  const h = browserApiHandlers(() => service);
  const call = (path: keyof typeof h, caller: Caller, ...args: unknown[]) => {
    const ctx = { pluginId: "moss/browser", process: "moss", caller, record: { source: "bundled" }, path } as unknown as ApiCallContext;
    return Promise.resolve().then(() => (h[path] as ApiHandler)(ctx, args)) as Promise<any>;
  };
  /** The session attaches to `place` (a phone's place name, or this computer), then opens a tab: it opens there. */
  const openOn = (place: string, caller: Caller, args: Record<string, unknown> = {}) => {
    places.set((caller as { sessionId: string }).sessionId, place);
    return call("browser.open", caller, args);
  };
  return { app, wire, phone: wire.phone, service, call, openOn, events, paired, revoke, places };
}

const PLACE = "Sam-s-iPhone";

describe("the person's phone as a place for the Browser tool", () => {
  test("a place name is the device's name as a computer-style name, and never an environment's", () => {
    expect(phonePlaceName("Sam's iPhone")).toBe(PLACE);
    expect(phonePlaceName("Studio", (c) => c === "Studio")).toBe("Studio-phone");
    expect(phonePlaceName("🙂")).toBe("my-phone");
    expect(phonePlaceName("x".repeat(100)).length).toBeLessThanOrEqual(63);
  });

  test("the tool opens a tab on the phone, reads the page, and clicks", async () => {
    const { call, openOn, phone, wire, service } = setup();
    expect(service.phonePlaces()).toEqual([{ name: PLACE, device: PHONE }]);
    const tab = await openOn(PLACE, alpha, { url: "https://example.com/" });
    expect(tab).toMatchObject({ id: "tab_1", computer: PLACE, owner: { kind: "bot", bot: "alpha" }, url: "https://example.com/" });
    expect(wire.streams[0]!.label).toBe(PHONE_BROWSER_LABEL);
    expect(phone.opened).toEqual(["tab_1"]);
    // Read: the tool evaluates in the page; click: a mouse event; both are DevTools calls the phone carries out in its web view.
    const read = await call("browser.cdp", alpha, tab.id, "Runtime.evaluate", { expression: "document.body.innerText" });
    expect(read).toEqual({ result: { type: "string", value: "Hello from the phone's page" } });
    await call("browser.cdp", alpha, tab.id, "Input.dispatchMouseEvent", { type: "mousePressed", x: 10, y: 20, button: "left", clickCount: 1 });
    await call("browser.navigate", alpha, tab.id, "https://example.org/");
    expect(phone.commands.map((c) => c.command.kind === "cdp" ? c.command.method : c.command.kind)).toEqual(["Runtime.evaluate", "Input.dispatchMouseEvent", "navigate"]);
    expect((await call("browser.tabs", alpha, { computer: PLACE })).map((t: TabView) => [t.id, t.computer])).toEqual([[tab.id, PLACE]]);
    expect(phone.tabs.get(tab.id)!.url).toBe("https://example.org/");
    // The phone's name as the person wrote it picks it too; this computer's own tab list doesn't change.
    expect((await call("browser.tabs", alpha, { computer: "Sam's iPhone" })).length).toBe(1);
    // One tab per bot in each place.
    await expect(openOn(PLACE, alpha)).rejects.toThrow(/tab open already/);
  });

  test("the phone's pictures come back, a large one in parts", async () => {
    const { call, openOn, phone } = setup();
    const tab = await openOn(PLACE, alpha);
    phone.bigScreenshot = true;
    const shot = await call("browser.screenshot", alpha, tab.id, {});
    expect(shot).toMatchObject({ format: "jpeg", width: 390 });
    expect(shot.data.length).toBe(700_000);
  });

  test("a bot sees only its own tabs on the phone, and a phone that isn't the person's is no place", async () => {
    const { call, openOn, service } = setup();
    const tab = await openOn(PLACE, alpha);
    const luna: Caller = { kind: "session", sessionId: "s-luna", sessionKind: "bot", bot: "luna" };
    expect(await call("browser.tabs", luna, { computer: PLACE })).toEqual([]);
    await expect(call("browser.screenshot", luna, tab.id)).rejects.toThrow();
    await expect(openOn("Some-other-phone", alpha)).rejects.toThrow(/aren't reachable from here/);
    expect(service.isPhoneNamed("Some-other-phone")).toBe(false);
  });

  test("a phone MOSS isn't open on is asleep, whether the link is down or nothing serves the stream", async () => {
    const down = setup();
    down.phone.offline = true;
    await expect(down.openOn(PLACE, alpha)).rejects.toThrow(PHONE_BROWSER_ASLEEP);
    const closed = setup({ readyMs: 30 });
    closed.phone.serving = false;
    await expect(closed.openOn(PLACE, alpha)).rejects.toThrow(PHONE_BROWSER_ASLEEP);
    expect(closed.service.tabs({ kind: "user" })).toEqual([]);
    expect(PHONE_BROWSER_ASLEEP).toBe("the phone's browser is asleep: MOSS isn't open on it");
    expect(PHONE_BROWSER_LIMITS).toMatch(/only while MOSS is open on the phone/);
    expect(PHONE_BROWSER_LIMITS).toMatch(/JavaScript events/);
  });

  test("the phone going to sleep after it served: its tab is closed for the engine, and it is served again once it is back", async () => {
    const { call, openOn, phone, wire, service, events } = setup({ readyMs: 50 });
    const tab = await openOn(PLACE, alpha);
    phone.closeStream();
    phone.serving = false;
    expect(service.tabs({ kind: "user" })).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "tab_closed", id: tab.id, computer: PLACE });
    await expect(call("browser.screenshot", alpha, tab.id, {})).rejects.toThrow(/no tab|that this caller can use/);
    await expect(openOn(PLACE, alpha)).rejects.toThrow(PHONE_BROWSER_ASLEEP);
    phone.serving = true;
    const again = await openOn(PLACE, alpha);
    expect(again.id).not.toBe(tab.id);
    expect(wire.streams.length).toBe(3);
  });

  test("a phone whose link goes down leaves no tab behind: the bot opens a tab here at once, and the phone place says asleep", async () => {
    const { call, openOn, wire, service } = setup();
    const tab = await openOn(PLACE, alpha);
    await expect(openOn(PLACE, alpha)).rejects.toThrow(/tab open already on Sam-s-iPhone/);
    wire.down(PHONE);
    expect(service.tabs({ kind: "user" })).toEqual([]);
    await expect(call("browser.close", alpha, tab.id)).rejects.toThrow(/that this caller can use/);
    expect((await openOn("Studio", alpha)).computer).toBe("Studio");
    await call("browser.close", alpha, "tab_2");
    await expect(openOn(PLACE, alpha)).rejects.toThrow(PHONE_BROWSER_ASLEEP);
  });

  test("a tab on a phone that suspends with its link up can be closed, and a tab here opened: nothing answers, and the close is a close", async () => {
    const { call, openOn, phone, service } = setup({ askMs: 40 });
    const tab = await openOn(PLACE, alpha);
    phone.silent = true;
    await expect(call("browser.navigate", alpha, tab.id, "https://example.org/")).rejects.toThrow(/didn't answer in time/);
    expect(service.tabs({ kind: "user" })).toHaveLength(1); // a slow phone isn't a gone one: the tab stays until a close
    await expect(openOn(PLACE, alpha)).rejects.toThrow(/tab open already/);
    await call("browser.close", alpha, tab.id); // times out inside, and is done
    expect(service.tabs({ kind: "user" })).toEqual([]);
    expect((await openOn("Studio", alpha)).computer).toBe("Studio");
  });

  test("a phone that lost the tab answers no_tab, and the entry is gone", async () => {
    const { call, openOn, phone, service } = setup();
    const tab = await openOn(PLACE, alpha);
    phone.tabs.delete(tab.id);
    await expect(call("browser.navigate", alpha, tab.id, "https://example.org/")).rejects.toThrow(/the phone has no such tab/);
    expect(service.tabs({ kind: "user" })).toEqual([]);
    // And closing a tab the phone lost is a close, not a failure.
    const second = await openOn(PLACE, alpha);
    phone.tabs.delete(second.id);
    await call("browser.close", alpha, second.id);
    expect(service.tabs({ kind: "user" })).toEqual([]);
  });

  test("a revoked phone's tabs are gone, its held mark with them, and its place is no place", async () => {
    const { call, openOn, phone, service, revoke, events } = setup();
    const tab = await openOn(PLACE, alpha);
    phone.say({ ev: "tab.held", id: tab.id, held: true });
    await flush();
    revoke(PHONE);
    expect(service.tabs({ kind: "user" })).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "tab_closed", id: tab.id, computer: PLACE });
    expect(service.phonePlaces()).toEqual([]);
    await expect(openOn(PLACE, alpha)).rejects.toThrow(/aren't reachable from here/);
    expect((await openOn("Studio", alpha)).computer).toBe("Studio");
  });

  test("a revoked phone's open stream is closed and gets no more commands, and a stream is not reused for a phone no longer paired", async () => {
    const { phone, wire, paired } = setup();
    const sink: PhoneSink = { changed: () => {}, closed: () => {}, held: () => {}, stalled: () => {}, gone: () => {} };
    const phones = new PhoneBrowsers({ transport: wire, list: () => paired, sink, readyMs: 100, askMs: 1000 });
    await phones.port(PHONE).list();
    expect(wire.streams).toHaveLength(1);
    const seen = phone.commands.length;
    paired.splice(0, 1); // unpaired without an event: the stream still stands, but is not reused
    await expect(phones.port(PHONE).list()).rejects.toMatchObject({ code: "no_computer" });
    expect(wire.streams[0]!.ended).toBe(true);
    expect(phone.commands.length).toBe(seen);
    // Through the service: the revocation closes the stream at once.
    const s2 = setup();
    const tab = await s2.openOn(PLACE, alpha);
    s2.revoke(PHONE);
    expect(s2.wire.streams[0]!.ended).toBe(true);
    const before = s2.phone.commands.length;
    await expect(s2.service.close({ kind: "user" }, tab.id)).rejects.toThrow();
    expect(s2.phone.commands.length).toBe(before);
    phones.dispose();
  });

  test("a tab the person holds on the phone refuses the bot, and the hold ends when they leave it", async () => {
    const { call, openOn, phone, events } = setup();
    const tab = await openOn(PLACE, alpha);
    phone.say({ ev: "tab.held", id: tab.id, held: true });
    await flush();
    await expect(call("browser.navigate", alpha, tab.id, "https://example.org/")).rejects.toThrow(/using this tab on their phone/);
    await expect(call("browser.cdp", alpha, tab.id, "Runtime.evaluate", { expression: "1" })).rejects.toThrow(/using this tab/);
    expect(events.filter((e) => e.type === "tab_changed").at(-1)!.tab).toMatchObject({ id: tab.id, heldByUser: true, computer: PLACE });
    // A bot may still look.
    expect((await call("browser.screenshot", alpha, tab.id, {})).format).toBe("jpeg");
    phone.say({ ev: "tab.held", id: tab.id, held: false });
    await flush();
    await call("browser.navigate", alpha, tab.id, "https://example.org/");
    expect(events.filter((e) => e.type === "tab_changed").at(-1)!.tab).toMatchObject({ heldByUser: false });
  });

  test("the bot is told when the person takes its tab on the phone and when they give it back", async () => {
    const s = setup();
    const told: [string, string][] = [];
    const tell = async (_id: string, input: DeliveredInput) => { told.push([input.from, (input as { text: string }).text]); };
    const handback = tabHandback({
      computer: "Studio", onPhone: (place) => s.service.phonePlaces().some((p) => p.name === place),
      deliver: ownerTold({ bots: { has: () => true, deliverTo: tell }, host: { get: () => undefined, deliver: tell }, keeperOf: () => undefined, away: () => undefined }),
    });
    s.service.onEvent((e) => handback.tabEvent(e));
    const tab = await s.openOn(PLACE, alpha, { url: "https://shop.example/" });
    s.phone.say({ ev: "tab.held", id: tab.id, held: true });
    s.phone.say({ ev: "tab.held", id: tab.id, held: false });
    await flush();
    await handback.settled();
    expect(told).toEqual([["note", tabTakenText({ title: "", url: "https://shop.example/" })], ["notice", tabGivenBackText({ title: "", url: "https://shop.example/" })]]);
  });

  test("the phone's tab events reach the service: a change, a stall, a close; another device's word about the tab counts for nothing", async () => {
    const { call, openOn, phone, service, events } = setup();
    const tab = await openOn(PLACE, alpha);
    phone.say({ ev: "tab.changed", tab: { ...phone.tabs.get(tab.id)!, url: "https://example.net/", title: "Net", loading: false } });
    await flush();
    expect(service.tabs({ kind: "user" })[0]).toMatchObject({ url: "https://example.net/", title: "Net", computer: PLACE, owner: { kind: "bot", bot: "alpha" } });
    phone.say({ ev: "tab.stalled", id: tab.id, sinceMs: 1000 });
    await flush();
    await expect(call("browser.screenshot", alpha, tab.id, {})).rejects.toThrow(/stopped drawing/);
    // A tab the engine never opened on the phone is nothing of the phone's to adopt.
    phone.say({ ev: "tab.changed", tab: { ...phone.tabs.get(tab.id)!, id: "tab_other" } });
    await flush();
    expect(service.tabs({ kind: "user" }).map((t) => t.id)).toEqual([tab.id]);
    phone.say({ ev: "tab.closed", id: tab.id, by: "user" });
    await flush();
    expect(service.tabs({ kind: "user" })).toEqual([]);
    expect(events.at(-1)).toEqual({ type: "tab_closed", id: tab.id, computer: PLACE });
  });

  test("a tab on the phone is not drawn in a view here and not streamed, and this environment's own tabs are as they were", async () => {
    const { call, openOn, app, service } = setup();
    const tab = await openOn(PLACE, alpha);
    await expect(service.show({ kind: "user" }, tab.id, "browser", { width: 800, height: 600 })).rejects.toMatchObject({ code: "not_yours" });
    await expect(service.hide({ kind: "user" }, tab.id)).rejects.toMatchObject({ code: "not_yours" });
    await expect(service.stream({ kind: "user" }, tab.id, { on: true }, PHONE)).rejects.toMatchObject({ code: "not_yours" });
    await expect(service.open({ kind: "user" }, { owner: { kind: "bot", bot: "luna" }, computer: PLACE, show: { view: "browser", viewport: { width: 800, height: 600 } } })).rejects.toMatchObject({ code: "not_yours" });
    const here = await openOn("Studio", { kind: "session", sessionId: "s-luna", sessionKind: "bot", bot: "luna" } as Caller);
    expect(here.computer).toBe("Studio");
    expect(app.tabs.has(here.id)).toBe(true);
    expect(app.tabs.has(tab.id)).toBe(false);
    // The app coming back never reopens the phone's tab on the app.
    await service.reconnect();
    expect(app.tabs.has(tab.id)).toBe(false);
  });
});

describe("a tab follows the session's attach (the owner's ruling of 12-18)", () => {
  test("opened while attached to the phone it is on the phone; attached back here, a new tab opens here and the phone tab waits for reattachment", async () => {
    const { call, openOn, phone, app, places } = setup();
    const onPhone = await openOn(PLACE, alpha, { url: "https://example.com/" });
    expect(onPhone.computer).toBe(PLACE);
    expect(await call("browser.toolCaller", alpha)).toMatchObject({ attached: PLACE, phones: [PLACE] });
    // The session attaches back to this computer: its next tab opens here, beside the phone's.
    const here = await openOn("Studio", alpha, { url: "https://example.org/" });
    expect(here.computer).toBe("Studio");
    expect(app.tabs.has(here.id)).toBe(true);
    expect(await call("browser.toolCaller", alpha)).not.toHaveProperty("attached");
    const before = phone.commands.length;
    await expect(call("browser.navigate", alpha, onPhone.id, "https://example.net/")).rejects.toThrow(`attach_environment with ${PLACE}`);
    expect(phone.commands).toHaveLength(before);
    places.set(alpha.sessionId, PLACE);
    await call("browser.navigate", alpha, onPhone.id, "https://example.net/");
    expect(phone.commands.at(-1)!.command).toEqual({ kind: "navigate", url: "https://example.net/" });
    expect(app.tabs.has(onPhone.id)).toBe(false);
    expect((await call("browser.tabs", alpha)).map((t: TabView) => `${t.id}@${t.computer}`).sort()).toEqual([`${onPhone.id}@${PLACE}`, `${here.id}@Studio`].sort());
    places.set(alpha.sessionId, "Studio");
    // A call that names a place other than the attached one is refused in one line.
    await expect(call("browser.open", alpha, { computer: PLACE })).rejects.toThrow(/a tool opens a tab where the session is attached \(Studio\)[^\n]*$/);
  });

  test("a phone is an environment, online only while its link is up", () => {
    const { service, wire } = setup();
    expect(service.phoneEnvironments()).toEqual([{ name: PLACE, device: PHONE, online: true, browser: false, alias: "Sam's iPhone" }]);
    wire.down(PHONE);
    expect(service.phoneEnvironments()).toEqual([{ name: PLACE, device: PHONE, online: false, browser: false, alias: "Sam's iPhone" }]);
  });

  for (const os of ["android", "ios", undefined] as const) {
    test(`${os ?? "a pairing without an OS"}: the app answers before the browser is offered, and comes back on the same link`, async () => {
      const { paired, wire, service, phone, openOn, app, call } = setup({ readyMs: 50 });
      if (os !== undefined) Object.assign(paired[0]!, { os });
      phone.silent = true;
      const browser = () => service.phoneEnvironments()[0]!.browser;
      expect(browser()).toBe(false);
      await flush();
      expect(browser()).toBe(false);
      await expect(openOn(PLACE, alpha)).rejects.toThrow(PHONE_BROWSER_ASLEEP);
      expect(app.tabs.size).toBe(0);
      phone.silent = false;
      phone.say({ ev: "ready", v: 1 });
      await flush();
      expect(browser()).toBe(true);
      const tab = await openOn(PLACE, alpha);
      phone.silent = true;
      phone.say({ ev: "ready", v: 1 });
      const { id } = JSON.parse(dec.decode(wire.streams[0]!.lastWritten()));
      phone.say({ id, ok: false, error: { code: "no_app", message: "Open the app on the phone." } });
      expect(browser()).toBe(false);
      const navigate = () => call("browser.navigate", alpha, tab.id, "https://example.org/");
      await expect(navigate()).rejects.toThrow("Open the app on the phone.");
      expect(phone.commands).toHaveLength(0);
      phone.silent = false;
      phone.say({ ev: "ready", v: 1 });
      await flush();
      expect(browser()).toBe(true);
      await navigate();
      expect(phone.tabs.get(tab.id)?.url).toBe("https://example.org/");
      expect(wire.streams).toHaveLength(1);
      expect(phone.opened).toEqual([tab.id]);
      wire.down(PHONE);
      expect(browser()).toBe(false);
      service.dispose();
    });
  }
});

describe("what the phone may send, and what the engine does with each wrong thing", () => {
  const sink = (log: string[] = []): PhoneSink => ({
    changed: (_d, t) => void log.push(`changed ${t.id}`), closed: (_d, id) => void log.push(`closed ${id}`), held: (_d, id, h) => void log.push(`held ${id} ${h}`),
    stalled: (_d, id) => void log.push(`stalled ${id}`), gone: () => void log.push("gone"),
  });
  function rig(log: string[] = []) {
    const wire = new Wire();
    const phones = new PhoneBrowsers({ transport: wire, list: () => [{ device: PHONE, name: "Sam's iPhone" }], sink: sink(log), readyMs: 100, askMs: 1000 });
    return { wire, phones, phone: wire.phone, log, port: () => phones.port(PHONE) };
  }
  const text = (v: unknown) => enc.encode(JSON.stringify(v));
  const open = async (r: ReturnType<typeof rig>) => { await r.port().list(); return r.wire.streams[0]!; };

  test("a frame over 512 KiB ends the stream cleanly; a request that waits on it fails, and the next one opens a new stream", async () => {
    const r = rig();
    const s = await open(r);
    r.phone.silent = true;
    const waiting = r.port().list();
    await flush();
    r.phone.raw(new Uint8Array(PHONE_BROWSER_FRAME_BYTES + 2048).fill(32));
    await expect(waiting).rejects.toMatchObject({ code: "app_failed" });
    expect(s.ended).toBe(true);
    expect(r.log.at(-1)).toBe("gone");
    r.phone.silent = false;
    await r.port().list();
    expect(r.wire.streams).toHaveLength(2);
  });

  test("a message over 8 MiB, parts out of order, an interleaved message and JSON that doesn't parse each end the stream; a waiting request fails", async () => {
    const breaks: [string, (r: ReturnType<typeof rig>) => void][] = [
      ["over 8 MiB in parts", (r) => { for (let i = 0; i < 17; i++) r.phone.raw(text({ part: i, of: 17, data: "x".repeat(500_000) })); }],
      ["parts out of order", (r) => { r.phone.raw(text({ part: 0, of: 3, data: "{" })); r.phone.raw(text({ part: 2, of: 3, data: "}" })); }],
      ["a message inside another", (r) => { r.phone.raw(text({ part: 0, of: 2, data: "{" })); r.phone.raw(text({ ev: "tab.held", id: "t", held: true })); }],
      ["parts that join to no JSON", (r) => { r.phone.raw(text({ part: 0, of: 2, data: "{not" })); r.phone.raw(text({ part: 1, of: 2, data: " json" })); }],
      ["not JSON at all", (r) => r.phone.raw(enc.encode("not json"))],
    ];
    for (const [what, send] of breaks) {
      const r = rig();
      const s = await open(r);
      r.phone.silent = true;
      const waiting = r.port().list();
      await flush();
      send(r);
      await expect(waiting).rejects.toMatchObject({ code: "app_failed" });
      expect([what, s.ended]).toEqual([what, true]);
    }
  });

  test("parts that claim more than 64, an unknown message and a reply to nothing are ignored: the stream stays and works", async () => {
    const r = rig();
    const s = await open(r);
    r.phone.raw(text({ part: 0, of: 65, data: "x" }));
    r.phone.raw(text({ hello: "there" }));
    r.phone.raw(text({ id: 999, ok: true, value: 1 }));
    r.phone.raw(text({ ev: "something.new" }));
    expect(s.ended).toBe(false);
    expect(await r.port().list()).toEqual([]);
    expect(r.wire.streams).toHaveLength(1);
  });

  test("a reply with an error code the engine doesn't know is app_failed with the phone's words; a known one keeps its code", async () => {
    const r = rig();
    const s = await open(r);
    r.phone.silent = true;
    const ask = async (code: string) => {
      const p = r.port().list();
      p.catch(() => undefined);
      await flush();
      const sent = JSON.parse(dec.decode(s.lastWritten())) as { id: number };
      r.phone.say({ id: sent.id, ok: false, error: { code, message: `the phone said ${code}` } });
      return p;
    };
    await expect(ask("quantum_flux")).rejects.toMatchObject({ code: "app_failed", message: "the phone said quantum_flux" });
    await expect(ask("no_tab")).rejects.toMatchObject({ code: "no_tab" });
  });

  test("ready comes first: events before it are nothing, the same events after it count", async () => {
    const log: string[] = [];
    const r = rig(log);
    r.phone.preReady = [{ ev: "tab.held", id: "tab_1", held: true }, { ev: "tab.closed", id: "tab_1", by: "user" }, { id: 1, ok: true, value: { tabs: [] } }];
    await r.port().list();
    expect(log).toEqual([]);
    r.phone.say({ ev: "tab.held", id: "tab_1", held: true });
    expect(log).toEqual(["held tab_1 true"]);
  });
});

/** OpenSky's end of the built-in browser's attach (`browser/attach.ts`), over the real socket. */
async function skyOver(service: BrowserService) {
  const dir = mkdtempSync(join(tmpdir(), "moss-phone-attach-"));
  const sock = join(dir, "builtin.sock");
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(sock, () => resolve()));
  const joined = new Promise<Socket>((resolve) => server.once("connection", resolve));
  const broker = startBrowserAttach({ service: () => service, botOf: (session) => (session === "s-alpha" ? "alpha" : undefined), socketPaths: [sock], retryMs: 50 });
  const conn = await joined;
  conn.setEncoding("utf8");
  const waiting = new Map<string, (v: any) => void>();
  let buffer = "";
  conn.on("data", (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const m = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      waiting.get(m.id)?.(m);
    }
  });
  let n = 0;
  return {
    send: (req: Record<string, unknown>) => new Promise<any>((resolve) => { const id = `t${++n}`; waiting.set(id, resolve); conn.write(`${JSON.stringify({ id, session: "s-alpha", ...req })}\n`); }),
    close: async () => { await broker.close(); conn.destroy(); await new Promise<void>((r) => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); },
  };
}

test("OpenSky's built-in browser, for a session attached to the phone: the tab opens on the phone, is read, clicked and moved there, and waits for reattachment", async () => {
  const s = setup();
  const sky = await skyOver(s.service);
  try {
    s.places.set("s-alpha", PLACE);
    const made = await sky.send({ method: "create", url: "https://example.com/" });
    expect(made).toMatchObject({ ok: true, result: { url: "https://example.com/" } });
    const tab = made.result.tab as string;
    expect(s.phone.opened).toEqual([tab]);
    expect(s.app.tabs.size).toBe(0);
    expect((await sky.send({ method: "eval", tab, expression: "document.body.innerText" })).result.value).toBe("Hello from the phone's page");
    expect((await sky.send({ method: "cdp", tab, cdpMethod: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 1, y: 2, button: "left", clickCount: 1 }, act: 1 })).ok).toBe(true);
    expect((await sky.send({ method: "navigate", tab, url: "https://example.org/" })).ok).toBe(true);
    expect(s.phone.tabs.get(tab)!.url).toBe("https://example.org/");
    s.places.set("s-alpha", "Studio");
    expect((await sky.send({ method: "eval", tab, expression: "document.body.innerText" })).error.message).toContain("attach_environment");
    // This computer's browser shows the page it is sent to.
    s.app.cdpAnswer = (method) =>
      method === "Page.getFrameTree" ? { frameTree: { frame: { id: "f1", loaderId: "l1", url: "https://example.net/" } } }
      : method === "Page.createIsolatedWorld" ? { executionContextId: 7 }
      : method === "Runtime.evaluate" ? { result: { value: "complete" } }
      : {};
    expect((await sky.send({ method: "list" })).result.tabs.map((t: { id: string }) => t.id)).toEqual([tab]);
    expect((await sky.send({ method: "create", url: "https://example.net/" })).ok).toBe(true);
    expect([s.phone.opened.length, s.app.tabs.size]).toEqual([1, 1]);
    // Asleep: said plainly, and nothing opens here in its place.
    s.places.set("s-alpha", PLACE);
    s.wire.down(PHONE);
    expect((await sky.send({ method: "create" })).error.message).toBe(PHONE_BROWSER_ASLEEP);
    expect(s.app.tabs.size).toBe(1);
  } finally {
    await sky.close();
  }
});
