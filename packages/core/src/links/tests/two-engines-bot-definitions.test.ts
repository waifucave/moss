// A bot the person makes as engine data (a record, `bot.create` on an engine's own IPC) on one of two paired computers,
// over two real daemons on two temp homes, each with its own link sidecar (the built `moss-link`) on loopback with no relay
// and no lookup, and a stand-in for the handshake service, so the pair forms a group and the main computer's lease is
// shared, as it is in a running product. Run by the link job, which builds the sidecar (`MOSS_LINK_REQUIRE_BINARY=1`);
// skipped where it isn't built, and on Windows. Self-contained: its harness is its own copy of `daemon-two-engines.test.ts`'s.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../../auth/secret-store";
import { Drivers } from "../../bots/tests/fixtures";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { startDaemon, type RunningDaemon } from "../../daemon";
import type { MainComputerOptions } from "../../lease/main";
import { HandshakeClient } from "../handshake";
import { startFakeHandshake, type FakeHandshake } from "../handshake-fake";

setDefaultTimeout(120_000);

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);

const running: RunningDaemon[] = [];
/** Handshake stand-ins a row started: stopped after the daemons that reach them have stopped. */
const services: FakeHandshake[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  for (const h of services.splice(0)) h.stop();
});

/** A raw MOSS connection: requests by id, and every notification the daemon sends. */
async function rpc(path: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  const heard: Record<string, unknown>[] = [];
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
        // A request from the daemon (its app.ping): answered as an app would, so the pair stays up past 15 s.
        if (typeof m["method"] === "string" && m["id"] !== undefined) { writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m["id"], result: {} })); continue; }
        if (typeof m["id"] === "number") { pending.get(m["id"])?.(m); pending.delete(m["id"]); } else heard.push(m);
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    heard,
    request(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
    close() { socket.end(); },
  };
}
type Conn = Awaited<ReturnType<typeof rpc>>;

