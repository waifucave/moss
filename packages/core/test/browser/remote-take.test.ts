// The person's phone (or another of their computers) takes a computer's browser tab over (the owner's ruling of 2026-12-10):
// `browser.take` through the real MOSS server's link hello and `peer.call`, the input on a `browser.input` link stream, the
// give-back by call and by the end of the watch, and the engine's refusals. The wire is in memory: no network, no browser;
// the app's tabs are the fake app, whose port receives the DevTools input a headless shell would.
import { afterEach, describe, expect, test } from "bun:test";
import { BROWSER_DEVICE_SIZES, BROWSER_INPUT_LABEL, MOSS_ERR, MOSS_PROTOCOL_VERSION, type Caller, type LinkView, type TabInputEvent } from "@waifucave/moss-protocol";
import { MossTokens } from "../../src/auth/moss-tokens";
import { SessionProcesses } from "../../src/auth/moss-caller";
import type { Link, LinkPriority, LinkStream } from "../../src/contracts/link-transport";
import { createMossServer, laneMethodHandlers, type MossConn } from "../../src/ipc/moss";
import { peerCall, type PeerCallDeps } from "../../src/links/peer-call";
import { BrowserService, browserTakeHandlers, browserViewerHandlers, DeviceViews, RemoteTake, tabInputToCdp, tabInputsToCdp } from "../../src/browser";
import { tabHandback } from "../../src/browser/handback";
import { browserRpcHandlers } from "../../src/browser/rpc-handlers";
import { deviceCalls } from "../../src/browser/device-calls";
import { presentCalls } from "../../../../plugins/moss/plugins/browser-view/client/presenting";
import { PRESETS } from "../../../../plugins/moss/plugins/browser-view/client/device";
import { FakeApp } from "./fakes";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const PHONE = "p".repeat(32);
const LAPTOP = "l".repeat(32);
const OTHER = "o".repeat(32);

class LinkOut implements LinkStream {
  readonly written: Uint8Array[] = [];
  aborted: string | undefined;
  constructor(readonly id: string, readonly label: string, readonly priority: LinkPriority) {}
  write(chunk: Uint8Array): Promise<void> { this.written.push(chunk); return Promise.resolve(); }
  end(): void {}
  abort(reason?: string): void { this.aborted = reason ?? "aborted"; }
  onData(): () => void { return () => {}; }
  onEnd(): () => void { return () => {}; }
}

/** A viewer's input stream as the engine receives it: the viewer pushes bytes, the engine may abort it. */
class InputStream implements LinkStream {
  readonly label = BROWSER_INPUT_LABEL;
  readonly priority: LinkPriority = "control";
  aborted: string | undefined;
  private data: ((c: Uint8Array) => void)[] = [];
  private end_: (() => void)[] = [];
  constructor(readonly id: string) {}
  /** What the engine wrote back on the stream (the reply lines), decoded. */
  readonly replies: unknown[] = [];
  write(chunk: Uint8Array): Promise<void> { for (const l of new TextDecoder().decode(chunk).split("\n")) if (l !== "") this.replies.push(JSON.parse(l)); return Promise.resolve(); }
  end(): void { for (const f of this.end_) f(); }
  abort(reason?: string): void { this.aborted = reason ?? "aborted"; }
  onData(fn: (c: Uint8Array) => void): () => void { this.data.push(fn); return () => { this.data = this.data.filter((x) => x !== fn); }; }
  onEnd(fn: () => void): () => void { this.end_.push(fn); return () => {}; }
  send(...lines: (TabInputEvent | string)[]): void {
    const bytes = new TextEncoder().encode(lines.map((l) => `${typeof l === "string" ? l : JSON.stringify(l)}\n`).join(""));
    for (const f of this.data) f(bytes);
  }
  raw(bytes: Uint8Array): void { for (const f of this.data) f(bytes); }
}

