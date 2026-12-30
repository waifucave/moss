// Watching a computer's browser from another of the person's devices (`browser.watchable`, `browser.stream`, and the
// app's chunks `browser.stream.data`): a paired phone through the real MOSS server's link hello and its allow list, another
// computer through `peer.call`, the app's encoded chunks from the pages' owner only, and the daemon's own browser
// (`startBrowser`) taking its link the way `daemon-parts.ts` gives it. The wire is in memory: no network, no browser.
import { afterEach, describe, expect, test } from "bun:test";
import { BROWSER_METHODS, ERR, MOSS_ERR, MOSS_PROTOCOL_VERSION, type Caller } from "@waifucave/moss-protocol";
import type { LinkView } from "@waifucave/moss-protocol";
import { MossTokens } from "../../src/auth/moss-tokens";
import { SessionProcesses } from "../../src/auth/moss-caller";
import type { Link, LinkPriority, LinkStream, LinkTransport } from "../../src/contracts/link-transport";
import { createMossServer, laneMethodHandlers, type MossConn } from "../../src/ipc/moss";
import { peerCall, type PeerCallDeps } from "../../src/links/peer-call";
import {
  BrowserService, browserStreamDataHandlers, browserViewerHandlers, decodeStreamFrame, startBrowser, STREAM_LINK_LABEL, type StreamChunk,
} from "../../src/browser";
import { FakeApp } from "./fakes";

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const PHONE = "p".repeat(32);
const LAPTOP = "l".repeat(32);

/** A viewer's end of the link stream: what the sender wrote, decoded. */
class ViewerStream implements LinkStream {
  readonly written: StreamChunk[] = [];
  ended = false;
  aborted: string | undefined;
  constructor(readonly id: string, readonly label: string, readonly priority: LinkPriority, readonly meta: unknown) {}
  write(chunk: Uint8Array): Promise<void> {
    this.written.push(decodeStreamFrame(chunk));
    return Promise.resolve();
  }
  end(): void { this.ended = true; }
  abort(reason?: string): void { this.aborted = reason ?? "aborted"; }
  onData(): () => void { return () => {}; }
  onEnd(): () => void { return () => {}; }
  kinds(): string[] { return this.written.map((c) => (c.kind === "frame" ? (c.key ? "key" : "delta") : c.kind)); }
}

/** The link transport as the service sees it: a stream opened to a device is a `ViewerStream`. */
class Wire implements Pick<LinkTransport, "connect" | "watch"> {
  readonly streams: ViewerStream[] = [];
  readonly connected: string[] = [];
  path: "lan" | "direct" | "relay" | undefined;
  async connect(peer: string): Promise<Link> {
    this.connected.push(peer);
    return {
      peer,
      view: () => ({ peer, up: true, ...(this.path !== undefined ? { path: this.path } : {}) }) as LinkView,
      request: async () => undefined as never,
      notify: () => {},
      openStream: (label: string, priority: LinkPriority, meta?: unknown) => {
        const s = new ViewerStream(`ls_${this.streams.length + 1}`, label, priority, meta);
        this.streams.push(s);
        return s;
      },
    };
  }
  watch(): () => void { return () => {}; }
}

const wireConfig = { kind: "config" as const, codec: "h264" as const, width: 1280, height: 800, codecString: "avc1.42E028" };
const wireFrame = (key: boolean, ts: number, bytes = [1, 2, 3, 4]) => ({ kind: "frame" as const, key, timestamp: ts, data: Buffer.from(bytes).toString("base64") });

const PAGES_OWNER = 7;
const appConn = (connId: number, role = "app") => ({ connId, role }) as unknown as MossConn;

let disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
});