const ok = async <T>(c: Conn, method: string, params?: unknown): Promise<T> => {
  const r = await c.request(method, params);
  if (r["error"] !== undefined) throw new Error(`${method}: ${JSON.stringify(r["error"])}`);
  return r["result"] as T;
};
let lastSeenText = "";
const until = async <T>(what: string, f: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}${lastSeenText === "" ? "" : ` (last: ${lastSeenText})`}`);
    await Bun.sleep(50);
  }
};

/** The lease's timings: a 12 s lease (the handshake stand-in grants 10 s at least), renewed every 4 s. */
const LEASE_TIMINGS: NonNullable<MainComputerOptions["timings"]> = {
  ttlMs: 12_000, ttlSec: 12, marginMs: 3_000, renewEveryMs: 4_000, readEveryMs: 4_000, takeoverDelayMs: 1_000, nudgeWaitMs: 1_000, reachTimeoutMs: 2_000, retryMs: 1_000,
};

/** An engine whose bots are records (engine data, as the product has them), no plugin bringing any, its sessions on
 *  `drivers`; it reaches the handshake stand-in `handshake`. */
async function engine(root: string, name: string, drivers: Drivers, handshake: FakeHandshake): Promise<{ daemon: RunningDaemon; home: string; app: Conn; terminal: Conn }> {
  const home = join(root, name);
  const user = join(root, `${name}-user`);
  mkdirSync(user, { recursive: true });
  const daemon = await startDaemon({
    home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none",
    // Loopback only, no relay, nothing published: nothing leaves the machine.
    links: {
      binary: BIN, sidecar: { relay: "disabled", n0Lookup: false, bind: "127.0.0.1:0" }, publicTime: null,
      handshake: new HandshakeClient({ baseUrl: handshake.url, clock: { now: () => Date.now() } }),
      mainComputer: { watchSleep: false, monotonic: () => performance.now(), timings: LEASE_TIMINGS }, watch: () => () => {}, self: { name, os: process.platform === "linux" ? "linux" : "macos" },
    },
    parts: {
      userHome: user,
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => drivers.factory, defaultModel: () => ({ model: "winter-test/calls" }) },
      agents: false,
    },
  });
  running.push(daemon);
  await daemon.mossParts.ready;
  const app = await rpc(daemon.socketPath);
  expect((await app.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "test-app", features: [] }))["error"]).toBeUndefined();
  // The user's own terminal (the CLI role, the harness token): the one place the four words are said.
  const terminal = await rpc(daemon.socketPath);
  expect((await terminal.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "cli", token: daemon.tokens.harness, clientName: "test-terminal", features: [] }))["error"]).toBeUndefined();
  expect((await terminal.request("events.subscribe", { areas: ["devices"] }))["error"]).toBeUndefined();
  return { daemon, home, app, terminal };
}
type Engine = Awaited<ReturnType<typeof engine>>;

const wordsHeard = (c: Conn): string[] | undefined => c.heard
  .map((m) => (m["params"] ?? m) as Record<string, unknown>).map((p) => (p["event"] ?? p) as Record<string, unknown>)
  .find((ev) => ev["type"] === "pairing_changed" && ev["step"] === "words")?.["words"] as string[] | undefined;

/** As a person pairs today (in the apps): Alpha's app begins, Beta's joins with the QR, the engine raises its own add card
 *  on Alpha with the four words. */
async function pairEngines(a: Engine, b: Engine): Promise<void> {
  const begun = await ok<{ pairingId: string; qr: string }>(a.app, "device.pair.begin", {});
  const joined = await ok<{ words: string[] }>(b.app, "device.pair.join", { code: begun.qr });
  const wa = await until("Alpha's terminal hearing the words", () => wordsHeard(a.terminal));
  const wb = await until("Beta's terminal hearing the words", () => wordsHeard(b.terminal));
  expect(wa).toEqual(wb);
  expect(joined.words).toEqual(wa);
  expect(b.daemon.mossParts.broker()!.cards().some((k) => k.change === "device-add")).toBe(false);
  {
    const broker = a.daemon.mossParts.broker()!;
    const card = await until("the add card", () => broker.cards().find((k) => JSON.stringify(k).includes(wa.join(" "))));
    expect(await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" })).toBe("accepted");
  }
  const names = async (c: Conn) => (await ok<{ devices: { name: string }[] }>(c, "device.list", {})).devices.map((d) => d.name).sort();
  await until("both listing Alpha and Beta", async () => ((await names(a.app)).join() === "Alpha,Beta" && (await names(b.app)).join() === "Alpha,Beta" ? true : undefined));
}

/** Starts engines whose bots come from records (the default), whatever the run's environment says. */
async function withRecordBots<T>(f: () => Promise<T>): Promise<T> {
  const was = process.env["MOSS_BOT_SOURCE"];
  process.env["MOSS_BOT_SOURCE"] = "records";
  try {
    return await f();
  } finally {
    if (was === undefined) delete process.env["MOSS_BOT_SOURCE"]; else process.env["MOSS_BOT_SOURCE"] = was;
  }
}

/** Whether this engine holds the main computer's lease and may act on it: it runs the bots. */
const holdsLease = (e: Engine): boolean => {
  const lease = e.daemon.mossParts.links()?.main?.lease;
  return lease !== undefined && lease.state().holder === lease.self && lease.canAct();
};

/** One engine's view, for the printouts: the bots it lists and runs, and its lease. */
function line(label: string, e: Engine): string {
  const side = e.daemon.mossParts.bots();
  const lease = e.daemon.mossParts.links()?.main?.lease;
  const st = lease?.state();
  return `${label}: bots=[${side?.bots.list().map((v) => v.id).join(",") ?? "-"}] runs=[${side?.bots.botsRunHere().join(",") ?? "-"}] scope=${lease?.scopeId() ?? "-"} holder=${st?.holder?.slice(0, 6) ?? "-"} lease=${st?.state ?? "-"} canAct=${lease?.canAct() ?? "-"}`;
}

const turnsWith = (d: Drivers, text: string) => d.made.flatMap((m) => m.driver.turns).filter((t) => [t.input, ...t.folded].some((i) => (i as { text?: string }).text === text));

/** Two engines with record bots, paired into a group whose lease one of them holds: the main, and the other. */
async function recordBotPair(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const hs = startFakeHandshake({ registrationsPerMinute: 100 });
  services.push(hs);
  const drivers = { Alpha: new Drivers(), Beta: new Drivers() };
  const [a, b] = await withRecordBots(async () => [await engine(root, "Alpha", drivers.Alpha, hs), await engine(root, "Beta", drivers.Beta, hs)] as const);
  await pairEngines(a, b);
  const look = () => `${line("Alpha", a)}; ${line("Beta", b)}`;
  const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
  await wait("the group's lease scope on both", () => ([a, b].every((e) => e.daemon.mossParts.links()!.registry.group() !== undefined && e.daemon.mossParts.links()!.main!.lease.hasScope()) ? true : undefined), 90_000);
  await wait("exactly one engine holding the lease", () => ([a, b].filter(holdsLease).length === 1 ? true : undefined), 90_000);
  console.log(`[record bots] formed: ${look()}`);
  const aMain = holdsLease(a);
  return {
    engines: [a, b] as const, look, wait,
    main: aMain ? a : b, other: aMain ? b : a,
    mainDrivers: aMain ? drivers.Alpha : drivers.Beta, otherDrivers: aMain ? drivers.Beta : drivers.Alpha,
  };
}

/** The person's message to a bot's conversation through an engine's own IPC, sent again until it is taken (the error the
 *  last try got is printed by the wait that runs out). */
async function sendThrough(e: Engine, session: string, text: string, id: string, look: () => string): Promise<void> {
  let lastSend = "";
  await until("the message sent through the engine's own IPC", async () => {
    lastSeenText = `${look()}; last send: ${lastSend}`;
    const r = await e.app.request("session.send", { id: session, message: { text, clientMessageId: id } });
    if (r["error"] !== undefined) { lastSend = JSON.stringify(r["error"]); return undefined; }
    return r["result"] as { seq: number };
  }, 60_000);
}

describe.skipIf(!built || process.platform === "win32")("a bot made as engine data on one of two paired environments", () => {
  test("a bot the person makes on the environment that is not the main takes their message: its turn runs on the main environment", async () => {
    const p = await recordBotPair("moss-defs-made-other-");
    try {
      const made = await ok<{ bot: { id: string; mainSession: string } }>(p.other.app, "bot.create", { name: "Made on the other", instructions: "You were made on the other computer." });
      console.log(`[made on the other] ${made.bot.id}: ${p.look()}`);
      await sendThrough(p.other, made.bot.mainSession, "hello to the bot made on the other", "m-defs-other-1", p.look);
      await p.wait("the main environment's turn for it", () => (turnsWith(p.mainDrivers, "hello to the bot made on the other").length === 1 ? true : undefined), 60_000);
      console.log(`[made on the other] after the turn: ${p.look()}`);
      expect(turnsWith(p.otherDrivers, "hello to the bot made on the other")).toHaveLength(0);
    } finally {
      for (const e of p.engines) { e.app.close(); e.terminal.close(); }
    }
  }, 300_000);

  test("a bot the person makes on the main environment is listed on the other environment, and a message sent from there runs its turn on the main", async () => {
    const p = await recordBotPair("moss-defs-made-main-");
    try {
      const made = await ok<{ bot: { id: string; mainSession: string } }>(p.main.app, "bot.create", { name: "Made on the main", instructions: "You were made on the main computer." });
      console.log(`[made on the main] ${made.bot.id}: ${p.look()}`);
      // Listed on the other computer, through its own IPC.
      await p.wait("the bot listed on the other environment", async () => ((await ok<{ bots: { id: string }[] }>(p.other.app, "bot.list", {})).bots.some((x) => x.id === made.bot.id) ? true : undefined), 60_000);
      await sendThrough(p.other, made.bot.mainSession, "hello from the other environment", "m-defs-main-1", p.look);
      await p.wait("the main environment's turn for it", () => (turnsWith(p.mainDrivers, "hello from the other environment").length === 1 ? true : undefined), 60_000);
      console.log(`[made on the main] after the turn: ${p.look()}`);
      expect(turnsWith(p.otherDrivers, "hello from the other environment")).toHaveLength(0);
    } finally {
      for (const e of p.engines) { e.app.close(); e.terminal.close(); }
    }
  }, 300_000);
});