/** The link transport as the engine sees it: streams opened to a device, the streams a viewer opens to it, and links going down. */
class Wire {
  readonly out: LinkOut[] = [];
  private readonly handlers = new Map<string, (s: LinkStream, meta: unknown, from: string) => void>();
  private readonly watchers: ((v: LinkView) => void)[] = [];
  async connect(peer: string): Promise<Link> {
    return {
      peer, view: () => ({ peer, up: true }) as LinkView, request: async () => undefined as never, notify: () => {},
      openStream: (label: string, priority: LinkPriority) => { const s = new LinkOut(`ls_${this.out.length + 1}`, label, priority); this.out.push(s); return s; },
    };
  }
  watch(fn: (v: LinkView) => void): () => void { this.watchers.push(fn); return () => {}; }
  onStream(label: string, fn: (s: LinkStream, meta: unknown, from: string) => void): () => void { this.handlers.set(label, fn); return () => this.handlers.delete(label); }
  /** The viewer opens its input stream. */
  openInput(from: string, meta: unknown): InputStream {
    const s = new InputStream(`in_${Math.random().toString(36).slice(2, 8)}`);
    this.handlers.get(BROWSER_INPUT_LABEL)?.(s, meta, from);
    return s;
  }
  linkDown(peer: string): void { for (const w of this.watchers) w({ peer, up: false } as LinkView); }
}

let disposers: (() => void)[] = [];
afterEach(() => { for (const d of disposers.splice(0)) d(); });

function setup(opts: { hostInput?: (tab: string, events: TabInputEvent[]) => Promise<boolean> } = {}) {
  const app = new FakeApp();
  const wire = new Wire();
  let n = 0;
  const service = new BrowserService({ computer: "Studio", app: () => app, newId: () => `tab_${++n}`, streams: { transport: wire as never } });
  disposers.push(() => service.dispose());
  const told: { owner: unknown; from: string; text: string }[] = [];
  const handback = tabHandback({ computer: "Studio", deliver: async (owner, input) => { told.push({ owner, from: input.from, text: (input as { text: string }).text }); return undefined; } });
  disposers.push(service.onEvent((e) => handback.tabEvent(e)));
  const views: DeviceViews = new DeviceViews(service, (tab) => take.holder(tab));
  disposers.push(() => views.dispose());
  const take: RemoteTake = new RemoteTake({ service, transport: wire as never, asDevice: (tab) => views.shows(tab), ...(opts.hostInput !== undefined ? { hostInput: opts.hostInput } : {}) });
  disposers.push(() => take.dispose());
  const lane = laneMethodHandlers(browserTakeHandlers({ take, views, service }));
  const rpc = browserRpcHandlers(() => service, () => true, lane["browser.giveBack"], lane["browser.point"]);
  const tokens = new MossTokens({ appToken: "a".repeat(43), verifyCli: async () => false });
  const server = createMossServer({
    tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32),
    handlers: { ...laneMethodHandlers(browserViewerHandlers({ service })), "browser.take": lane["browser.take"]!, "browser.device": lane["browser.device"]!, "browser.point": rpc["browser.point"]!, "browser.giveBack": rpc["browser.giveBack"]! },
  });
  disposers.push(() => server.dispose());
  let connId = 0;
  const phone = async (device = PHONE): Promise<MossConn> => {
    const hello = { protocolVersion: MOSS_PROTOCOL_VERSION, role: "remote", device, clientName: "iPhone", token: tokens.mint({ role: "remote", device }) };
    return (await server.linkHello(++connId, hello, { device, role: "remote" }, () => {})).conn;
  };
  const peerDeps: PeerCallDeps = {
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: (method, params, caller, role) => server.dispatch(method, params, { caller, role }),
  };
  const fromPeer = (method: string, params: unknown, as: Caller, from = LAPTOP) => peerCall(peerDeps, { method, params, as, role: "remote" }, from);
  return { app, wire, service, take, told, server, phone, fromPeer };
}
type Setup = ReturnType<typeof setup>;