function setup() {
  const app = new FakeApp();
  const wire = new Wire();
  let n = 0;
  const service = new BrowserService({ computer: "Studio", app: () => app, newId: () => `tab_${++n}`, streams: { transport: wire },
    shrinkPicture: async (bytes) => ({ width: 640, height: 400, data: Buffer.from(bytes).toString("base64") }) });
  disposers.push(() => service.dispose());
  const dataHandlers = browserStreamDataHandlers(() => service, (c) => c.connId === PAGES_OWNER);
  const tokens = new MossTokens({ appToken: "a".repeat(43), verifyCli: async () => false });
  const server = createMossServer({
    tokens, processes: new SessionProcesses(), serverVersion: "test", deviceId: "d".repeat(32),
    handlers: { ...laneMethodHandlers(browserViewerHandlers({ service })), ...dataHandlers },
  });
  disposers.push(() => server.dispose());
  let connId = 0;
  const phone = async (device = PHONE): Promise<MossConn> => {
    const hello = { protocolVersion: MOSS_PROTOCOL_VERSION, role: "remote", device, clientName: "iPhone", token: tokens.mint({ role: "remote", device }) };
    return (await server.linkHello(++connId, hello, { device, role: "remote" }, () => {})).conn;
  };
  /** What another computer's `peer.call` does here: the door's own checks, then this server's `dispatch`. */
  const peerDeps: PeerCallDeps = {
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: (method, params, caller, role) => server.dispatch(method, params, { caller, role }),
  };
  const fromPeer = (method: string, params: unknown, as: Caller, from = LAPTOP) => peerCall(peerDeps, { method, params, as, role: "remote" }, from);
  const stream = (): string => {
    const c = app.commands.find((x) => x.command.kind === "stream" && x.command.on);
    return (c!.command as { stream: string }).stream;
  };
  const feed = (chunk: unknown, conn = appConn(PAGES_OWNER)) => dataHandlers["browser.stream.data"](conn, { stream: stream(), chunk });
  return { app, wire, service, server, phone, fromPeer, stream, feed, dataHandlers, tokens };
}

type Setup = ReturnType<typeof setup>;
async function threeTabs(s: Setup): Promise<string[]> {
  const out: string[] = [];
  for (const owner of [{ kind: "bot" as const, bot: "alpha" }, { kind: "session" as const, session: "s_code" }, { kind: "user" as const }]) {
    out.push((await s.service.open({ kind: "user" }, { owner, url: "https://example.com/" })).id);
  }
  return out;
}

describe("a phone watches a tab of the environment it is linked to", () => {
  test("it lists every tab it may watch: a bot's, a coding session's and its own, read-only", async () => {
    const s = setup();
    const ids = await threeTabs(s);
    const conn = await s.phone();
    const out = (await s.server.handle(conn, "browser.watchable", {})) as { tabs: { id: string; owner: { kind: string } }[] };
    expect(out.tabs.map((t) => t.id).sort()).toEqual([...ids].sort());
    expect(out.tabs.map((t) => t.owner.kind).sort()).toEqual(["bot", "session", "user"]);
    // The call changed nothing: the same three tabs are there, none held or moved.
    expect(s.service.tabs({ kind: "user" })).toHaveLength(3);
  });

  test("it asks for a stream, gets the link stream's id, and the app's chunks arrive on its link stream in order", async () => {
    const s = setup();
    const [botTab] = await threeTabs(s);
    const conn = await s.phone();
    const answer = (await s.server.handle(conn, "browser.stream", { id: botTab, on: true, codecs: ["h264"] })) as { stream: string; window?: number };
    expect(answer.stream).toBeTruthy();
    // An older receiver's call: no window asked, none answered, none in the link stream's meta.
    expect(answer.window).toBeUndefined();
    expect(s.wire.connected).toEqual([PHONE]);
    const link = s.wire.streams[0]!;
    expect(link.label).toBe(STREAM_LINK_LABEL);
    expect(link.meta).toEqual({ v: 1, stream: answer.stream, tab: botTab, computer: "Studio", acks: true });
    await s.feed(wireConfig);
    await s.feed(wireFrame(true, 0, [0, 0, 0, 1, 0x67]));
    await s.feed(wireFrame(false, 33_333, [9, 9]));
    await flush();
    expect(link.kinds()).toEqual(["config", "key", "delta"]);
    expect(link.written[1]).toMatchObject({ kind: "frame", key: true, timestamp: 0, data: new Uint8Array([0, 0, 0, 1, 0x67]) });
    expect(link.written[2]).toMatchObject({ kind: "frame", key: false, timestamp: 33_333, data: new Uint8Array([9, 9]) });
    // Stopping: the viewer is told, and the app's encoder stops.
    expect(await s.server.handle(conn, "browser.stream", { id: botTab, on: false })).toEqual({});
    expect(link.kinds().at(-1)).toBe("ended");
    expect(s.app.commands.at(-1)!.command).toMatchObject({ kind: "stream", on: false });
  });

  test("it watches a tab as pictures: the newest one, not the same one again, and no stream is started or link dialled for it", async () => {
    const s = setup();
    const [botTab] = await threeTabs(s);
    const conn = await s.phone();
    s.app.answers.screenshot = { format: "png", width: 1280, height: 800, data: Buffer.from("one").toString("base64") };
    const look = (after?: number) => s.server.handle(conn, "browser.picture", { id: botTab, ...(after === undefined ? {} : { after }) });
    const image = { number: 1, width: 640, height: 400, data: Buffer.from("one").toString("base64") };
    expect(await look()).toEqual({ image });
    // (It answers at once: a phone that has the newest is told so, not kept waiting.)
    expect(await look(1)).toEqual({});
    expect(await look()).toEqual({ image });
    expect([s.app.commands.filter((c) => c.command.kind === "screenshot").length, s.app.commands.filter((c) => c.command.kind === "stream").length, s.wire.connected]).toEqual([1, 0, []]);
  });

  test("who may not watch a tab's stream gets no picture of it either, in the same words", async () => {
    const s = setup();
    const [botTab, sessionTab, ownTab] = await threeTabs(s);
    const as: Caller = { kind: "session", sessionId: "s_other", sessionKind: "coding" };
    const words = async (work: Promise<unknown>) => work.then(() => "let through", (e: Error & { code?: unknown }) => `${String(e.code)} ${e.message}`);
    for (const id of [botTab, sessionTab, ownTab, "tab_9"]) {
      const streamed = await words(s.fromPeer("browser.stream", { id, on: true }, as));
      expect([id, streamed === "let through", await words(s.fromPeer("browser.picture", { id }, as))]).toEqual([id, false, streamed]);
    }
    expect(s.app.commands.filter((c) => c.command.kind !== "close")).toEqual([]);
    // The person at another of their environments may do both.
    s.app.answers.screenshot = { format: "png", width: 1280, height: 800, data: "AAAA" };
    expect((await s.fromPeer("browser.picture", { id: botTab }, { kind: "user", client: "app" })).result).toMatchObject({ image: { number: 1 } });
  });

  test("a tab that isn't there is not found, and the video chunks are not a phone's call", async () => {
    const s = setup();
    const conn = await s.phone();
    await expect(s.server.handle(conn, "browser.stream", { id: "tab_9", on: true })).rejects.toMatchObject({ code: ERR.NOT_FOUND });
    await expect(s.server.handle(conn, "browser.stream.data", { stream: "x", chunk: wireConfig })).rejects.toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
  });

  test("it asks for a larger window, and gets it (at most 8) in the answer and in the link stream's meta", async () => {
    const s = setup();
    const [botTab, sessionTab] = await threeTabs(s);
    const conn = await s.phone();
    const six = (await s.server.handle(conn, "browser.stream", { id: botTab, on: true, window: 6 })) as { stream: string; window: number };
    expect(six.window).toBe(6);
    expect(s.wire.streams[0]!.meta).toEqual({ v: 1, stream: six.stream, tab: botTab, computer: "Studio", acks: true, window: 6 });
    const big = (await s.server.handle(conn, "browser.stream", { id: sessionTab, on: true, window: 50 })) as { window: number };
    expect(big.window).toBe(8);
  });
});

