// A session's browser tab on another of the person's computers, in this computer's panel (`browser/elsewhere.ts`): opened by their press, its live picture here, their
// first press takes it over there and their input goes to it, given back when they leave; what happens there (another address, a close, the link) is seen here. Two real
// browser services over an in-memory link, the far one with the real watch, take and give-back doors; no network and no browser.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { LinkView, TabInputEvent, TabView } from "@waifucave/moss-protocol";
import type { Link, LinkPriority, LinkStream } from "../../src/contracts/link-transport";
import { BrowserService } from "../../src/browser";
import { ContractError } from "../../src/contracts/common";
import { browserTakeHandlers, browserViewerHandlers } from "../../src/browser/methods";
import { serveBrowserPeers } from "../../src/browser/peers";
import { RemoteTake } from "../../src/browser/remote-take";
import type { MethodHandler } from "../../src/rpc/handler";
import { callsAsPerson, servesPerson } from "../person-there";
import { FakeApp } from "./fakes";

const wait = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) { if (ok()) return; await wait(5); }
  throw new Error(`never: ${what}`);
}

/** One end of a stream on the in-memory link. */
class End implements LinkStream {
  other!: End;
  #data = new Set<(b: Uint8Array) => void>();
  #end = new Set<() => void>();
  #held: Uint8Array[] = [];
  over = false;
  constructor(readonly id: string, readonly label: string, readonly priority: LinkPriority, readonly meta: unknown) {}
  async write(chunk: Uint8Array): Promise<void> {
    if (this.over) throw new Error("the stream is closed");
    const o = this.other;
    if (o.#data.size === 0) o.#held.push(chunk); else for (const fn of o.#data) fn(chunk);
  }
  end(): void { this.abort(); }
  abort(): void { for (const e of [this, this.other]) { if (e.over) continue; e.over = true; for (const fn of [...e.#end]) fn(); } }
  onData(fn: (b: Uint8Array) => void): () => void { this.#data.add(fn); for (const c of this.#held.splice(0)) fn(c); return () => this.#data.delete(fn); }
  onEnd(fn: () => void): () => void { this.#end.add(fn); return () => this.#end.delete(fn); }
}

/** Two computers' transports on one link. */
function link() {
  type Side = { doors: Map<string, (p: unknown, from: string) => unknown>; notes: Map<string, Set<(p: unknown, from: string) => void>>; streams: Map<string, (s: LinkStream, meta: unknown, from: string) => void>; watch: Set<(v: LinkView) => void> };
  const side = (): Side => ({ doors: new Map(), notes: new Map(), streams: new Map(), watch: new Set() });
  const sides: Record<string, Side> = { studio: side(), notebook: side() };
  let up = true, n = 0;
  const transport = (self: string, peer: string) => {
    const me = sides[self]!, them = sides[peer]!;
    const l = {
      peer, view: () => ({ peer, up }) as LinkView,
      request: async (method: string, params: unknown) => {
        if (!up) throw new Error("offline");
        const door = them.doors.get(method);
        if (door === undefined) throw new Error(`${peer} serves no \`${method}\``);
        return structuredClone(await door(structuredClone(params), self));
      },
      notify: (method: string, params: unknown) => { for (const fn of them.notes.get(method) ?? []) fn(structuredClone(params), self); },
      openStream: (label: string, priority: LinkPriority, meta?: unknown) => {
        const a = new End(`s${++n}`, label, priority, meta), b = new End(a.id, label, priority, meta);
        a.other = b; b.other = a;
        queueMicrotask(() => them.streams.get(label)?.(b, meta, self));
        return a;
      },
    };
    return {
      connect: async () => { if (!up) throw new Error("offline"); return l as unknown as Link; },
      handle: (m: string, fn: (p: unknown, from: string) => unknown) => { me.doors.set(m, fn); return () => me.doors.delete(m); },
      onNotify: (m: string, fn: (p: unknown, from: string) => void) => { const set = me.notes.get(m) ?? new Set(); me.notes.set(m, set.add(fn)); return () => set.delete(fn); },
      onStream: (label: string, fn: (s: LinkStream, meta: unknown, from: string) => void) => { me.streams.set(label, fn); return () => me.streams.delete(label); },
      watch: (fn: (v: LinkView) => void) => { me.watch.add(fn); return () => me.watch.delete(fn); },
      links: () => [{ peer, up }],
    } as never;
  };
  return { transport, set: (on: boolean) => { up = on; for (const [self, peer] of [["studio", "notebook"], ["notebook", "studio"]] as const) for (const fn of sides[self]!.watch) fn({ peer, up: on } as LinkView); }, sides };
}

/** The far computer's app: it says a tab's new address as the real one does, and which streams it was asked for. */
class FarApp extends FakeApp {
  service: BrowserService | undefined;
  override async command(id: string, command: Parameters<FakeApp["command"]>[1]): Promise<unknown> {
    const r = await super.command(id, command);
    if (command.kind === "navigate") this.service!.report([{ kind: "changed", tab: { ...this.service!.tabs({ kind: "user" }).find((t) => t.id === id)!, url: command.url } }]);
    return r;
  }
  streams(): string[] {
    const on = new Set<string>();
    for (const { command: c } of this.commands) if (c.kind === "stream") { if (c.on) on.add(c.stream); else on.delete(c.stream); }
    return [...on];
  }
}

const disposers: (() => void)[] = [];
afterEach(() => { for (const d of disposers.splice(0)) d(); });
const PERSON = { kind: "user" } as const;
const SIZE = { width: 460, height: 700 };

const shot = (bytes: number[]) => ({ format: "jpeg", width: 1280, height: 800, data: Buffer.from(bytes).toString("base64") });
const DOWN: TabInputEvent = { kind: "mouse", type: "down", x: 1, y: 1, button: "left", clicks: 1 };

/** Notebook's MOSS is an older one, which answers `peer.call` alone. */
let older = false;

/** The person sits at Studio; the session `s_1` runs on Notebook, with its browser there. */
async function pair(o: { noPictures?: true } = {}) {
  const wire = link();
  const app = new FarApp();
  const told: string[] = [];
  const input: TabInputEvent[] = [];
  app.answers.screenshot = shot([9]);
  const there = new BrowserService({ computer: "Notebook", app: () => app, shrinkPicture: async (bytes) => ({ width: 640, height: 400, data: Buffer.from(bytes).toString("base64") }) });
  app.service = there;
  there.serveStreams({ transport: wire.transport("notebook", "studio") } as never);
  there.onPersonOpened((tab, page) => told.push(`${tab.owner.kind === "session" ? tab.owner.session : ""} ${page.was ?? "new"} -> ${page.url}`));
  disposers.push(serveBrowserPeers({ service: there, peers: { transport: wire.transport("notebook", "studio"), computer: () => undefined, mayCall: () => true } }));
  const take = new RemoteTake({ service: there, transport: wire.transport("notebook", "studio"), hostInput: async (_tab, events) => { input.push(...events); return true; } });
  disposers.push(() => take.dispose());
  const doors = { ...browserViewerHandlers({ service: there }), ...browserTakeHandlers({ take }) } as Record<string, MethodHandler>;
  if (o.noPictures) doors["browser.picture"] = async () => { throw new ContractError("refused", "browser.picture can't be called from another environment as remote"); };
  servesPerson(wire.transport("notebook", "studio"), doors, { older });
  const events: string[] = [];
  const asks: string[] = [];
  const asPerson = callsAsPerson(wire.transport("studio", "notebook"), (name) => (name === "Notebook" ? "notebook" : undefined));
  const here = new BrowserService({ computer: "Studio", app: () => new FakeApp(), emit: (e: { type: string; tab?: TabView; id?: string }) => events.push(e.type === "tab_changed" ? `${e.tab!.url} ${e.tab!.place}${e.tab!.heldByUser ? " held" : ""}` : `closed ${e.id}`) } as never);
  let online = true;
  const away = here.serveElsewhere({
    transport: wire.transport("studio", "notebook"),
    computer: (name) => (name === "Notebook" ? { device: "notebook", online } : undefined),
    call: (computer, method, params) => { asks.push(method); return asPerson(computer, method, params); },
    pictureMs: 5,
    open: (session, page) => there.openForPerson(session, page, "studio"),
  });
  disposers.push(() => here.dispose(), () => there.dispose());
  const open = () => here.open(PERSON, { owner: { kind: "session", session: "s_1" }, url: "http://localhost:5173/", computer: "Notebook", show: { view: "browser", viewport: SIZE } });
  /** The far app sends a picture on every stream it was asked for. */
  const picture = (bytes: number[]) => {
    for (const s of app.streams()) {
      there.streamData(s, { kind: "config", codec: "jpeg", width: 1280, height: 800, codecString: "jpeg" });
      there.streamData(s, { kind: "frame", key: true, timestamp: Date.now() * 1000, data: new Uint8Array(bytes) });
    }
  };
  return { wire, there, here, away, app, asks, told, input, events, open, picture, offline: () => { online = false; wire.set(false); }, back: () => { online = true; wire.set(true); } };
}

for (const way of ["", ", whose MOSS is older"]) describe(`a session's page on another environment${way}, in this one's panel`, () => {
  beforeAll(() => { older = way !== ""; });

  test("the person's press opens it there as the session's own tab; here it is the session's too, shown in the panel, and its agent is told", async () => {
    const p = await pair();
    const tab = await p.open();
    expect(tab).toMatchObject({ computer: "Notebook", url: "http://localhost:5173/", place: "shown", view: "browser", owner: { kind: "session", session: "s_1" }, heldByUser: false });
    expect(p.there.tabs(PERSON).map((t) => [t.owner, t.url])).toEqual([[{ kind: "session", session: "s_1" }, "http://localhost:5173/"]]);
    expect(p.told).toEqual(["s_1 new -> http://localhost:5173/"]);
    expect((await p.here.list(PERSON, { owner: { kind: "session", session: "s_1" } })).map((t) => t.id)).toEqual([tab.id]);
    // Its agent works in the browser there: nothing of it is a tab an agent here can use, nor one this environment offers to the person's other devices.
    expect(await p.here.list({ kind: "agent", session: "s_1" }, { owner: { kind: "session", session: "s_1" } })).toEqual([]);
    expect(p.here.tabs(PERSON)).toEqual([]);
  });

  test("another address goes to the same tab there, and the agent hears which page it no longer has", async () => {
    const p = await pair();
    const tab = await p.open();
    expect((await p.here.navigate(PERSON, tab.id, "http://localhost:5173/about")).url).toBe("http://localhost:5173/about");
    expect(p.there.tabs(PERSON)).toHaveLength(1);
    expect(p.told[1]).toBe("s_1 http://localhost:5173/ -> http://localhost:5173/about");
  });

  test("the panel shows its newest picture and each new one, in the page's own size, and nothing is streamed; nobody looks, nothing is asked", async () => {
    const p = await pair();
    const tab = await p.open();
    const seen: string[] = [];
    const off = p.away.subscribe(tab.id, (f) => seen.push(`${f.width}x${f.height} ${f.format} ${Buffer.from(f.data, "base64").join(",")}`));
    await until("the picture that was asked for", () => seen.length === 1);
    expect(seen[0]).toBe("1280x800 jpeg 9");
    // Asked for once; then the agent takes one as it works.
    await wait(1_050);
    expect(p.app.commands.filter((c) => c.command.kind === "screenshot")).toHaveLength(1);
    p.app.answers.screenshot = shot([1, 2, 3]);
    await p.there.screenshot({ kind: "agent", session: "s_1" }, p.there.tabs(PERSON)[0]!.id);
    await until("the agent's picture", () => seen.length === 2);
    expect(seen[1]).toBe("1280x800 jpeg 1,2,3");
    expect(p.app.commands.some((c) => c.command.kind === "stream")).toBe(false);
    off();
    await wait(20);
    const asks = p.asks.length;
    await wait(40);
    expect([p.asks.length, p.app.commands.some((c) => c.command.kind === "stream")]).toEqual([asks, false]);
  });

  test("a hidden panel and a disposed panel ask for no pictures even with a reader attached", async () => {
    const p = await pair();
    const tab = await p.open();
    p.away.subscribe(tab.id, () => {});
    const count = () => p.asks.filter((m) => m === "browser.picture").length;
    await until("pictures", () => count() > 1);
    p.away.leave("browser");
    const hidden = count();
    await wait(40);
    expect(count()).toBe(hidden);
    p.away.show(tab.id, "browser");
    await until("pictures again", () => count() > hidden);
    p.away.dispose();
    const gone = count();
    await wait(40);
    expect(count()).toBe(gone);
  });

  test("the first press streams the page, given back it is pictures again and nothing is streamed", async () => {
    const p = await pair();
    const tab = await p.open();
    const seen: string[] = [];
    p.away.subscribe(tab.id, (f) => seen.push(Buffer.from(f.data, "base64").join(",")));
    await until("a picture", () => seen.length === 1);
    await p.away.input(tab.id, [DOWN]);
    expect([p.app.streams().length, p.there.tabs(PERSON)[0]!.heldByUser]).toEqual([1, true]);
    p.picture([4, 4]);
    await until("the live page", () => seen.at(-1) === "4,4");
    p.app.answers.screenshot = shot([5]);
    p.here.hold(tab.id, false);
    await until("the stream ended there", () => p.app.streams().length === 0);
    // The person used the page: what it looks like now is asked for.
    await until("pictures again", () => seen.at(-1) === "5");
    expect(p.there.tabs(PERSON)[0]!.heldByUser).toBe(false);
  });

  test("a move or a scroll takes nothing over; the first press does and no more, and what is done in the live page goes there; given back, the agent has it again", async () => {
    const p = await pair();
    const tab = await p.open();
    p.away.subscribe(tab.id, () => {});
    const move: TabInputEvent = { kind: "mouse", type: "move", x: 5, y: 5 }, down: TabInputEvent = { kind: "mouse", type: "down", x: 640, y: 400, button: "left", clicks: 1 };
    await p.away.input(tab.id, [move, { kind: "wheel", x: 5, y: 5, dx: 0, dy: -10 }]);
    expect([p.there.tabs(PERSON)[0]!.heldByUser, p.away.view(tab.id)!.heldByUser]).toEqual([false, false]);
    await p.away.input(tab.id, [move, down]);
    // That press was made on a picture: the page may be another by now, so it does nothing there, nor does what follows until the live page is seen.
    await p.away.input(tab.id, [{ ...down, type: "up" }, { kind: "ime", text: "too early" }]);
    await wait(20);
    expect(p.input).toEqual([]);
    const seen: string[] = [];
    p.away.subscribe(tab.id, (f) => seen.push(Buffer.from(f.data, "base64").join(",")));
    p.picture([4]);
    await until("the live page", () => seen.at(-1) === "4");
    await p.away.input(tab.id, [down, { kind: "ime", text: "héllo" }]);
    await until("the input is there", () => p.input.length === 2);
    expect(p.input).toEqual([down, { kind: "ime", text: "héllo" }]);
    expect([p.there.tabs(PERSON)[0]!.heldByUser, p.away.view(tab.id)!.heldByUser]).toEqual([true, true]);
    p.here.hold(tab.id, false);
    await until("given back there", () => p.there.tabs(PERSON)[0]!.heldByUser === false);
    expect(p.away.view(tab.id)!.heldByUser).toBe(false);
  });

  test("giving back on the host ends control here even before the tab notices arrive", async () => {
    const p = await pair();
    const tab = await p.open();
    p.wire.sides.studio!.notes.delete("tab_changed");
    p.away.subscribe(tab.id, () => {});
    await p.away.input(tab.id, [DOWN]);
    expect(p.away.view(tab.id)?.heldByUser).toBe(true);
    p.there.hold(p.there.tabs(PERSON)[0]!.id, false);
    await until("given back here", () => p.away.view(tab.id)?.heldByUser === false);
    expect(p.app.streams()).toHaveLength(0);
    await p.away.input(tab.id, [{ kind: "key", type: "char", key: "a" }]);
    expect(p.input).toEqual([]);
  });

  test("what that environment said of the tab before the press, arriving after it, ends nothing: the typing goes on in one line, in order", async () => {
    const p = await pair();
    const tab = await p.open();
    p.away.subscribe(tab.id, () => {});
    const heard = p.wire.sides.studio!.notes, told = heard.get("tab_changed")!, before = p.there.tabs(PERSON)[0]!;
    const says = (heldByUser: boolean) => { for (const fn of told) fn({ tab: { ...before, heldByUser } }, "notebook"); };
    // Its notices are slower than its answers here.
    heard.delete("tab_changed");
    let lines = 0;
    const door = p.wire.sides.notebook!.streams.get("browser.input")!;
    p.wire.sides.notebook!.streams.set("browser.input", (...a) => { lines++; door(...a); });
    const letter = (key: string): TabInputEvent => ({ kind: "key", type: "char", key });
    await p.away.input(tab.id, [DOWN]);
    const seen: string[] = [];
    p.away.subscribe(tab.id, (f) => seen.push(Buffer.from(f.data, "base64").join(",")));
    p.picture([4]);
    await until("the live page", () => seen.at(-1) === "4");
    await Promise.all([..."typed"].map((k) => p.away.input(tab.id, [letter(k)])));
    says(false);
    expect(p.away.view(tab.id)!.heldByUser).toBe(true);
    await Promise.all([..."from"].map((k) => p.away.input(tab.id, [letter(k)])));
    says(true);
    await Promise.all([..."here"].map((k) => p.away.input(tab.id, [letter(k)])));
    await until("all of it is there", () => p.input.length === 13);
    expect([p.input.map((e) => (e.kind === "key" ? e.key : "")).join(""), lines]).toEqual(["typedfromhere", 1]);
    // Said after its own word that the person has it, it is over.
    says(false);
    expect(p.away.view(tab.id)!.heldByUser).toBe(false);
  });

  test("a page with no picture yet is loading here, and the one before is not shown for it", async () => {
    const p = await pair();
    const tab = await p.open();
    const seen: string[] = [];
    p.away.subscribe(tab.id, (f) => seen.push(Buffer.from(f.data, "base64").join(",")));
    await until("a picture", () => seen.at(-1) === "9");
    const slow = Promise.withResolvers<unknown>();
    p.app.answers.screenshot = slow.promise;
    await p.here.navigate(PERSON, tab.id, "http://localhost:5173/other");
    await until("it says that it loads", () => p.away.view(tab.id)!.loading && seen.at(-1) !== "9");
    slow.resolve(shot([6]));
    await until("the new page", () => seen.at(-1) === "6");
    expect(p.away.view(tab.id)!.loading).toBe(false);
  });

  test("leaving the view gives a taken page back; closing the tab here leaves the session's page there", async () => {
    const p = await pair();
    const tab = await p.open();
    p.away.subscribe(tab.id, () => {});
    await p.away.input(tab.id, [{ kind: "key", type: "down", key: "a" }]);
    expect(p.there.tabs(PERSON)[0]!.heldByUser).toBe(true);
    await p.here.hide(PERSON, tab.id);
    await until("given back there", () => p.there.tabs(PERSON)[0]!.heldByUser === false);
    await p.here.close(PERSON, tab.id);
    expect(await p.here.list(PERSON)).toEqual([]);
    expect(p.there.tabs(PERSON)).toHaveLength(1);
    expect(p.events.at(-1)).toBe(`closed ${tab.id}`);
  });

  test("a close there closes it here; an environment that can't be reached says so, and its picture comes again when it is back", async () => {
    const p = await pair();
    const tab = await p.open();
    let pictures = 0;
    p.away.subscribe(tab.id, () => { pictures++; });
    await until("a picture", () => pictures === 1);
    p.offline();
    await expect(p.open()).rejects.toThrow("Notebook can't be reached now");
    p.back();
    await until("a picture again", () => pictures > 1);
    await p.there.close(PERSON, p.there.tabs(PERSON)[0]!.id);
    await until("closed here", () => !p.away.has(tab.id));
  });
});

test("an environment whose MOSS gives no single pictures streams the page while the panel shows it, as before", async () => {
  older = true;
  const p = await pair({ noPictures: true });
  const tab = await p.open();
  const seen: string[] = [];
  const off = p.away.subscribe(tab.id, (f) => seen.push(Buffer.from(f.data, "base64").join(",")));
  await until("the far app streams it", () => p.app.streams().length === 1);
  await wait(10);
  p.picture([7]);
  await until("the live page", () => seen.at(-1) === "7");
  await p.away.input(tab.id, [DOWN]);
  p.here.hold(tab.id, false);
  await until("given back there", () => p.there.tabs(PERSON)[0]!.heldByUser === false);
  expect(p.app.streams()).toHaveLength(1);
  off();
  await until("the far app stops", () => p.app.streams().length === 0);
});