const alpha = { kind: "bot" as const, bot: "alpha" };
async function watching(s: Setup, conn: MossConn): Promise<{ tab: string; stream: string }> {
  const tab = (await s.service.open({ kind: "user" }, { owner: alpha, url: "https://shop.example/cart" })).id;
  const { stream } = (await s.server.handle(conn, "browser.stream", { id: tab, on: true, codecs: ["jpeg"] })) as { stream: string };
  return { tab, stream };
}
const click: TabInputEvent = { kind: "mouse", type: "down", x: 120.5, y: 80, button: "left", clicks: 1 };
const cdps = (s: Setup) => s.app.commands.filter((c) => c.command.kind === "cdp").map((c) => c.command as { method: string; params: Record<string, unknown> });

describe("the phone takes a tab over and sends its input", () => {
  test("it takes the tab it is watching: held as the person, the owning bot is told, and its input reaches the app's port as DevTools input", async () => {
    const s = setup();
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    expect(await s.server.handle(conn, "browser.take", { id: tab, stream })).toEqual({ ok: true });
    expect(s.service.tabs({ kind: "user" })[0]!.heldByUser).toBe(true);
    expect(s.take.holder(tab)).toBe(PHONE);
    await flush();
    expect(s.told.map((t) => [t.owner, t.from, t.text])).toEqual([[alpha, "note", expect.stringContaining("The person took over the browser tab")]]);
    // The bot's own commands on it are refused meanwhile.
    await expect(s.service.navigate({ kind: "agent", bot: "alpha" }, tab, "https://x.example/")).rejects.toMatchObject({ code: "held" });
    // The input stream: meta names the take's stream; lines go in order to the page as DevTools input.
    const input = s.wire.openInput(PHONE, { stream });
    input.send(click, { kind: "mouse", type: "up", x: 120.5, y: 80, button: "left" }, { kind: "ime", text: "shoes" });
    await flush(); await flush();
    expect(input.aborted).toBeUndefined();
    expect(cdps(s).map((c) => [c.method, c.params.type ?? c.params.text])).toEqual([
      ["Input.dispatchMouseEvent", "mousePressed"], ["Input.dispatchMouseEvent", "mouseReleased"], ["Input.insertText", "shoes"],
    ]);
    expect(cdps(s)[0]!.params).toMatchObject({ x: 120.5, y: 80, button: "left", clickCount: 1 });
  });

  test("where a program runs the pages, the input goes to its host.tab.input path and not as DevTools input", async () => {
    const sent: { tab: string; events: TabInputEvent[] }[] = [];
    const s = setup({ hostInput: async (tab, events) => { sent.push({ tab, events }); return true; } });
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    const input = s.wire.openInput(PHONE, { stream });
    input.send(click, { kind: "wheel", x: 5, y: 6, dx: 0, dy: -40 });
    await flush(); await flush();
    expect(sent).toEqual([{ tab, events: [click, { kind: "wheel", x: 5, y: 6, dx: 0, dy: -40 }] }]);
    expect(cdps(s)).toEqual([]);
  });

  test("a host input that fails is said to the device once for a run of failures, in fixed words, and the next failure after a success is said again", async () => {
    let fail = true;
    const sent: TabInputEvent[][] = [];
    const s = setup({ hostInput: async (_tab, events) => { if (fail) throw new Error("host.tab.input timed out at /Users/someone/secret"); sent.push(events); return true; } });
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    const input = s.wire.openInput(PHONE, { stream });
    input.send(click);
    await flush(); await flush();
    input.send({ kind: "key", type: "down", key: "a" });
    input.send({ kind: "key", type: "up", key: "a" });
    await flush(); await flush();
    // Three batches failed in one run: one line, fixed words (never the failure's own message), nothing reached the page.
    expect(input.replies).toEqual([{ error: "The page isn't taking your input right now.", code: "input_failed" }]);
    expect(JSON.stringify(input.replies)).not.toContain("secret");
    expect(cdps(s)).toEqual([]);
    // The host is back: the input is taken and nothing more is said; a later failure is a new run, said again.
    fail = false;
    input.send(click);
    await flush(); await flush();
    expect(sent).toHaveLength(1);
    expect(input.replies).toHaveLength(1);
    fail = true;
    input.send(click);
    await flush(); await flush();
    expect(input.replies).toHaveLength(2);
    expect(input.aborted).toBeUndefined();
  });

  test("another of the person's environments takes a tab through peer.call, as the person", async () => {
    const s = setup();
    const user: Caller = { kind: "user", client: "app" };
    const tab = (await s.service.open({ kind: "user" }, { owner: alpha, url: "https://shop.example/" })).id;
    const { stream } = (await s.fromPeer("browser.stream", { id: tab, on: true }, user)).result as { stream: string };
    expect((await s.fromPeer("browser.take", { id: tab, stream }, user)).result).toEqual({ ok: true });
    expect(s.take.holder(tab)).toBe(LAPTOP);
    const input = s.wire.openInput(LAPTOP, { stream });
    input.send({ kind: "key", type: "down", key: "Enter" });
    await flush(); await flush();
    expect(cdps(s)[0]).toMatchObject({ method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13 } });
    expect((await s.fromPeer("browser.giveBack", { id: tab }, user)).result).toEqual({ ok: true });
    expect(s.service.tabs({ kind: "user" })[0]!.heldByUser).toBe(false);
  });
});