describe("a phone on a relayed link", () => {
  test("is told it gets stills: relayed and mode in the answer and in the link stream's meta; the app is asked for scaled jpeg", async () => {
    const s = setup();
    s.wire.path = "relay";
    const [botTab] = await threeTabs(s);
    const conn = await s.phone();
    const answer = (await s.server.handle(conn, "browser.stream", { id: botTab, on: true, codecs: ["h264"] })) as Record<string, unknown>;
    expect(answer).toEqual({ stream: answer.stream, relayed: true, mode: "stills" });
    expect(s.wire.streams[0]!.meta).toMatchObject({ relayed: true, mode: "stills" });
    expect(s.app.commands.find((x) => x.command.kind === "stream" && x.command.on)!.command).toMatchObject({ codecs: ["jpeg"], maxWidth: 960 });
    expect(BROWSER_METHODS.browserStream.result.safeParse(answer).success).toBe(true);
  });
});

describe("another of the person's environments watches through peer.call", () => {
  test("the person at the other environment lists all the tabs and streams one to their own device", async () => {
    const s = setup();
    const [botTab] = await threeTabs(s);
    const user: Caller = { kind: "user", client: "app" };
    const listed = (await s.fromPeer("browser.watchable", {}, user)).result as { tabs: { id: string }[] };
    expect(listed.tabs).toHaveLength(3);
    const started = (await s.fromPeer("browser.stream", { id: botTab, on: true, window: 4 }, user)).result as { stream: string; window: number };
    expect(started.window).toBe(4);
    // The stream goes to the device the link authenticated, never one the call names.
    expect(s.wire.connected).toEqual([LAPTOP]);
    await s.feed(wireConfig);
    await s.feed(wireFrame(true, 0));
    await flush();
    expect(s.wire.streams[0]!.kinds()).toEqual(["config", "key"]);
  });

  test("a session of the other environment sees only its own tabs, as for every other call of a peer", async () => {
    const s = setup();
    await threeTabs(s);
    const session: Caller = { kind: "session", sessionId: "s_remote", sessionKind: "coding" };
    const listed = (await s.fromPeer("browser.watchable", {}, session)).result as { tabs: unknown[] };
    expect(listed.tabs).toEqual([]);
  });

  test("the chunks of the app are not a peer's call", async () => {
    const s = setup();
    await expect(s.fromPeer("browser.stream.data", { stream: "x", chunk: wireConfig }, { kind: "user", client: "app" })).rejects.toMatchObject({ code: "refused" });
  });
});

