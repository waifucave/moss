// The person's phone as a place for the Browser tool's tabs (`phone.ts`): a fake phone speaks `browser.phone` on an
// in-memory link stream (`packages/protocol/src/browser.ts` holds the messages), and the tool's own `browser.*` calls
// (`browserApiHandlers`) open a tab on it, read it, click it; an asleep phone says so; a tab the person holds on the
// phone refuses the bot; the phone's tab events reach the service. No network, no browser.
import { describe, expect, test } from "bun:test";
import type { Caller, LinkView } from "@waifucave/moss-protocol";
import { PHONE_BROWSER_ASLEEP, PHONE_BROWSER_FRAME_BYTES, PHONE_BROWSER_LABEL, PHONE_BROWSER_LIMITS } from "@waifucave/moss-protocol";
import type { Link, LinkPriority, LinkStream, LinkTransport } from "../../src/contracts/link-transport";
import { BrowserService, phonePlaceName } from "../../src/browser";
import type { AppTabCommand, TabView } from "../../src/browser/contract";
import { browserApiHandlers } from "../../src/browser/api-handlers";
import type { ApiCallContext, ApiHandler } from "../../src/plugin-host/api/router";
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
  private engine: { onData: Set<(b: Uint8Array) => void>; onEnd: Set<(e?: Error) => void> } | undefined;
  private partsIn: string[] = [];

  /** The engine's end of a new stream: what it writes comes here. */
  attach(stream: PhoneEngineStream): void {
    this.engine = { onData: stream.dataFns, onEnd: stream.endFns };
    stream.toPhone = (bytes) => this.fromEngine(bytes);
    if (this.serving) queueMicrotask(() => this.say({ ev: "ready", v: 1 }));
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
        if (command.kind === "navigate") this.tabs.set(id, { ...tab, url: command.url });
        if (command.kind === "close") this.tabs.delete(id);
        if (command.kind === "screenshot") return ok({ format: "jpeg", data: this.bigScreenshot ? "A".repeat(700_000) : "AAAA", width: 390, height: 844, takenAt: 1 });
        if (command.kind === "cdp" && command.method === "Runtime.evaluate") return ok({ result: { type: "string", value: this.pageText } });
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
  write(chunk: Uint8Array): Promise<void> {
    const copy = chunk.slice();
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
}

function setup(opts: { readyMs?: number } = {}) {
  const app = new FakeApp();
  const wire = new Wire();
  let n = 0;
  const events: { type: string; id?: string; tab?: TabView; computer?: string }[] = [];
  const service = new BrowserService({
    computer: "Studio", app: () => app, newId: () => `tab_${++n}`, emit: (e) => events.push(e as never),
    phones: { transport: wire, list: () => [{ device: PHONE, name: "Sam's iPhone" }], readyMs: opts.readyMs ?? 200, askMs: 2000 },
  });
  const h = browserApiHandlers(() => service);
  const call = (path: keyof typeof h, caller: Caller, ...args: unknown[]) => {
    const ctx = { pluginId: "moss/browser", process: "moss", caller, record: { source: "bundled" }, path } as unknown as ApiCallContext;
    return Promise.resolve().then(() => (h[path] as ApiHandler)(ctx, args)) as Promise<any>;
  };
  return { app, wire, phone: wire.phone, service, call, events };
}

const PLACE = "Sam-s-iPhone";

describe("the person's phone as a place for the Browser tool", () => {
  test("a place name is the device's name as a computer-style name, and never a computer's", () => {
    expect(phonePlaceName("Sam's iPhone")).toBe(PLACE);
    expect(phonePlaceName("Studio", (c) => c === "Studio")).toBe("Studio-phone");
    expect(phonePlaceName("🙂")).toBe("my-phone");
    expect(phonePlaceName("x".repeat(100)).length).toBeLessThanOrEqual(63);
  });

  test("the tool opens a tab on the phone, reads the page, and clicks", async () => {
    const { call, phone, wire, service } = setup();
    expect(service.phonePlaces()).toEqual([{ name: PLACE, device: PHONE }]);
    const tab = await call("browser.open", alpha, { url: "https://example.com/", computer: PLACE });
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
    // One tab per bot holds across places.
    await expect(call("browser.open", alpha, { computer: PLACE })).rejects.toThrow(/tab open already/);
  });

  test("the phone's pictures come back, a large one in parts", async () => {
    const { call, phone } = setup();
    const tab = await call("browser.open", alpha, { computer: PLACE });
    phone.bigScreenshot = true;
    const shot = await call("browser.screenshot", alpha, tab.id, {});
    expect(shot).toMatchObject({ format: "jpeg", width: 390 });
    expect(shot.data.length).toBe(700_000);
  });

  test("a bot sees only its own tabs on the phone, and a phone that isn't the person's is no place", async () => {
    const { call, service } = setup();
    const tab = await call("browser.open", alpha, { computer: PLACE });
    const luna: Caller = { kind: "session", sessionId: "s-luna", sessionKind: "bot", bot: "luna" };
    expect(await call("browser.tabs", luna, { computer: PLACE })).toEqual([]);
    await expect(call("browser.screenshot", luna, tab.id)).rejects.toThrow();
    await expect(call("browser.open", alpha, { computer: "Some-other-phone" })).rejects.toThrow(/on this computer or on the person's phone, drawn out of sight \(the phone's name: Sam-s-iPhone\)/);
    expect(service.isPhoneNamed("Some-other-phone")).toBe(false);
  });

  test("a phone MOSS isn't open on is asleep, whether the link is down or nothing serves the stream", async () => {
    const down = setup();
    down.phone.offline = true;
    await expect(down.call("browser.open", alpha, { computer: PLACE })).rejects.toThrow(PHONE_BROWSER_ASLEEP);
    const closed = setup({ readyMs: 30 });
    closed.phone.serving = false;
    await expect(closed.call("browser.open", alpha, { computer: PLACE })).rejects.toThrow(PHONE_BROWSER_ASLEEP);
    expect(closed.service.tabs({ kind: "user" })).toEqual([]);
    expect(PHONE_BROWSER_ASLEEP).toBe("the phone's browser is asleep: MOSS isn't open on it");
    expect(PHONE_BROWSER_LIMITS).toMatch(/only while MOSS is open on the phone/);
    expect(PHONE_BROWSER_LIMITS).toMatch(/JavaScript events/);
  });

  test("the phone going to sleep after it served: the next call says so, and it is served again once it is back", async () => {
    const { call, phone, wire } = setup({ readyMs: 50 });
    const tab = await call("browser.open", alpha, { computer: PLACE });
    phone.closeStream();
    phone.serving = false;
    await expect(call("browser.screenshot", alpha, tab.id, {})).rejects.toThrow(PHONE_BROWSER_ASLEEP);
    phone.serving = true;
    expect((await call("browser.screenshot", alpha, tab.id, {})).format).toBe("jpeg");
    expect(wire.streams.length).toBe(3);
  });

  test("a tab the person holds on the phone refuses the bot, and the hold ends when they leave it", async () => {
    const { call, phone, events } = setup();
    const tab = await call("browser.open", alpha, { computer: PLACE });
    phone.say({ ev: "tab.held", id: tab.id, held: true });
    await flush();
    await expect(call("browser.navigate", alpha, tab.id, "https://example.org/")).rejects.toThrow(/using this tab/);
    await expect(call("browser.cdp", alpha, tab.id, "Runtime.evaluate", { expression: "1" })).rejects.toThrow(/using this tab/);
    expect(events.filter((e) => e.type === "tab_changed").at(-1)!.tab).toMatchObject({ id: tab.id, heldByUser: true, computer: PLACE });
    // A bot may still look.
    expect((await call("browser.screenshot", alpha, tab.id, {})).format).toBe("jpeg");
    phone.say({ ev: "tab.held", id: tab.id, held: false });
    await flush();
    await call("browser.navigate", alpha, tab.id, "https://example.org/");
    expect(events.filter((e) => e.type === "tab_changed").at(-1)!.tab).toMatchObject({ heldByUser: false });
  });

  test("the phone's tab events reach the service: a change, a stall, a close; another device's word about the tab counts for nothing", async () => {
    const { call, phone, service, events } = setup();
    const tab = await call("browser.open", alpha, { computer: PLACE });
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

  test("a tab on the phone is not drawn in a view here and not streamed, and this computer's own tabs are as they were", async () => {
    const { call, app, service } = setup();
    const tab = await call("browser.open", alpha, { computer: PLACE });
    await expect(service.show({ kind: "user" }, tab.id, "browser", { width: 800, height: 600 })).rejects.toMatchObject({ code: "not_yours" });
    await expect(service.hide({ kind: "user" }, tab.id)).rejects.toMatchObject({ code: "not_yours" });
    await expect(service.stream({ kind: "user" }, tab.id, { on: true }, PHONE)).rejects.toMatchObject({ code: "not_yours" });
    await expect(service.open({ kind: "user" }, { owner: { kind: "bot", bot: "luna" }, computer: PLACE, show: { view: "browser", viewport: { width: 800, height: 600 } } })).rejects.toMatchObject({ code: "not_yours" });
    const here = await call("browser.open", { kind: "session", sessionId: "s-luna", sessionKind: "bot", bot: "luna" } as Caller, {});
    expect(here.computer).toBe("Studio");
    expect(app.tabs.has(here.id)).toBe(true);
    expect(app.tabs.has(tab.id)).toBe(false);
    // The app coming back never reopens the phone's tab on the app.
    await service.reconnect();
    expect(app.tabs.has(tab.id)).toBe(false);
  });
});