describe("what is refused", () => {
  test("a layer, cli or app connection is refused browser.take; a session, plugin or core on a device's link is refused too", async () => {
    const s = setup();
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    const user: Caller = { kind: "user", client: "app" };
    for (const role of ["layer", "cli", "app", "web"] as const) {
      for (const caller of [user, { kind: "plugin", pluginId: "moss/browser-view" }] as Caller[]) {
        await expect(s.server.dispatch("browser.take", { id: tab, stream }, { caller, role })).rejects.toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
      }
    }
    expect(s.take.holder(tab)).toBeUndefined();
    expect(s.service.tabs({ kind: "user" })[0]!.heldByUser).toBe(false);
  });

  test("input with no take, from another device, on a stream that isn't the take's, or after the take ended, is refused or dropped", async () => {
    const s = setup();
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    // Before any take: aborted, nothing sent.
    const early = s.wire.openInput(PHONE, { stream });
    expect(early.aborted).toBeTruthy();
    early.send(click);
    // A meta that names nothing, and one that names a stream of nobody's.
    expect(s.wire.openInput(PHONE, {}).aborted).toBeTruthy();
    expect(s.wire.openInput(PHONE, { stream: "bs_none" }).aborted).toBeTruthy();
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    // Another device can't use the take's stream.
    expect(s.wire.openInput(OTHER, { stream }).aborted).toBeTruthy();
    // The holder's: taken; then the take ends, and a line still in flight is dropped.
    const input = s.wire.openInput(PHONE, { stream });
    expect(input.aborted).toBeUndefined();
    await s.server.handle(conn, "browser.giveBack", { id: tab });
    input.send(click);
    await flush(); await flush();
    expect(cdps(s)).toEqual([]);
  });

  test("a take needs the device's own watch stream of that tab; a session's call, a held tab and a missing tab are refused", async () => {
    const s = setup();
    const conn = await s.phone();
    const other = await s.phone(OTHER);
    const { tab, stream } = await watching(s, conn);
    const second = (await s.service.open({ kind: "user" }, { owner: alpha, url: "https://b.example/" })).id;
    // Not this device's stream, a stream of another tab, a stream that doesn't exist, a tab that doesn't exist.
    await expect(s.server.handle(other, "browser.take", { id: tab, stream })).rejects.toMatchObject({ data: { code: "not_yours" } });
    await expect(s.server.handle(conn, "browser.take", { id: second, stream })).rejects.toMatchObject({ data: { code: "not_yours" } });
    await expect(s.server.handle(conn, "browser.take", { id: tab, stream: "bs_none" })).rejects.toMatchObject({ data: { code: "not_yours" } });
    expect(s.service.tabs({ kind: "user" }).every((t) => !t.heldByUser)).toBe(true);
    // A session of the other computer can't take (noSessions), nor can a plugin or the core there.
    for (const as of [{ kind: "session", sessionId: "s_remote", sessionKind: "coding" }, { kind: "plugin", pluginId: "moss/browser-view" }, { kind: "core" }] as Caller[]) {
      await expect(s.fromPeer("browser.take", { id: tab, stream }, as)).rejects.toMatchObject({ code: "refused" });
    }
    // A tab the person holds at the computer it is on is not taken from them; the other device's hold isn't either.
    s.service.hold(tab, true);
    await expect(s.server.handle(conn, "browser.take", { id: tab, stream })).rejects.toMatchObject({ data: { code: "held" } });
    s.service.hold(tab, false);
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    const otherStream = ((await s.server.handle(other, "browser.stream", { id: tab, on: true })) as { stream: string }).stream;
    await expect(s.server.handle(other, "browser.take", { id: tab, stream: otherStream })).rejects.toMatchObject({ data: { code: "held" } });
    // Only the device that took it gives it back; the call on a tab nobody holds takes nothing.
    await expect(s.server.handle(other, "browser.giveBack", { id: tab })).rejects.toMatchObject({ data: { code: "not_yours" } });
    expect(s.take.holder(tab)).toBe(PHONE);
    await s.server.handle(conn, "browser.giveBack", { id: tab });
    await s.server.handle(conn, "browser.giveBack", { id: tab });
    expect(s.service.tabs({ kind: "user" }).find((t) => t.id === tab)!.heldByUser).toBe(false);
    void MOSS_ERR;
  });

  test("lines that aren't events, or are too long, are dropped or end the stream; a line comes in pieces", async () => {
    const s = setup();
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    const input = s.wire.openInput(PHONE, { stream });
    input.send("not json", JSON.stringify({ kind: "mouse", type: "teleport", x: 1, y: 1 }), "", { kind: "ime", text: "ok" });
    const piece = new TextEncoder().encode(JSON.stringify({ kind: "ime", text: "split" }) + "\n");
    input.raw(piece.subarray(0, 7));
    input.raw(piece.subarray(7));
    await flush(); await flush();
    expect(cdps(s).map((c) => c.params.text)).toEqual(["ok", "split"]);
    expect(input.aborted).toBeUndefined();
    // The limit is 4096 bytes with the newline. A valid event padded with trailing blanks to exactly that is taken; one byte more is dropped
    // (its newline came, so the stream goes on); several lines in one chunk all go.
    const padded = (bytes: number) => {
      const base = JSON.stringify({ kind: "ime", text: "pad" });
      return base + " ".repeat(bytes - base.length);
    };
    const atLimit = padded(4096 - 1);
    const overLimit = padded(4096);
    expect(new TextEncoder().encode(atLimit).byteLength + 1).toBe(4096);
    expect(new TextEncoder().encode(overLimit).byteLength + 1).toBe(4097);
    input.send(atLimit, overLimit, { kind: "ime", text: "after" });
    await flush(); await flush();
    expect(cdps(s).map((c) => c.params.text)).toEqual(["ok", "split", "pad", "after"]);
    expect(input.aborted).toBeUndefined();
    input.raw(new Uint8Array(5000).fill(65));
    expect(input.aborted).toBeTruthy();
  });
});