describe("the app's chunks, from the connection that runs the pages only", () => {
  async function watching() {
    const s = setup();
    const [botTab] = await threeTabs(s);
    await s.fromPeer("browser.stream", { id: botTab, on: true }, { kind: "user", client: "app" });
    return s;
  }

  test("the pages' owner's chunks reach the viewer's link stream", async () => {
    const s = await watching();
    expect(await s.feed(wireConfig)).toEqual({ ok: true });
    expect(await s.feed(wireFrame(true, 0))).toEqual({ ok: true });
    await flush();
    expect(s.wire.streams[0]!.kinds()).toEqual(["config", "key"]);
  });

  test("another connection's chunks are refused, whether an app, another program's window, or not an app at all; the viewer gets nothing", async () => {
    const s = await watching();
    await s.feed(wireConfig);
    await flush();
    const seen = s.wire.streams[0]!.written.length;
    for (const conn of [appConn(8), appConn(PAGES_OWNER, "remote"), appConn(PAGES_OWNER, "layer"), appConn(PAGES_OWNER, "cli")]) {
      await expect(s.feed(wireFrame(true, 0), conn)).rejects.toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    }
    await flush();
    expect(s.wire.streams[0]!.written).toHaveLength(seen);
  });

  test("a chunk for a stream the engine doesn't know is dropped, a broken one is refused, an end ends the viewer's stream", async () => {
    const s = await watching();
    expect(await s.dataHandlers["browser.stream.data"](appConn(PAGES_OWNER), { stream: "frames-not-a-viewers", chunk: wireFrame(true, 0) })).toEqual({ ok: true });
    await expect(s.feed({ kind: "frame", key: true, timestamp: 0, data: "not base64!" })).rejects.toMatchObject({ code: ERR.INVALID_PARAMS });
    await expect(s.feed({ kind: "config", codec: "h264", width: 16384, height: 16384, codecString: "avc1" })).rejects.toMatchObject({ code: ERR.INVALID_PARAMS });
    await expect(s.feed({ kind: "something-else" })).rejects.toMatchObject({ code: ERR.INVALID_PARAMS });
    await s.feed(wireConfig);
    await s.feed({ kind: "ended", reason: "failed", message: "the encoder failed" });
    await flush();
    expect(s.wire.streams[0]!.written.at(-1)).toEqual({ kind: "ended", reason: "failed", message: "the encoder failed" });
    expect(s.wire.streams[0]!.ended).toBe(true);
  });

  test("the schema holds what the handler decodes: the same three kinds", () => {
    for (const chunk of [wireConfig, wireFrame(true, 1), { kind: "ended", reason: "stopped" }]) {
      expect(BROWSER_METHODS.browserStreamData.params.safeParse({ stream: "bs_1", chunk }).success).toBe(true);
    }
  });
});

describe("the daemon's browser takes its link the way the daemon gives it", () => {
  test("started without a link it streams nothing; given the link transport it streams, once, and a revoked device's stream goes", async () => {
    const app = new FakeApp();
    const browser = startBrowser({ computer: "Studio", home: "/unused", headless: false, app: () => app });
    disposers.push(() => void browser.shutdown());
    const tab = await browser.service.open({ kind: "user" }, { owner: { kind: "bot", bot: "alpha" }, url: "https://example.com/" });
    await expect(browser.service.stream({ kind: "user" }, tab.id, { on: true }, PHONE)).rejects.toMatchObject({ code: "no_computer" });
    const wire = new Wire();
    const watchers = new Set<(c: { type: "revoked"; id: string }) => void>();
    const devices = { watch: (fn: (c: { type: "revoked"; id: string }) => void) => { watchers.add(fn); return () => void watchers.delete(fn); } };
    expect(browser.service.serveStreams({ transport: wire, devices: devices as never })).toBe(true);
    expect(browser.service.serveStreams({ transport: new Wire() })).toBe(false);
    const started = await browser.service.stream({ kind: "user" }, tab.id, { on: true, window: 3 }, PHONE);
    expect(started).toMatchObject({ window: 3 });
    expect(wire.streams).toHaveLength(1);
    for (const fn of watchers) fn({ type: "revoked", id: PHONE });
    expect(wire.streams[0]!.aborted).toBeDefined();
  });
});