describe("the tab goes back to its bot", () => {
  test("by the phone's call: the hold ends and the bot is told, and its commands work again", async () => {
    const s = setup();
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    expect(await s.server.handle(conn, "browser.giveBack", { id: tab })).toEqual({ ok: true });
    await flush();
    expect(s.service.tabs({ kind: "user" })[0]!.heldByUser).toBe(false);
    expect(s.told.map((t) => t.from)).toEqual(["note", "notice"]);
    expect(s.told[1]!.text).toContain("The person gave the tab back");
    await s.service.navigate({ kind: "agent", bot: "alpha" }, tab, "https://done.example/");
  });

  test("giving back at the host ends only the holder's stream and the agent can work again", async () => {
    const s = setup();
    const conn = await s.phone();
    const { tab, stream } = await watching(s, conn);
    const other = await s.phone(OTHER);
    const watchingToo = await s.server.handle(other, "browser.stream", { id: tab, on: true }) as { stream: string };
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    const input = s.wire.openInput(PHONE, { stream });
    s.service.hold(tab, false);
    input.send(click);
    await flush();
    expect(s.take.holder(tab)).toBeUndefined();
    expect(s.service.streamViewer(stream)).toBeUndefined();
    expect(s.service.streamViewer(watchingToo.stream)).toBeDefined();
    expect(cdps(s)).toEqual([]);
    await s.service.navigate({ kind: "agent", bot: "alpha" }, tab, "https://done.example/");
  });

  test("when its watch stream ends, its link drops or the device is revoked", async () => {
    for (const how of ["stream off", "link down", "revoked", "tab closed"] as const) {
      const s = setup();
      const conn = await s.phone();
      const { tab, stream } = await watching(s, conn);
      await s.server.handle(conn, "browser.take", { id: tab, stream });
      expect(s.service.tabs({ kind: "user" })[0]!.heldByUser).toBe(true);
      if (how === "stream off") await s.server.handle(conn, "browser.stream", { id: tab, on: false });
      else if (how === "link down") s.wire.linkDown(PHONE);
      else if (how === "revoked") s.service.deviceRevoked(PHONE);
      else await s.service.close({ kind: "user" }, tab);
      await flush();
      if (how === "tab closed") { expect(s.take.holder(tab)).toBeUndefined(); expect(s.service.tabs({ kind: "user" })).toEqual([]); continue; }
      expect([how, s.service.tabs({ kind: "user" })[0]!.heldByUser, s.take.holder(tab)]).toEqual([how, false, undefined]);
      expect([how, s.told.map((t) => t.from)]).toEqual([how, ["note", "notice"]]);
    }
  });
});

describe("DevTools input for a tab no program draws input into", () => {
  test("Enter (a down and an up, no char) submits and Backspace (a down and an up) deletes: the commands a page needs for each", () => {
    expect(tabInputsToCdp([{ kind: "key", type: "down", key: "Enter" }, { kind: "key", type: "up", key: "Enter" }]).map((c) => c.params)).toEqual([
      { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13, modifiers: 0 },
      { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 0 },
    ]);
    expect(tabInputsToCdp([{ kind: "key", type: "down", key: "Backspace" }, { kind: "key", type: "up", key: "Backspace" }]).map((c) => c.params)).toEqual([
      { type: "rawKeyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, modifiers: 0 },
      { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, modifiers: 0 },
    ]);
  });

  test("each kind of event becomes the commands a headless page takes", () => {
    expect(tabInputToCdp({ kind: "mouse", type: "down", x: 10, y: 20, button: "right", clicks: 2, modifiers: ["shift", "Control"] })).toEqual([
      { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 10, y: 20, button: "right", clickCount: 2, modifiers: 10 } },
    ]);
    expect(tabInputToCdp({ kind: "mouse", type: "move", x: 1, y: 2 })).toEqual([{ method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 1, y: 2, button: "none", modifiers: 0 } }]);
    expect(tabInputToCdp({ kind: "mouse", type: "leave", x: 1, y: 2 })).toEqual([]);
    expect(tabInputToCdp({ kind: "wheel", x: 5, y: 6, dx: 3, dy: -40 })).toEqual([{ method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: 5, y: 6, deltaX: -3, deltaY: 40, modifiers: 0 } }]);
    expect(tabInputsToCdp([
      { kind: "key", type: "down", key: "a" }, { kind: "key", type: "char", key: "a" }, { kind: "key", type: "up", key: "a" },
      { kind: "key", type: "down", key: "Left" }, { kind: "key", type: "down", key: "Enter" }, { kind: "ime", text: "日本" }, { kind: "ime", text: "" },
    ]).map((c) => [c.method, c.params])).toEqual([
      ["Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", windowsVirtualKeyCode: 65, modifiers: 0 }],
      ["Input.dispatchKeyEvent", { type: "char", key: "a", text: "a", unmodifiedText: "a", modifiers: 0 }],
      ["Input.dispatchKeyEvent", { type: "keyUp", key: "a", windowsVirtualKeyCode: 65, modifiers: 0 }],
      ["Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37, modifiers: 0 }],
      ["Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", windowsVirtualKeyCode: 13, modifiers: 0 }],
      ["Input.insertText", { text: "日本" }],
    ]);
  });
});

describe("the page a phone watches, shown as a device", () => {
  const PHONE_SIZE = { kind: "phone", width: 390, height: 844 };
  const places = (s: Setup) => s.app.commands.filter((c) => c.command.kind === "place").map((c) => c.command as { place: string; viewport: unknown });
  const view = (s: Setup, tab: string) => s.service.tabs({ kind: "user" }).find((t) => t.id === tab)!;

  test("it lays out at the chosen size with touch and a mobile user agent, and is a desktop's page again when the phone says so", async () => {
    const s = setup(), conn = await s.phone(), { tab, stream } = await watching(s, conn);
    s.app.cdpAnswer = (method) => (method === "Runtime.evaluate" ? { result: { value: "Mozilla/5.0 Chrome/152.0.0.0 Safari/537.36" } } : null);
    expect(await s.server.handle(conn, "browser.device", { id: tab, stream, device: PHONE_SIZE })).toEqual({ ok: true });
    expect(places(s)).toEqual([{ kind: "place", place: "headless", viewport: { width: 390, height: 844 } }] as never);
    expect(cdps(s).map((c) => c.method)).toEqual(["Runtime.evaluate", "Emulation.setTouchEmulationEnabled", "Emulation.setEmitTouchEventsForMouse", "Emulation.setUserAgentOverride"]);
    expect(cdps(s)[3]!.params["userAgent"]).toContain("Chrome/152.0.0.0 Mobile");
    expect(view(s, tab).viewport).toEqual({ width: 390, height: 844 });
    await s.server.handle(conn, "browser.device", { id: tab, stream });
    expect(places(s).at(-1)).toMatchObject({ viewport: { width: 1280, height: 800 } });
    expect(cdps(s).at(-1)).toMatchObject({ method: "Emulation.setUserAgentOverride", params: { userAgent: "" } });
  });

  test("the end of the watch takes the device off", async () => {
    const s = setup(), conn = await s.phone(), { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.device", { id: tab, stream, device: PHONE_SIZE });
    await s.server.handle(conn, "browser.stream", { id: tab, on: false });
    await flush(); await flush();
    expect(view(s, tab).viewport).toEqual({ width: 1280, height: 800 });
  });

  test("a window here that shows the tab has its own size: the end of the watch leaves it alone", async () => {
    const s = setup(), conn = await s.phone(), { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.device", { id: tab, stream, device: PHONE_SIZE });
    await s.service.show({ kind: "user" }, tab, "panel", { width: 700, height: 900 });
    const before = s.app.commands.length;
    await s.server.handle(conn, "browser.stream", { id: tab, on: false });
    await flush(); await flush();
    expect(s.app.commands.slice(before).filter((c) => c.command.kind === "place" || c.command.kind === "cdp")).toEqual([]);
    expect(view(s, tab).viewport).toEqual({ width: 700, height: 900 });
  });

  test("another device's stream, a tab somebody uses there and a session's call are refused", async () => {
    const s = setup(), conn = await s.phone(), other = await s.phone(OTHER), { tab, stream } = await watching(s, conn);
    await expect(s.server.handle(other, "browser.device", { id: tab, stream, device: PHONE_SIZE })).rejects.toBeDefined();
    s.service.hold(tab, true);
    await expect(s.server.handle(conn, "browser.device", { id: tab, stream, device: PHONE_SIZE })).rejects.toThrow("using this tab");
    expect(places(s)).toEqual([]);
  });

  test("while the phone holds the tab its size can change, and a finger on it is a touch", async () => {
    const s = setup(), conn = await s.phone(), { tab, stream } = await watching(s, conn);
    await s.server.handle(conn, "browser.take", { id: tab, stream });
    await s.server.handle(conn, "browser.device", { id: tab, stream, device: PHONE_SIZE });
    expect(view(s, tab).heldByUser).toBe(true);
    const before = cdps(s).length, input = s.wire.openInput(PHONE, { stream });
    input.send(click, { ...click, type: "move", y: 40 }, { ...click, type: "up", y: 40 }, { kind: "ime", text: "hi" });
    await flush(); await flush();
    expect(cdps(s).slice(before)).toEqual([
      { kind: "cdp", method: "Input.dispatchTouchEvent", params: { type: "touchStart", touchPoints: [{ x: 120.5, y: 80 }] } },
      { kind: "cdp", method: "Input.dispatchTouchEvent", params: { type: "touchMove", touchPoints: [{ x: 120.5, y: 40 }] } },
      { kind: "cdp", method: "Input.dispatchTouchEvent", params: { type: "touchEnd", touchPoints: [] } },
      { kind: "cdp", method: "Input.insertText", params: { text: "hi" } },
    ] as never);
  });

  test("what it puts on a page is what the desktop's own preview does", () => {
    for (const kind of ["phone", "tablet"] as const) expect(deviceCalls(kind, "152")).toEqual(presentCalls(kind, { userAgent: "Chrome/152.0.0.0" }));
    expect(BROWSER_DEVICE_SIZES).toEqual(PRESETS);
  });
});

describe("the person points at a part of a page from their phone", () => {
  test("the parts come with the picture they stand in, then the words of the one chosen; the tab isn't taken", async () => {
    const s = setup(), conn = await s.phone(), { tab } = await watching(s, conn);
    const reading = { title: "Cart", url: "https://shop.example/cart", width: 1280, height: 800, parts: [{ x: 1, y: 2, width: 30, height: 40, kind: "button", name: "Pay" }] };
    s.app.cdpAnswer = (method, params) => method === "Page.getFrameTree" ? { frameTree: { frame: { id: "F", loaderId: "L" } } }
      : method === "Page.createIsolatedWorld" ? { executionContextId: 1 }
        : { result: { value: String(params?.["expression"]).includes("})(null, ") ? reading : { words: "Pay", place: "form > button" } } };
    s.app.answers.screenshot = { format: "jpeg", data: "/9j/2Q==", width: 1280, height: 800, takenAt: 1 };
    expect(await s.server.handle(conn, "browser.point", { id: tab })).toEqual({ ...reading, picture: { format: "jpeg", data: "/9j/2Q==" } });
    expect(await s.server.handle(conn, "browser.point", { id: tab, of: 0 })).toEqual({ words: "Pay", place: "form > button" });
    expect(s.service.tabs({ kind: "user" }).find((t) => t.id === tab)!.heldByUser).toBe(false);
  });
});
