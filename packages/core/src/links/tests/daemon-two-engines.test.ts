// Lane XC, step 4's host-level proof: two real daemons on two temp homes, each with its own link sidecar (the built
// `moss-link`) on loopback with no relay and no lookup, pair as a person does in the apps (A's QR, B's join, the engine's
// own add card on Alpha with the four words) and then A reads a file on B's disk through the tree. Run by
// the link job, which builds the sidecar (`MOSS_LINK_REQUIRE_BINARY=1`); skipped where it isn't built, and on Windows.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, type WritableSocket } from "@waifucave/moss-protocol";
import { verifyAccountToken } from "@waifucave/moss-service-shared/account-token";
import { startSignInStub } from "@waifucave/moss-test-harness/signin-stub";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../../auth/secret-store";
import { ALPHA_FOLDER, Drivers, pluginFromFolder } from "../../bots/tests/fixtures";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { isContractError } from "../../contracts/common";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { Secret } from "../../contracts/secret-store";
import type { DeliveredInput } from "../../contracts/session-host";
import { startDaemon, type RunningDaemon } from "../../daemon";
import { AccountClient } from "../../identity/account";
import { startFakeAccountService } from "../../identity/account-fake";
import { DeviceKey } from "../../identity/device-key";
import type { MainComputerOptions } from "../../lease/main";
import { KeychainValues, memoryVault, MossSecretStore } from "../../secrets/moss-secret-store";
import { HANDSHAKE_AUDIENCE, HandshakeClient } from "../handshake";
import { boundLinkPort } from "../link-port";
import { startFakeHandshake, type FakeHandshake } from "../handshake-fake";
import { harnessReady, startHandshake, type HandshakeHarness } from "../../../../../services/handshake/test/node/harness";
import { routineFilePath } from "../../routines/engine";
import { MemoryRendezvous } from "../pairing";

setDefaultTimeout(120_000);

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);

const running: RunningDaemon[] = [];
/** Handshake stand-ins a row started: stopped after the daemons that reach them have stopped. */
const services: FakeHandshake[] = [];
/** Other stand-ins (the sign-in and account services, account clients): stopped after the daemons too. */
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  for (const h of services.splice(0)) h.stop();
  for (const s of stops.splice(0).reverse()) await s();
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
const lastSeen = () => lastSeenText;
const until = async <T>(what: string, f: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}${lastSeen() === "" ? "" : ` (last: ${lastSeen()})`}`);
    await Bun.sleep(50);
  }
};

/** The port a running engine's link is on, so the engine started again on the same home comes back where its peer last reached it. The first
 *  start takes any port and keeps it from then on: one looked up free beforehand could be taken by the time the link asks for it. */
function linkPortOf(e: { daemon: RunningDaemon }): number {
  const port = boundLinkPort(e.daemon.mossParts.links()?.localAddresses().direct ?? []);
  if (port === undefined) throw new Error("the engine's link has no bound loopback address");
  return port;
}

/** An engine's contract secrets (its device key among them) kept in memory, as a test daemon's are, but across a restart:
 *  the same store is handed to the engine started again on that home, so it comes back as the same paired device. */
function keptSecrets(home: string): MossSecretStore {
  return new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
}

/** `bot`: the engine also holds Alpha (the bots' plugin source), its sessions run on these drivers. `handshake`: the engine
 *  reaches this stand-in for the handshake service, so the pair forms a group and the main computer's lease is shared, as it is
 *  in a running product; without it (the other rows) no lease is shared and each engine holds its own. `more`: the lease's
 *  timings (shorter, so a row's waits stay short), and the person's account (its client over the engine's own secrets, and
 *  the handshake client that checks its tokens). */
async function engine(root: string, name: string, port = 0, contractSecrets?: MossSecretStore, bot?: Drivers, handshake?: FakeHandshake, more: EngineMore = {}): Promise<{ daemon: RunningDaemon; home: string; user: string; app: Conn; terminal: Conn }> {
  const home = join(root, name);
  const user = join(root, `${name}-user`);
  mkdirSync(user, { recursive: true });
  const daemon = await startDaemon({
    home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none",
    ...(contractSecrets === undefined ? {} : { contractSecrets }),
    // Loopback only, no relay, nothing published: nothing leaves the machine.
    links: {
      binary: BIN, sidecar: { relay: "disabled", n0Lookup: false, bind: `127.0.0.1:${port}` }, publicTime: null,
      handshake: more.handshakeClient ?? (handshake === undefined ? null : new HandshakeClient({ baseUrl: handshake.url, clock: { now: () => Date.now() } })),
      ...(more.account === undefined ? {} : { account: more.account }),
      mainComputer: { watchSleep: false, monotonic: () => performance.now(), ...(more.timings === undefined ? {} : { timings: more.timings }) }, watch: () => () => {}, self: { name, os: process.platform === "linux" ? "linux" : "macos" },
    },
    parts: {
      userHome: user,
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: bot === undefined ? [] : (await pluginFromFolder(ALPHA_FOLDER, { bundled: true })).inputs }), drivers: () => (bot ?? new Drivers()).factory, defaultModel: () => ({ model: "winter-test/calls" }) },
      ...(more.agents === true ? {} : { agents: false as const }),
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
  return { daemon, home, user, app, terminal };
}

const wordsHeard = (c: Conn): string[] | undefined => c.heard
  .map((m) => (m["params"] ?? m) as Record<string, unknown>).map((p) => (p["event"] ?? p) as Record<string, unknown>)
  .find((ev) => ev["type"] === "pairing_changed" && ev["step"] === "words")?.["words"] as string[] | undefined;

type Engine = Awaited<ReturnType<typeof engine>>;

/** As a person pairs today (in the apps): Alpha's app begins, Beta's joins with the QR, the engine raises its own add card
 *  on Alpha with the four words. The terminals only listen: the same four words on both. */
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

interface EngineMore {
  /** With the part that places sessions, which carries a person's call to another environment too. */
  agents?: true;
  timings?: MainComputerOptions["timings"];
  handshakeClient?: HandshakeClient;
  account?: { account: AccountClient; rendezvous: MemoryRendezvous };
}

/** The lease rows' timings: a 12 s lease (the handshake stand-in grants 10 s at least), renewed every 4 s and acted on until
 *  3 s before it ends, so an outage outlasts a record within a short row. */
const LEASE_TIMINGS: NonNullable<MainComputerOptions["timings"]> = {
  ttlMs: 12_000, ttlSec: 12, marginMs: 3_000, renewEveryMs: 4_000, readEveryMs: 4_000, takeoverDelayMs: 1_000, nudgeWaitMs: 1_000, reachTimeoutMs: 2_000, retryMs: 1_000,
};

/** The sign-in and account services' stand-ins and a handshake stand-in that knows the account's tokens, as in
 *  `account-directory.test.ts`; everything is stopped after the daemons. `client` makes the account client of an engine
 *  over that engine's own secrets (its device key), signed in or not yet, with the handshake client that checks its tokens. */
async function accountStack() {
  const auth = startSignInStub();
  stops.push(() => auth.stop());
  const service = startFakeAccountService({ authUrl: auth.url, anonKey: auth.anonKey });
  stops.push(() => service.stop());
  const email = "someone@example.invalid";
  const password = "correct horse";
  auth.addUser({ email, password });
  const tokens = new Map<string, { sub: string; dev: string }>();
  const hs = startFakeHandshake({ registrationsPerMinute: 100, accountOf: (t) => tokens.get(t) });
  services.push(hs);
  // The handshake's token check runs before each request reaches the stand-in.
  const checking = async (req: Request): Promise<Response> => {
    const h = req.headers.get("authorization") ?? "";
    if (h.startsWith("Bearer ") && !tokens.has(h.slice(7))) {
      const who = await verifyAccountToken(h.slice(7), { issuer: service.issuer, audience: HANDSHAKE_AUDIENCE, jwks: service.jwks }).catch(() => null);
      if (who) tokens.set(h.slice(7), { sub: who.account, dev: who.device });
    }
    return fetch(req);
  };
  const signIn = (account: AccountClient) => account.signInWithPassword(email, new Secret(password));
  const client = async (store: MossSecretStore, signedIn: boolean): Promise<{ account: AccountClient; more: EngineMore }> => {
    const device = await DeviceKey.loadOrCreate(store);
    const account = new AccountClient({ config: { authUrl: auth.url, anonKey: auth.anonKey, serviceUrl: service.url }, store, device, clock: { now: () => Date.now() } });
    stops.push(() => account.close());
    if (signedIn) await signIn(account);
    return {
      account,
      more: {
        timings: LEASE_TIMINGS,
        handshakeClient: new HandshakeClient({ baseUrl: hs.url, clock: { now: () => Date.now() }, fetch: checking }),
        // Short codes' slots in memory: these rows pair by the QR, and the stand-in serves no rendezvous.
        account: { account, rendezvous: new MemoryRendezvous() },
      },
    };
  };
  return { hs, client, signIn };
}

/** Starts engines that hold Alpha (the bots come from plugins, as the bot side's own rows have them). */
async function withPluginBots<T>(f: () => Promise<T>): Promise<T> {
  const was = process.env["MOSS_BOT_SOURCE"];
  process.env["MOSS_BOT_SOURCE"] = "plugins";
  try {
    return await f();
  } finally {
    if (was === undefined) delete process.env["MOSS_BOT_SOURCE"]; else process.env["MOSS_BOT_SOURCE"] = was;
  }
}

type BotSide = NonNullable<ReturnType<RunningDaemon["mossParts"]["bots"]>>;

/** One engine's view of the main computer, for the rows' printouts: the bots it runs, its lease scope, holder, state,
 *  whether it may act, whether the service answered its last request, the record's end, its links, and its group. */
function leaseLine(label: string, e: Engine, side: BotSide): string {
  const l = e.daemon.mossParts.links();
  const lease = l?.main?.lease;
  const st = lease?.state();
  const k = lease?.known();
  const ups = l === undefined ? "-" : l.transport.links().map((x) => `${l.registry.get(x.peer)?.name ?? x.peer.slice(0, 6)}:${x.up ? "up" : "down"}`).join(",");
  const left = k?.expiresAt === null || k?.expiresAt === undefined ? "-" : `${Math.round((k.expiresAt - Date.now()) / 1000)}s`;
  return `${label}: bots=[${side.bots.botsRunHere().join(",")}] scope=${lease?.scopeId() ?? "-"} hasScope=${lease?.hasScope() ?? "-"} main=${st?.main?.slice(0, 6) ?? "-"} holder=${st?.holder?.slice(0, 6) ?? "-"} known=${k?.holder?.slice(0, 6) ?? "-"}@${k?.epoch ?? "-"} left=${left} lease=${st?.state ?? "-"} canAct=${lease?.canAct() ?? "-"} reachable=${lease?.reachable ?? "-"} unknownMembers=${lease?.unknownMembers() ?? "-"} links=[${ups}] group=${l?.registry.group() === undefined ? "none" : "yes"}`;
}

const runsAlpha = (side: BotSide): boolean => side.bots.botsRunHere().includes("alpha");

/** For `ms`, every 250 ms: exactly one of the two engines runs the bot. Throws at the first moment it isn't, with both
 *  engines' views. */
async function exactlyOneThroughout(ms: number, look: () => string, sides: [BotSide, BotSide]): Promise<void> {
  const end = Date.now() + ms;
  let printed = 0;
  while (Date.now() < end) {
    const n = sides.filter(runsAlpha).length;
    if (n !== 1) throw new Error(`${n} engines run the bot, ${Math.round((end - Date.now()) / 1000)} s before the window's end (${look()})`);
    if (Date.now() - printed > 10_000) {
      printed = Date.now();
      console.log(`[exactly one] ${look()}`);
    }
    await Bun.sleep(250);
  }
}

/** The two rows whose arrangement is still open: wait up to `settleMs` for exactly one engine to run the bot, then watch
 *  `holdMs`. Returns whether both engines ran the bot at any sample (settle end included); never fails for that. It
 *  throws only when the bot is lost: not known on both engines, or run by none when the window ends. A sample with none
 *  running mid-window is only counted. Prints one outcome line. */
async function observeOpenCase(tag: string, look: () => string, sides: [BotSide, BotSide], settleMs: number, holdMs: number): Promise<"occurred" | "did not occur"> {
  const count = () => sides.filter(runsAlpha).length;
  const settleEnd = Date.now() + settleMs;
  while (count() !== 1 && Date.now() < settleEnd) await Bun.sleep(250);
  let both = count() === 2;
  let none = 0;
  if (!both) {
    const end = Date.now() + holdMs;
    let printed = 0;
    while (Date.now() < end) {
      const n = count();
      if (n === 2) { both = true; break; }
      if (n === 0) none++;
      if (Date.now() - printed > 10_000) {
        printed = Date.now();
        console.log(`[${tag}] observing: ${look()}`);
      }
      await Bun.sleep(250);
    }
  }
  if (!sides.every((x) => x.bots.has("alpha"))) throw new Error(`the bot is no longer known on both engines (${look()})`);
  if (count() === 0) throw new Error(`no engine runs the bot when the window ends (${look()})`);
  const outcome = both ? "occurred" : "did not occur";
  console.log(both
    ? `[${tag}] case (c) occurred: two environments both ran the bot (${look()})`
    : `[${tag}] case (c) did not occur this run (none-running samples: ${none}; ${look()})`);
  return outcome;
}

/** The bot's provider card on this engine, answered yes as the person does on it (the sealed frame's click), as the add
 *  card is in `pairEngines`: the Alpha fixture's model comes from its plugin, so its first turn asks once whether the bot
 *  may use that provider (bots/provider-consent.ts), and the yes is kept for its next turns. How many it answered. */
async function answerProviderCards(e: Engine): Promise<number> {
  const broker = e.daemon.mossParts.broker();
  if (broker === undefined) return 0;
  let n = 0;
  for (const card of broker.cards().filter((k) => JSON.stringify(k).includes("Let this bot use a provider its plugin chose?"))) {
    const frame = broker.frameChannel(card.id);
    if (frame === undefined) continue;
    if (await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: Date.now() } }, { role: "app" }) === "accepted") n++;
  }
  return n;
}

/** The turns a session's drivers ran whose input, or an input folded into it, is `text`. */
const turnsWith = (d: Drivers, text: string) => d.made.flatMap((m) => m.driver.turns).filter((t) => [t.input, ...t.folded].some((i) => (i as { text?: string }).text === text));

describe.skipIf(!built || process.platform === "win32")("two engines over the real link sidecar (lane XC)", () => {
  test("they pair through the product's own path on loopback, and one reads a file on the other's disk through the tree", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-xc-link-")));
    const a = await engine(root, "Alpha");
    const b = await engine(root, "Beta");
    try {
      await pairEngines(a, b);
      // A file only Beta's disk holds, read from Alpha through the tree.
      writeFileSync(join(b.user, "kept-on-beta.md"), "PROBE-ON-BETA");
      let last = "";
      const data = await until("Alpha reading Beta's file", async () => {
        // Through Alpha's own node (the tree's methods are a peer's and a plugin layer's, never the user's socket's): it
        // goes over the link to Beta, whose holder reads its own disk.
        try {
          return await a.daemon.mossParts.node()!.tree.read("home/Beta/kept-on-beta.md", { as: { kind: "core" }, encoding: "utf8" });
        } catch (e) { last = String(e); lastSeenText = last; return undefined; }
      });
      expect(JSON.stringify(data)).toContain("PROBE-ON-BETA");
      void last;
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  });

  test("the person's message to a bot whose conversation runs on the other engine arrives there once, and the engine they sent it through starts no turn for it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-m12-door-")));
    // The bots come from plugins here, as the bot side's own rows have them (the engines read the source as they start, and
    // the bot side is made before `engine()` returns).
    const was = process.env["MOSS_BOT_SOURCE"];
    process.env["MOSS_BOT_SOURCE"] = "plugins";
    // The handshake service's stand-in: the pair forms a group and the lease is shared, as it is in a running product.
    const hs = startFakeHandshake({ registrationsPerMinute: 100 });
    services.push(hs);
    const driversA = new Drivers();
    const driversB = new Drivers();
    let a: Engine | undefined;
    let b: Engine | undefined;
    try {
      try {
        a = await engine(root, "Alpha", 0, undefined, driversA, hs);
        b = await engine(root, "Beta", 0, undefined, driversB, hs);
      } finally {
        if (was === undefined) delete process.env["MOSS_BOT_SOURCE"]; else process.env["MOSS_BOT_SOURCE"] = was;
      }
      await pairEngines(a, b);
      const sideA = await until("Alpha's bot side", () => a!.daemon.mossParts.bots());
      const sideB = await until("Beta's bot side", () => b!.daemon.mossParts.bots());
      // What each engine believes now, printed by every wait below that runs out.
      let lastSend = "";
      const look = (): string => {
        const one = (label: string, e: Engine, side: typeof sideA) => {
          const l = e.daemon.mossParts.links();
          const lease = l?.main?.lease.state();
          const group = l?.registry.group();
          return `${label}: bots=[${side.bots.botsRunHere().join(",")}] hasAlpha=${side.bots.has("alpha")} runner=${side.bots.computerFor("alpha") ?? "-"} main=${lease?.main ?? "-"} holder=${lease?.holder ?? "-"} lease=${lease?.state ?? "-"} group=${group === undefined ? "none" : "yes"}`;
        };
        return `${one("Alpha", a!, sideA)}; ${one("Beta", b!, sideB)}${lastSend === "" ? "" : `; last send: ${lastSend}`}`;
      };
      const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
      // 1. Each engine holds Alpha, and the pair formed its group on both with the lease on its scope (`hasScope`, what the coordinator reads), so the next wait can't pass on a local lease from before the pair.
      await wait("both engines holding the bot alpha and the group on both", () => (sideA.bots.has("alpha") && sideB.bots.has("alpha") && [a!, b!].every((e) => e.daemon.mossParts.links()!.registry.group() !== undefined && e.daemon.mossParts.links()!.main!.lease.hasScope()) ? true : undefined));
      // 2. The group's lease is held by one of them: exactly one engine runs the bot.
      await wait("the lease held by one engine, the bot run by exactly one", () => ((sideA.bots.botsRunHere().includes("alpha") ? 1 : 0) + (sideB.bots.botsRunHere().includes("alpha") ? 1 : 0) === 1 ? true : undefined), 90_000);
      // 3. The person makes Beta the main computer (`main.set` there): Beta asks the holder to hand the bots back and takes the lease.
      await b.daemon.mossParts.links()!.main!.coordinator.chooseSelf();
      await wait("Beta running the bot and Alpha not, Alpha reading Beta as the runner", () => (sideB.bots.botsRunHere().includes("alpha") && !sideA.bots.botsRunHere().includes("alpha") && sideA.bots.computerFor("alpha") === "Beta" ? true : undefined), 90_000);
      // 4. Sent through Alpha's own IPC, as the person's app sends it.
      const sent = await wait("the message sent through Alpha", async () => {
        const r = await a!.app.request("session.send", { id: "b_alpha", message: { text: "hello from the other environment", clientMessageId: "m-m12-1" } });
        if (r["error"] !== undefined) { lastSend = JSON.stringify(r["error"]); return undefined; }
        return r["result"] as { seq: number };
      });
      expect(sent.seq).toBeGreaterThanOrEqual(0);
      const userInputs = (side: typeof sideB) => side.host.history("b_alpha").filter((x) => x.type === "input" && x.input.from === "user" && (x.input as { text?: string }).text === "hello from the other environment");
      // 5. It is on Beta's side of the conversation (the send was answered after Beta recorded it).
      expect(userInputs(sideB)).toHaveLength(1);
      // A resend with the same id lands nothing new there.
      const again = await ok<{ seq: number }>(a.app, "session.send", { id: "b_alpha", message: { text: "hello from the other environment", clientMessageId: "m-m12-1" } });
      expect(again.seq).toBe(sent.seq);
      await Bun.sleep(1_000);
      expect(userInputs(sideB)).toHaveLength(1);
      // Alpha's engine started no turn of its own for it.
      expect(driversA.made.flatMap((m) => m.driver.turns)).toHaveLength(0);
    } finally {
      for (const e of [a, b]) if (e !== undefined) { e.app.close(); e.terminal.close(); }
    }
  }, 300_000);

  test("a session's message to a coding session the other engine runs starts its turn there, once, and its stop stops it there (lead L10)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-l10-link-")));
    const a = await engine(root, "Alpha");
    const b = await engine(root, "Beta");
    try {
      await pairEngines(a, b);
      const sideA = a.daemon.mossParts.bots()!;
      const sideB = b.daemon.mossParts.bots()!;
      // A coding session the person started on each engine; each engine's sessions' sync copies it to the other.
      const onBeta = new FakeSessionDriver();
      const onAlpha = new FakeSessionDriver();
      sideB.host.open({ id: "c_onbeta001", kind: "coding", computer: "Beta", title: "On Beta" }, onBeta);
      sideA.host.open({ id: "c_onalpha01", kind: "coding", computer: "Alpha", title: "On Alpha" }, onAlpha);
      sideB.host.recordCore("c_onbeta001", { type: "assistant_message", threadId: "c_onbeta001", text: "ready" });
      sideA.host.recordCore("c_onalpha01", { type: "assistant_message", threadId: "c_onalpha01", text: "ready" });
      await until("each engine holding the other's copy", () => (sideA.host.runsElsewhere("c_onbeta001") && sideB.host.runsElsewhere("c_onalpha01") ? true : undefined));
      // Alpha's copy of Beta's session takes nothing itself: the message goes to Beta, which runs it, and starts its turn.
      const r = await until("the delivery", async () => {
        try { return await sideA.host.deliver("c_onbeta001", { from: "session", session: "c_onalpha01", text: "hello from Alpha" }); } catch (e) { lastSeenText = String(e); return undefined; }
      });
      expect(r.disposition).toBe("turn");
      await until("Beta's turn", () => (onBeta.turns.length === 1 ? true : undefined));
      await Bun.sleep(500);
      expect(onBeta.turns.map((t) => (t.input as { text?: string }).text)).toEqual(["hello from Alpha"]);
      expect(onBeta.turns[0]!.origin).toBe("agent");
      // TaskStop on Alpha's copy stops the session on Beta.
      await sideA.host.stop("c_onbeta001", "stopped");
      await until("Beta's session stopped", () => (sideB.host.get("c_onbeta001")?.status === "stopped" ? true : undefined));
      expect(onBeta.stopped).toBe(true);
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  });

  test("the person's message to a coding session the other engine runs arrives there once through the real doors, and the engine they sent it through starts no turn for it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-m11-relay-")));
    const a = await engine(root, "Alpha");
    const b = await engine(root, "Beta");
    try {
      await pairEngines(a, b);
      const sideA = a.daemon.mossParts.bots()!;
      const sideB = b.daemon.mossParts.bots()!;
      // A coding session the person started on Beta; Alpha's engine holds its copy once the sessions' sync has brought it.
      const onBeta = new FakeSessionDriver();
      sideB.host.open({ id: "c_onbeta002", kind: "coding", computer: "Beta", title: "On Beta" }, onBeta);
      sideB.host.recordCore("c_onbeta002", { type: "assistant_message", threadId: "c_onbeta002", text: "ready" });
      await until("Alpha holding Beta's copy", () => (sideA.host.runsElsewhere("c_onbeta002") ? true : undefined));
      // Sent through Alpha's own IPC, as the person's app sends it.
      const sent = await until("the message sent through Alpha", async () => {
        const r = await a.app.request("session.send", { id: "c_onbeta002", message: { text: "hello from the other environment", clientMessageId: "m-m11-1" } });
        if (r["error"] !== undefined) { lastSeenText = JSON.stringify(r["error"]); return undefined; }
        return r["result"] as { seq: number };
      });
      expect(sent.seq).toBeGreaterThanOrEqual(0);
      await until("Beta's turn", () => (onBeta.turns.length === 1 ? true : undefined));
      // A resend with the same id lands nothing new there.
      const again = await ok<{ seq: number }>(a.app, "session.send", { id: "c_onbeta002", message: { text: "hello from the other environment", clientMessageId: "m-m11-1" } });
      expect(again.seq).toBe(sent.seq);
      await Bun.sleep(1_000);
      expect(onBeta.turns.map((t) => (t.input as { text?: string }).text)).toEqual(["hello from the other environment"]);
      const arrived = sideB.host.history("c_onbeta002").filter((x) => x.type === "input" && x.input.from === "user" && (x.input as { text?: string }).text === "hello from the other environment");
      expect(arrived).toHaveLength(1);
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  });

  test("a command in a reply of a coding session the other engine keeps runs there at the person's press here: its lines come back, they type to it, its end is said; the other off, it says so", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-run-line-")));
    const a = await engine(root, "Alpha", 0, undefined, undefined, undefined, { agents: true });
    const b = await engine(root, "Beta", 0, undefined, undefined, undefined, { agents: true });
    try {
      await pairEngines(a, b);
      const id = "c_onbeta003", work = join(b.user, "work"), line = 'printf "Which colour? "; read c; echo "painted it $c" | tee colour.txt; exit 3';
      mkdirSync(work, { recursive: true });
      const sideA = a.daemon.mossParts.bots()!, sideB = b.daemon.mossParts.bots()!;
      sideB.host.open({ id, kind: "coding", computer: "Beta", title: "On Beta", root: "home/Beta/work" }, new FakeSessionDriver());
      const text = `Run it:\n\n\`\`\`sh\n${line}\n\`\`\`\n`, at = text.indexOf("```");
      sideB.host.recordCore(id, { type: "assistant_message", threadId: id, text });
      const seq = await until("the reply at Alpha", () => sideA.host.runsElsewhere(id) ? sideA.host.history(id).find((r) => JSON.stringify(r).includes("Which colour?"))?.seq : undefined);
      await ok(a.app, "events.subscribe", { areas: ["computers", "sessions"] });
      const press = () => a.app.request("terminal.runLine", { session: id, seq, at, line });
      const { terminalId } = await until("the press taken by Beta", async () => { const r = await press(); if (r["error"] !== undefined) { lastSeenText = JSON.stringify(r["error"]); return undefined; } return r["result"] as { terminalId: string }; });
      type Tab = { id: string; running: boolean; code?: number; away?: true };
      const tab = async () => (await ok<{ session: { terminals?: Tab[] } }>(a.app, "session.get", { id })).session.terminals?.[0];
      await until("its terminal listed at Alpha", async () => ((await tab())?.id === terminalId ? true : undefined));
      const kept = await ok<{ data: string }>(a.app, "terminal.join", { session: id, terminalId });
      const said = () => { const all = kept.data + a.app.heard.map((m) => m["params"] as { type?: string; terminalId?: string; data?: string }).filter((e) => e?.type === "terminal_output" && e.terminalId === terminalId).map((e) => e.data).join(""); lastSeenText = JSON.stringify(all.slice(-300)); return all; };
      await until("its question at Alpha", () => (said().includes("Which colour?") ? true : undefined));
      await ok(a.app, "terminal.write", { terminalId, data: "green\r" });
      await until("its answer at Alpha", () => (said().includes("painted it green") ? true : undefined));
      expect(readFileSync(join(work, "colour.txt"), "utf8")).toBe("painted it green\n");
      await until("its end at Alpha", async () => ((await tab())?.running === false ? true : undefined));
      expect(await tab()).toMatchObject({ id: terminalId, code: 3 });
      b.app.close(); b.terminal.close();
      await b.daemon.stop();
      running.splice(running.indexOf(b.daemon), 1);
      await until("Alpha knowing that Beta is off", async () => ((await tab())?.away === true ? true : undefined));
      expect(JSON.stringify((await press())["error"])).toContain("Beta can't be reached now");
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  });

  test("settings of the other environment that don't fit its record are all read from it while it is on, and a change there shows at the next look; off, its record shows with the line", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-whole-list-")));
    // The answers about apps the person gave on Beta: as many as are kept, under long names.
    const apps = Array.from({ length: 200 }, (_, i) => ({ id: `com.example.${"part.".repeat(30)}app${i}`, kind: "app", name: `App ${i} ${"with a long name ".repeat(9)}`.trim(), answer: "always", at: 1 }));
    mkdirSync(join(root, "Beta", "rules"), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, "Beta", "rules", "app-access.json"), JSON.stringify({ version: 1, apps }), { mode: 0o600 });
    const a = await engine(root, "Alpha", 0, undefined, undefined, undefined, { agents: true });
    const b = await engine(root, "Beta", 0, undefined, undefined, undefined, { agents: true });
    try {
      await pairEngines(a, b);
      type Listed = { computer: string; online: boolean; entries: { id: string; value?: unknown }[] };
      const beta = async (c: Conn) => (await ok<{ computers: Listed[] }>(c, "settings.list", { look: true })).computers.find((x) => x.computer === "Beta")!;
      const ids = (l: Listed) => l.entries.map((e) => e.id), partial = (l: Listed) => ids(l).includes("settings.partial");
      const own = await beta(b.app);
      expect(ids(own).filter((id) => id.startsWith("opensky:com.example."))).toHaveLength(apps.length);
      await until("the whole list at Alpha", async () => { const l = await beta(a.app); lastSeenText = `${l.entries.length} of ${own.entries.length}`; return l.entries.length > 0 && !partial(l) ? true : undefined; });
      expect(ids(await beta(a.app)).filter((id) => id.startsWith("opensky:"))).toEqual(ids(await beta(b.app)).filter((id) => id.startsWith("opensky:")));
      const id = ids(own).filter((x) => x.startsWith("opensky:com.example.")).at(-1)!, value = async () => (await beta(a.app)).entries.find((e) => e.id === id)?.value;
      expect(await value()).toBe("always");
      // Changed at Beta by the person there, then at Alpha for Beta.
      await ok(b.app, "settings.set", { computer: "Beta", id, value: "refuse" });
      await until("Beta's change at Alpha", async () => ((await value()) === "refuse" ? true : undefined));
      await ok(a.app, "settings.set", { computer: "Beta", id, value: "ask" });
      await until("the change made from Alpha", async () => ((await value()) === "ask" ? true : undefined));
      b.app.close(); b.terminal.close();
      await b.daemon.stop();
      running.splice(running.indexOf(b.daemon), 1);
      await until("Alpha showing Beta's record", async () => { const l = await beta(a.app); return !l.online && partial(l) ? true : undefined; });
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  });

  test("a message to a session on an engine that is off is refused Not delivered within the window and never lands; a report held for it waits through the sender's restart and lands once when it starts; its reply comes back; one to an ended session is refused to its sender (lead L10)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-l10-restart-")));
    const keysA = keptSecrets(join(root, "Alpha"));
    const keysB = keptSecrets(join(root, "Beta"));
    let a = await engine(root, "Alpha", 0, keysA);
    let b = await engine(root, "Beta", 0, keysB);
    const [portA, portB] = [linkPortOf(a), linkPortOf(b)];
    const stopEngine = async (e: Engine) => {
      e.app.close();
      e.terminal.close();
      await e.daemon.stop();
      running.splice(running.indexOf(e.daemon), 1);
    };
    try {
      await pairEngines(a, b);
      let sideA = a.daemon.mossParts.bots()!;
      let sideB = b.daemon.mossParts.bots()!;
      const onBetaSpec = { id: "c_onbeta001", kind: "coding" as const, computer: "Beta", title: "On Beta" };
      const onAlphaSpec = { id: "c_onalpha01", kind: "coding" as const, computer: "Alpha", title: "On Alpha" };
      sideB.host.open(onBetaSpec, new FakeSessionDriver());
      sideB.host.open({ id: "c_ended0001", kind: "coding", computer: "Beta", title: "Ended" }, new FakeSessionDriver());
      sideA.host.open(onAlphaSpec, new FakeSessionDriver());
      for (const [side, id] of [[sideB, "c_onbeta001"], [sideB, "c_ended0001"], [sideA, "c_onalpha01"]] as const) side.host.recordCore(id, { type: "assistant_message", threadId: id, text: "ready" });
      await sideB.host.stop("c_ended0001", "done");
      await until("each engine holding the other's copies", () => (sideA.host.runsElsewhere("c_onbeta001") && sideA.host.get("c_ended0001")?.status === "stopped" && sideB.host.runsElsewhere("c_onalpha01") ? true : undefined));
      // A message to the ended session: refused to its sender, never taken.
      const ended = await sideA.host.deliver("c_ended0001", { from: "session", session: "c_onalpha01", text: "too late" }).catch((e: unknown) => e);
      expect(isContractError(ended, "closed")).toBe(true);
      // Beta stops. Alpha's message is refused once the window (30 s) runs out, and nothing of it is kept.
      await stopEngine(b);
      const at = Date.now();
      const refused = await sideA.host.deliver("c_onbeta001", { from: "session", session: "c_onalpha01", text: "while you were off" }).catch((e: unknown) => e);
      console.log(`the refusal after ${Date.now() - at} ms: ${(refused as Error).message}`);
      expect(isContractError(refused, "computer_offline")).toBe(true);
      // "Not confirmed" only if a try was out as Beta stopped.
      expect((refused as Error).message).toMatch(/^Not (delivered|confirmed): Beta /);
      expect(Date.now() - at).toBeLessThan(100_000);
      // A report owed to it (the engine's own, as an agent's turn-end report) is held for it.
      const report = { from: "task-notification", agent: "c_onalpha01", backend: "fake", stopReason: "end_turn", text: "report while you were off", transcript: "t", deliveryId: "engine:report:c_onalpha01:1" } as DeliveredInput;
      expect(await sideA.host.deliver("c_onbeta001", report, { engine: true })).toMatchObject({ disposition: "queued", waitingFor: "Beta" });
      // Alpha restarts with the report still held, then Beta starts again.
      await stopEngine(a);
      a = await engine(root, "Alpha", portA, keysA);
      b = await engine(root, "Beta", portB, keysB);
      // Each comes back as the same paired device, its links and bot side up again.
      sideA = await until("Alpha's bot side", () => a.daemon.mossParts.bots());
      sideB = await until("Beta's bot side", () => b.daemon.mossParts.bots());
      const onBeta = new FakeSessionDriver();
      const onAlpha = new FakeSessionDriver();
      sideB.host.open(onBetaSpec, onBeta);
      sideA.host.open(onAlphaSpec, onAlpha);
      const reports = () => sideB.host.history("c_onbeta001").filter((x) => x.type === "input" && x.input.from === "task-notification");
      await until("the held report on Beta", () => (reports().length > 0 ? true : undefined), 90_000);
      await Bun.sleep(1_000);
      expect(reports()).toHaveLength(1);
      // The refused message never landed.
      expect(sideB.host.history("c_onbeta001").some((x) => x.type === "input" && (x.input as { text?: string }).text === "while you were off")).toBe(false);
      // Its reply reaches Alpha.
      await until("the reply", async () => {
        try { return await sideB.host.deliver("c_onalpha01", { from: "session", session: "c_onbeta001", text: "back now" }); } catch (e) { lastSeenText = String(e); return undefined; }
      });
      await until("Alpha's turn", () => (onAlpha.turns.length > 0 ? true : undefined));
      expect(onAlpha.turns.map((t) => (t.input as { text?: string }).text)).toEqual(["back now"]);
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
    // The offline window (30 s) is waited out once, on top of two engines started twice.
  }, 300_000);

  test("the main environment, still linked to the other, keeps running the bot after the handshake service stops answering, takes the person's message there, and the other still does not run it", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-m13-outage-")));
    const hs = startFakeHandshake({ registrationsPerMinute: 100 });
    services.push(hs);
    const drivers = { Alpha: new Drivers(), Beta: new Drivers() };
    const [a, b] = await withPluginBots(async () => [
      await engine(root, "Alpha", 0, undefined, drivers.Alpha, hs, { timings: LEASE_TIMINGS }),
      await engine(root, "Beta", 0, undefined, drivers.Beta, hs, { timings: LEASE_TIMINGS }),
    ] as const);
    try {
      await pairEngines(a, b);
      const sideA = await until("Alpha's bot side", () => a.daemon.mossParts.bots());
      const sideB = await until("Beta's bot side", () => b.daemon.mossParts.bots());
      const look = () => `${leaseLine("Alpha", a, sideA)}; ${leaseLine("Beta", b, sideB)}`;
      const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
      // 1. The group formed on both, the lease on its scope, and exactly one engine runs the bot.
      await wait("both engines holding the bot alpha and the group's lease scope on both", () => (sideA.bots.has("alpha") && sideB.bots.has("alpha") && [a, b].every((e) => e.daemon.mossParts.links()!.registry.group() !== undefined && e.daemon.mossParts.links()!.main!.lease.hasScope()) ? true : undefined));
      await wait("exactly one engine running the bot", () => ([sideA, sideB].filter(runsAlpha).length === 1 ? true : undefined), 90_000);
      console.log(`[outage] formed: ${look()}`);
      const [holder, other, holderSide, otherSide, holderDrivers, otherDrivers] = runsAlpha(sideA)
        ? [a, b, sideA, sideB, drivers.Alpha, drivers.Beta] as const
        : [b, a, sideB, sideA, drivers.Beta, drivers.Alpha] as const;
      const send = async (text: string, id: string) => {
        const r = await holder.app.request("session.send", { id: "b_alpha", message: { text, clientMessageId: id } });
        if (r["error"] !== undefined) throw new Error(`session.send: ${JSON.stringify(r["error"])} (${look()})`);
      };
      // 2. With the service up, the holder's own IPC starts the bot's turn there.
      await send("before the outage", "m-m13-1");
      // The bot's first turn asks once whether it may use the provider its plugin chose: the person says yes on the card.
      let cards = 0;
      await wait("the holder's turn for the message sent before the outage", async () => { cards += await answerProviderCards(holder); return turnsWith(holderDrivers, "before the outage").length === 1 ? true : undefined; }, 30_000);
      console.log(`[outage] provider cards answered before the outage: ${cards}`);
      for (const m of holderDrivers.made) if (m.driver.running) m.driver.end();
      // 3. The handshake service stops answering; the engines' own link stays up.
      services.splice(services.indexOf(hs), 1);
      hs.stop();
      const holderLease = holder.daemon.mossParts.links()!.main!.lease;
      await wait("the holder finding the service out of reach", () => (holderLease.reachable === false ? true : undefined), 30_000);
      console.log(`[outage] the service is out of reach: ${look()}`);
      // 4. Well past the record the holder last renewed.
      const recordEnd = holderLease.known().expiresAt ?? Date.now();
      await wait("well past the cached record's end", () => (Date.now() > recordEnd + 8_000 ? true : undefined), 60_000);
      console.log(`[outage] past the record's end: ${look()}`);
      const linkUp = (e: Engine) => e.daemon.mossParts.links()!.transport.links().some((x) => x.up);
      expect({ holderLink: linkUp(holder), otherLink: linkUp(other) }).toEqual({ holderLink: true, otherLink: true });
      // 5. The holder still runs the bot, and the other does not.
      expect({ holderRuns: runsAlpha(holderSide), otherRuns: runsAlpha(otherSide) }).toEqual({ holderRuns: true, otherRuns: false });
      // 6. The person's message through the holder's own IPC starts the bot's turn there.
      await send("during the outage", "m-m13-2");
      // The yes is kept for the bot's next turns; one asked again would be answered the same way, and is printed.
      let cardsAfter = 0;
      await wait("the holder's turn for the message sent during the outage", async () => { cardsAfter += await answerProviderCards(holder); return turnsWith(holderDrivers, "during the outage").length === 1 ? true : undefined; }, 30_000);
      console.log(`[outage] provider cards answered during the outage: ${cardsAfter}`);
      console.log(`[outage] after the turn: ${look()}`);
      expect(turnsWith(otherDrivers, "during the outage")).toHaveLength(0);
      expect(runsAlpha(otherSide)).toBe(false);
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  }, 300_000);

  test("past the cached record's end with the handshake service down and both links up, the main environment's Read tool reads a file on the other environment, and the other environment's Read of the main's file is still refused not_main", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-m15-window-")));
    const hs = startFakeHandshake({ registrationsPerMinute: 100 });
    services.push(hs);
    const a = await engine(root, "Alpha", 0, undefined, undefined, hs, { timings: LEASE_TIMINGS });
    const b = await engine(root, "Beta", 0, undefined, undefined, hs, { timings: LEASE_TIMINGS });
    try {
      await pairEngines(a, b);
      const lease = (e: Engine) => e.daemon.mossParts.links()!.main!.lease;
      const look = () => [["Alpha", a], ["Beta", b]].map(([n, x]) => {
        const e = x as Engine;
        const l = lease(e);
        const k = l.known();
        return `${n as string}: scope=${l.scopeId()} holds=${l.holds()} canAct=${l.canAct()} known=${k.holder?.slice(0, 6) ?? "-"}@${k.epoch} left=${k.expiresAt === null ? "-" : `${Math.round((k.expiresAt - Date.now()) / 1000)}s`} reachable=${l.reachable} links=[${e.daemon.mossParts.links()!.transport.links().map((v) => (v.up ? "up" : "down")).join(",")}]`;
      }).join("; ");
      const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
      // 1. The group formed on both, the lease on its scope, and one engine holds it and acts.
      await wait("the group's lease scope on both", () => ([a, b].every((e) => e.daemon.mossParts.links()!.registry.group() !== undefined && lease(e).hasScope()) ? true : undefined), 90_000);
      await wait("exactly one engine holding the lease and acting", () => ([a, b].filter((e) => lease(e).holds() && lease(e).canAct()).length === 1 ? true : undefined), 90_000);
      const [holder, other, holderName, otherName] = lease(a).holds() ? [a, b, "Alpha", "Beta"] as const : [b, a, "Beta", "Alpha"] as const;
      console.log(`[window] formed: ${look()}`);
      writeFileSync(join(other.user, "kept-on-other.md"), "ON-THE-OTHER");
      writeFileSync(join(holder.user, "kept-on-holder.md"), "ON-THE-HOLDER");
      // The bot's Read tool, called on an engine for a file on the other computer's disk; what it read, or its refusal.
      let call = 0;
      const readThrough = async (from: Engine, path: string): Promise<string> => {
        const ctx = { session: "b_alpha", sessionKind: "bot" as const, bot: "alpha", callId: `m15-read-${++call}` };
        try {
          const r = await from.daemon.mossParts.node()!.tools.run("Read", { file_path: path }, ctx);
          return `${r.isError ? "error" : "read"} on ${r.computer}: ${JSON.stringify(r.output)}`;
        } catch (e) {
          return `${isContractError(e) ? e.code : "error"}: ${e instanceof Error ? e.message : String(e)}`;
        }
      };
      // 2. With the service up, the holder's Read of the other's file is read there.
      const before = await wait("the holder reading the other's file with the service up", async () => {
        const r = await readThrough(holder, `home/${otherName}/kept-on-other.md`);
        lastSeenText = `${lastSeenText} | ${r}`;
        return r.startsWith("read ") ? r : undefined;
      }, 30_000);
      console.log(`[window] with the service up: ${before}`);
      expect(before).toContain("ON-THE-OTHER");
      // 3. The handshake service stops answering; the engines' own link stays up.
      services.splice(services.indexOf(hs), 1);
      hs.stop();
      await wait("the holder finding the service out of reach", () => (lease(holder).reachable === false ? true : undefined), 30_000);
      // 4. Well past the record the holder last renewed, on both engines' cached records.
      const recordEnd = Math.max(lease(holder).known().expiresAt ?? Date.now(), lease(other).known().expiresAt ?? Date.now());
      await wait("well past the cached record's end", () => (Date.now() > recordEnd + 8_000 ? true : undefined), 60_000);
      console.log(`[window] past the record's end: ${look()}`);
      const linkUp = (e: Engine) => e.daemon.mossParts.links()!.transport.links().some((x) => x.up);
      expect({ holderLink: linkUp(holder), otherLink: linkUp(other), holderActs: lease(holder).canAct(), otherActs: lease(other).canAct() })
        .toEqual({ holderLink: true, otherLink: true, holderActs: true, otherActs: false });
      // 5. The holder's Read of the other's file is read there, in one call.
      const during = await readThrough(holder, `home/${otherName}/kept-on-other.md`);
      console.log(`[window] ${holderName} (the holder) reads ${otherName}'s file: ${during}`);
      expect(during).toStartWith(`read on ${otherName}: `);
      expect(during).toContain("ON-THE-OTHER");
      // 6. The other computer's Read of the holder's file is refused not_main, as before this window (the tool answers
      // with the refusal as its error).
      const refused = await readThrough(other, `home/${holderName}/kept-on-holder.md`);
      console.log(`[window] ${otherName} (not the holder) reads ${holderName}'s file: ${refused}`);
      expect(refused).not.toStartWith("read ");
      expect(refused).toContain('"error":"not_main"');
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  }, 300_000);

  // Open: the owner decides how a computer signed in to the account and one with no account share the bots (case c)
  test("an environment signed in to the account and one with no account, paired with no restart, keep the bot and run it (how they share it is open, the owner decides)", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-m13-mixed-")));
    const s = await accountStack();
    const homeA = join(root, "Alpha");
    mkdirSync(homeA, { recursive: true });
    const keysA = keptSecrets(homeA);
    const signedIn = await s.client(keysA, true);
    const drivers = { Alpha: new Drivers(), Beta: new Drivers() };
    // Alpha starts signed in; Beta starts alone, with no account and no group.
    const [a, b] = await withPluginBots(async () => [
      await engine(root, "Alpha", 0, keysA, drivers.Alpha, s.hs, signedIn.more),
      await engine(root, "Beta", 0, undefined, drivers.Beta, s.hs, { timings: LEASE_TIMINGS }),
    ] as const);
    try {
      const sideA = await until("Alpha's bot side", () => a.daemon.mossParts.bots());
      const sideB = await until("Beta's bot side", () => b.daemon.mossParts.bots());
      const look = () => `${leaseLine("Alpha", a, sideA)}; ${leaseLine("Beta", b, sideB)}`;
      const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
      const scope = (e: Engine) => e.daemon.mossParts.links()!.main!.lease.scopeId();
      // 1. Before the pairing each runs its own bot: Alpha on the account's lease, Beta on its own.
      await wait("Alpha running the bot on the account's lease and Beta on its own", () => (sideA.bots.has("alpha") && sideB.bots.has("alpha") && runsAlpha(sideA) && runsAlpha(sideB) && scope(a) === "account" && scope(b) === "local" ? true : undefined), 90_000);
      console.log(`[mixed] before the pairing: ${look()}`);
      // 2. They pair, with no restart.
      await pairEngines(a, b);
      console.log(`[mixed] paired: ${look()}`);
      // 3. The open step: observed, never failed for how they share it; losing the bot still fails.
      await observeOpenCase("mixed", look, [sideA, sideB], 60_000, 40_000);
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  }, 300_000);

  /** Two computers with no account, each able to sign in to the same one, paired into a group; then the one running the
   *  bot (`holder`) or the other signs in. Which one signs in is pinned by the bot's place, not by who took the lease. */
  const signInAfterGroup = (tag: string, who: "holder" | "other") => async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), `moss-m13-signin-${tag}-`)));
    const s = await accountStack();
    for (const n of ["Alpha", "Beta"] as const) mkdirSync(join(root, n), { recursive: true });
    const keys = { Alpha: keptSecrets(join(root, "Alpha")), Beta: keptSecrets(join(root, "Beta")) };
    // Each has the account's client but isn't signed in yet.
    const later = { Alpha: await s.client(keys.Alpha, false), Beta: await s.client(keys.Beta, false) };
    const drivers = { Alpha: new Drivers(), Beta: new Drivers() };
    const [a, b] = await withPluginBots(async () => [
      await engine(root, "Alpha", 0, keys.Alpha, drivers.Alpha, s.hs, later.Alpha.more),
      await engine(root, "Beta", 0, keys.Beta, drivers.Beta, s.hs, later.Beta.more),
    ] as const);
    try {
      await pairEngines(a, b);
      const sideA = await until("Alpha's bot side", () => a.daemon.mossParts.bots());
      const sideB = await until("Beta's bot side", () => b.daemon.mossParts.bots());
      const look = () => `${leaseLine("Alpha", a, sideA)}; ${leaseLine("Beta", b, sideB)}`;
      const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
      const scope = (e: Engine) => e.daemon.mossParts.links()!.main!.lease.scopeId();
      // 1. The group formed on both, the lease on its scope, and exactly one engine runs the bot.
      await wait("both engines on the group's lease scope", () => (sideA.bots.has("alpha") && sideB.bots.has("alpha") && [a, b].every((e) => e.daemon.mossParts.links()!.registry.group() !== undefined && scope(e).startsWith("group:")) ? true : undefined), 90_000);
      await wait("exactly one engine running the bot in the group", () => ([sideA, sideB].filter(runsAlpha).length === 1 ? true : undefined), 90_000);
      console.log(`[sign-in ${tag}] the group's lease: ${look()}`);
      // 2. The engine running the bot (or the other one) signs in to the account.
      const running = runsAlpha(sideA) ? "Alpha" : "Beta";
      const signer = who === "holder" ? running : running === "Alpha" ? "Beta" : "Alpha";
      await s.signIn(later[signer].account);
      await wait(`${signer} on the account's lease scope`, () => (scope(signer === "Alpha" ? a : b) === "account" ? true : undefined), 60_000);
      console.log(`[sign-in ${tag}] ${signer} signed in (${running} was running the bot): ${look()}`);
      // 3. The holder's sign-in keeps exactly one, strictly; the other's sign-in is an open step, observed and never failed
      //    for how they share it (losing the bot still fails).
      if (who === "other") {
        await observeOpenCase(`sign-in ${tag}`, look, [sideA, sideB], 60_000, 40_000);
      } else {
        await wait("exactly one engine running the bot after the sign-in", () => ([sideA, sideB].filter(runsAlpha).length === 1 ? true : undefined), 60_000);
        await exactlyOneThroughout(40_000, look, [sideA, sideB]);
        console.log(`[sign-in ${tag}] after 40 s: ${look()}`);
      }
    } finally {
      for (const e of [a, b]) { e.app.close(); e.terminal.close(); }
    }
  };

  test("two environments with no account, paired into a group, still run the bot on exactly one of them after the one running it signs in to the account", signInAfterGroup("holder", "holder"), 300_000);

  // Open: the owner decides how a group shares the bots when the computer not running them signs in (case c)
  test("two environments with no account, paired into a group, keep the bot and run it after the one not running it signs in to the account (how they share it is open, the owner decides)", signInAfterGroup("other", "other"), 420_000);
});

// ---- the lease through the handshake service's OWN code ------------------------------------------------------------------
// The service (services/handshake/src, its Durable Objects and routes) runs on wrangler's local runtime inside the test
// (services/handshake/test/node/harness.ts: loopback on the runner, never the deployed service). Two real engines pair into
// a group over it, share the main computer's lease through it, and each row says what the person gets: a bot that answers.
// Every row prints its seconds. Nothing is sent by hand: the product moves the lease.
const serviceReady = harnessReady();
if (!serviceReady && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error("MOSS_LINK_REQUIRE_BINARY=1, but the handshake service's local runtime (wrangler and node) is not here");

describe.skipIf(!built || process.platform === "win32" || !serviceReady)("the main environment's lease through the handshake service's own code", () => {
  const secs = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)} s`;

  /** Two engines, paired into a group over the service, the bot on exactly one of them. */
  async function rig(tag: string, o: { service?: boolean; separateStarts?: boolean; newerLowerId?: boolean; newShowsCode?: boolean; freshBeta?: boolean; agents?: true } = {}) {
    const withService = o.service !== false;
    const root = realpathSync(mkdtempSync(join(tmpdir(), `moss-svc-${tag}-`)));
    let service: HandshakeHarness | undefined = await startHandshake();
    let serviceUp = true;
    const stopService = async () => { if (serviceUp) { serviceUp = false; await service!.stop(); } };
    stops.push(stopService);
    const names = ["Alpha", "Beta"] as const;
    type Name = (typeof names)[number];
    const ports: Record<Name, number> = { Alpha: 0, Beta: 0 };
    const keys: Record<Name, MossSecretStore> = { Alpha: keptSecrets(join(root, "Alpha")), Beta: keptSecrets(join(root, "Beta")) };
    // The ids' order is the row's: Beta, the computer that joins, has the lower id or the higher.
    if (o.newerLowerId !== undefined) {
      for (let i = 0; i < 200; i++) {
        const [ida, idb] = [(await DeviceKey.loadOrCreate(keys.Alpha)).id, (await DeviceKey.loadOrCreate(keys.Beta)).id];
        if ((idb < ida) === o.newerLowerId) break;
        keys.Alpha = keptSecrets(join(root, "Alpha"));
        keys.Beta = keptSecrets(join(root, "Beta"));
      }
    }
    const drivers: Record<Name, Drivers> = { Alpha: new Drivers(), Beta: new Drivers() };
    const engines = new Map<Name, Engine>();
    const start = async (n: Name) => {
      // A fresh computer (`freshBeta`) has no bots of its own: it has run nothing.
      const e = await withPluginBots(() => engine(root, n, ports[n], keys[n], o.freshBeta === true && n === "Beta" ? undefined : drivers[n], undefined, {
        timings: LEASE_TIMINGS, ...(o.agents === undefined ? {} : { agents: o.agents }), ...(withService ? { handshakeClient: new HandshakeClient({ baseUrl: service!.url, clock: { now: () => Date.now() } }) } : {}),
      }));
      engines.set(n, e);
      ports[n] = linkPortOf(e);
      return e;
    };
    const stop = async (n: Name) => {
      const e = engines.get(n)!;
      engines.delete(n);
      e.app.close(); e.terminal.close();
      await e.daemon.stop();
      running.splice(running.indexOf(e.daemon), 1);
    };
    stops.push(async () => { for (const e of engines.values()) { e.app.close(); e.terminal.close(); } });
    const other = (n: Name): Name => (n === "Alpha" ? "Beta" : "Alpha");
    const side = (n: Name) => engines.get(n)!.daemon.mossParts.bots()!;
    const runs = (n: Name) => engines.has(n) && (engines.get(n)!.daemon.mossParts.bots()?.bots.botsRunHere().includes("alpha") ?? false);
    const look = () => [...engines].map(([n, e]) => { const b = e.daemon.mossParts.bots(); return b === undefined ? `${n}: no bot side` : leaseLine(n, e, b); }).join("; ");
    const wait = <T>(what: string, f: () => T | undefined | Promise<T | undefined>, ms?: number) => until(what, async () => { lastSeenText = look(); return f(); }, ms);
    let aloneSince: number | undefined;
    if (o.separateStarts === true) {
      // Each computer runs the bots on its own before they are paired: Alpha first, Beta a while later.
      await start("Alpha");
      await wait("Alpha running the bot alone", () => (runs("Alpha") ? true : undefined), 120_000);
      aloneSince = Date.now();
      await Bun.sleep(3_000);
      await start("Beta");
      if (o.freshBeta !== true) await wait("Beta running the bot alone", () => (runs("Beta") ? true : undefined), 120_000);
    } else {
      await start("Alpha");
      await start("Beta");
    }
    // From before the pairing: Alpha (the older) must never stop running the bots for longer than a hand-over, and Beta must never run them alone.
    const seen = { samples: 0, bothRunning: 0, oldGapMs: 0, newAlone: 0 };
    let sampling = o.separateStarts === true;
    let gapFrom: number | undefined;
    const sampler = (async () => {
      while (sampling) {
        seen.samples++;
        const old = runs("Alpha"), fresh = runs("Beta");
        if (old && fresh) seen.bothRunning++;
        if (fresh && !old) seen.newAlone++;
        if (!old) { gapFrom ??= Date.now(); seen.oldGapMs = Math.max(seen.oldGapMs, Date.now() - gapFrom); } else gapFrom = undefined;
        await Bun.sleep(100);
      }
    })();
    const stopSampling = async () => { sampling = false; await sampler; };
    if (o.newShowsCode === true) await pairEngines(engines.get("Beta")!, engines.get("Alpha")!);
    else await pairEngines(engines.get("Alpha")!, engines.get("Beta")!);
    if (withService) await wait("both engines holding the bot and the group's lease scope", () => (names.every((n) => { const e = engines.get(n)!; const l = e.daemon.mossParts.links(); return e.daemon.mossParts.bots()?.bots.has("alpha") === true && l?.registry.group() !== undefined && l.main?.lease.hasScope() === true; }) ? true : undefined), 90_000);
    await wait("exactly one engine running the bot", () => (names.filter(runs).length === 1 ? true : undefined), 120_000);
    const holder = names.find(runs)!;
    /** The person's message to the bot through `n`'s own IPC; the provider card answered as the person does; seconds until the turn ran. */
    const answered = async (n: Name, text: string, id: string, ms = 60_000): Promise<string> => {
      const at = Date.now();
      await wait(`the message "${text}" taken through ${n}`, async () => {
        const r = await engines.get(n)!.app.request("session.send", { id: "b_alpha", message: { text, clientMessageId: id } });
        if (r["error"] !== undefined) { lastSeenText = JSON.stringify(r["error"]); return undefined; }
        return true;
      }, ms);
      await wait(`a turn for "${text}"`, async () => { for (const e of engines.values()) await answerProviderCards(e); return names.some((x) => turnsWith(drivers[x], text).length > 0) ? true : undefined; }, ms);
      return secs(at);
    };
    const turnsOf = (n: Name, text: string) => turnsWith(drivers[n], text).length;
    return { root, names, holder, aloneSince, seen, stopSampling, other, start, stop, stopService, side, runs, look, wait, answered, turnsOf, drivers, engines, secs };
  }

  test("row 1: the peer is off and the main restarts: a bot answers on the main", async () => {
    const w = await rig("r1");
    const main = w.holder;
    await w.stop(w.other(main));
    await w.stop(main);
    const at = Date.now();
    await w.start(main);
    await w.wait(`${main} running the bot again`, () => (w.runs(main) ? true : undefined), 120_000);
    console.log(`[service row 1] the main ${main} runs the bot ${w.secs(at)} after its restart with its peer off`);
    const s = await w.answered(main, "after the restart", "svc-1");
    console.log(`[service row 1] a bot answered on ${main} in ${s}`);
    expect(w.turnsOf(main, "after the restart")).toBe(1);
  }, 400_000);

  test("the library: a file sent on one environment lies on the main one, opens with the other off, waits while the main is off, follows another main, and is deleted for both", async () => {
    const w = await rig("lib", { agents: true });
    const main = (n: "Alpha" | "Beta") => w.engines.get(n)!.daemon.mossParts.links()!.main!;
    type Space = { on: string; files: number; bytes: number; waiting: { computer: string; files: number }[] };
    type State = { id: string; state: string; on?: string };
    const space = (n: "Alpha" | "Beta") => ok<Space>(w.engines.get(n)!.app, "library.space", {});
    const states = async (n: "Alpha" | "Beta", ids: string[]) => (await ok<{ files: State[] }>(w.engines.get(n)!.app, "library.files", { ids })).files.map((f) => (f.on === undefined ? f.state : `${f.state} ${f.on}`));
    const send = async (n: "Alpha" | "Beta", name: string, text: string) => {
      const path = join(w.root, name);
      writeFileSync(path, text);
      const got = await w.engines.get(n)!.daemon.mossParts.keptFiles()!.take({ from: { path }, name, by: "session" });
      if (!("id" in got)) throw new Error(`not kept: ${got.why}`);
      return got.id;
    };
    const kept = (what: string, n: "Alpha" | "Beta", s: { on: string; files: number }) => w.wait(what, async () => { const is = await space(n); lastSeenText = JSON.stringify(is); return is.on === s.on && is.files === s.files && is.waiting.length === 0 ? true : undefined; }, 120_000);

    await main("Alpha").coordinator.chooseSelf();
    const first = await send("Beta", "first.md", "# The first");
    await kept("the first file on the main one", "Alpha", { on: "Alpha", files: 1 });
    expect(await states("Beta", [first])).toEqual(["ready Alpha"]);
    await w.stop("Beta");
    const listed = await w.wait("it in the list", async () => (await ok<{ items: { id: string; name: string; off?: true }[] }>(w.engines.get("Alpha")!.app, "library.list", {})).items.find((i) => i.name === "first.md"));
    expect([listed.off, (await ok<{ text?: string }>(w.engines.get("Alpha")!.app, "library.read", { id: listed.id })).text]).toEqual([undefined, "# The first"]);

    // The main one is off: the message goes out at once, and the file waits here, also over a restart.
    await w.start("Beta");
    await w.stop("Alpha");
    const second = await send("Beta", "second.md", "# The second");
    await w.stop("Beta");
    await w.start("Beta");
    await w.wait("one here, one away", async () => { const is = (await states("Beta", [first, second])).join(", "); lastSeenText = is; return is === "away Alpha, ready Beta" ? true : undefined; });
    await w.start("Alpha");
    await kept("both files on the main one", "Alpha", { on: "Alpha", files: 2 });

    // Another one becomes the main: everything goes there.
    await main("Beta").coordinator.chooseSelf();
    await kept("both files on the new main one", "Alpha", { on: "Beta", files: 2 });
    expect(await states("Alpha", [first, second])).toEqual(["ready Beta", "ready Beta"]);
    await ok(w.engines.get("Alpha")!.app, "library.remove", { files: [first] });
    expect([await states("Alpha", [first, second]), await states("Beta", [first, second]), (await space("Beta")).files]).toEqual([["deleted", "ready Beta"], ["deleted", "ready Beta"], 1]);
  }, 600_000);

  test("a bot's routines: one on the other environment goes to the main one, stays while that is off, and all follow another main; each is in one place", async () => {
    const w = await rig("rts", { agents: true });
    const choose = (n: "Alpha" | "Beta") => w.engines.get(n)!.daemon.mossParts.links()!.main!.coordinator.chooseSelf();
    const write = async (n: "Alpha" | "Beta", id: string) => {
      const path = routineFilePath(w.engines.get(n)!.home, "alpha", id);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `---\nid: ${id}\nname: ${id}\ntriggers:\n  - schedule: every 30d\n---\nLook.\n`);
      await w.side(n).routines!.rescan();
    };
    const at = () => (["Alpha", "Beta"] as const).flatMap((n) => (w.engines.has(n) ? w.side(n).routines!.list("alpha").map((r) => `${r.id} ${n}`) : [])).sort();
    const lie = (what: string, want: string[]) => w.wait(what, () => { lastSeenText = at().join(", "); return Bun.deepEquals(at(), want) ? true : undefined; }, 120_000);

    await choose("Alpha");
    await write("Beta", "r_firstone1");
    await lie("the first on the main one", ["r_firstone1 Alpha"]);
    await w.stop("Alpha");
    await write("Beta", "r_secondone");
    await Bun.sleep(5_000);
    expect(at()).toEqual(["r_secondone Beta"]);
    await w.start("Alpha");
    await lie("both on the main one", ["r_firstone1 Alpha", "r_secondone Alpha"]);
    await choose("Beta");
    await lie("both on the new main one", ["r_firstone1 Beta", "r_secondone Beta"]);
  }, 600_000);

  test("row 2: the peer is off for longer than one lease: the main's bot still answers, in the middle of a turn too", async () => {
    const w = await rig("r2");
    const main = w.holder;
    // A turn is running on the main when its peer goes off, and stays running past two leases (12 s each).
    await w.answered(main, "a long turn", "svc-2a");
    expect(w.drivers[main].made.some((m) => m.driver.running)).toBe(true);
    await w.stop(w.other(main));
    const at = Date.now();
    while (Date.now() - at < 30_000) {
      if (!w.runs(main)) throw new Error(`the main stopped running the bot ${w.secs(at)} after its peer went off (${w.look()})`);
      await Bun.sleep(1_000);
    }
    console.log(`[service row 2] the main ran the bot through ${w.secs(at)} with its peer off (lease 12 s)`);
    expect(w.drivers[main].made.some((m) => m.driver.running)).toBe(true);
    for (const m of w.drivers[main].made) if (m.driver.running) m.driver.end();
    const s = await w.answered(main, "after the long off time", "svc-2b");
    console.log(`[service row 2] a bot answered in ${s}`);
    expect(w.turnsOf(main, "a long turn")).toBe(1);
    expect(w.turnsOf(main, "after the long off time")).toBe(1);
  }, 400_000);

  test("row 3: the main is off: the other environment takes over and a bot answers there; the main comes back and the bots move back between turns, no turn twice or lost", async () => {
    const w = await rig("r3");
    // The person made Alpha the main.
    await w.engines.get("Alpha")!.daemon.mossParts.links()!.main!.coordinator.chooseSelf();
    await w.wait("Alpha running the bot", () => (w.runs("Alpha") && !w.runs("Beta") ? true : undefined), 90_000);
    await w.stop("Alpha");
    const off = Date.now();
    await w.wait("Beta taking the bot over", () => (w.runs("Beta") ? true : undefined), 120_000);
    console.log(`[service row 3] the other environment runs the bot ${w.secs(off)} after the main went off`);
    const s = await w.answered("Beta", "while the main is off", "svc-3a");
    console.log(`[service row 3] a bot answered on the other environment in ${s}`);
    // A turn is running there when the main comes back: the bots don't move in the middle of it.
    expect(w.drivers.Beta.made.some((m) => m.driver.running)).toBe(true);
    await w.start("Alpha");
    const back = Date.now();
    await Bun.sleep(12_000);
    expect({ betaRuns: w.runs("Beta"), alphaRuns: w.runs("Alpha"), turnStillRunning: w.drivers.Beta.made.some((m) => m.driver.running) }).toEqual({ betaRuns: true, alphaRuns: false, turnStillRunning: true });
    for (const m of w.drivers.Beta.made) if (m.driver.running) m.driver.end();
    await w.wait("the bots back on the main", () => (w.runs("Alpha") && !w.runs("Beta") ? true : undefined), 120_000);
    console.log(`[service row 3] the bots moved back to the main ${w.secs(back)} after it returned, once the turn ended`);
    const s2 = await w.answered("Alpha", "after the main returned", "svc-3b");
    console.log(`[service row 3] a bot answered on the main in ${s2}`);
    expect({ first: [w.turnsOf("Beta", "while the main is off"), w.turnsOf("Alpha", "while the main is off")], second: [w.turnsOf("Alpha", "after the main returned"), w.turnsOf("Beta", "after the main returned")] })
      .toEqual({ first: [1, 0], second: [1, 0] });
  }, 600_000);

  test("row 4: the service is out of reach, both environments are on and linked: the main goes on", async () => {
    const w = await rig("r4");
    const main = w.holder;
    const lease = w.engines.get(main)!.daemon.mossParts.links()!.main!.lease;
    await w.answered(main, "before the outage", "svc-4a");
    for (const m of w.drivers[main].made) if (m.driver.running) m.driver.end();
    await w.stopService();
    const at = Date.now();
    await w.wait("the main finding the service out of reach", () => (lease.reachable === false ? true : undefined), 60_000);
    const recordEnd = lease.known().expiresAt ?? Date.now();
    await w.wait("well past the record's end", () => (Date.now() > recordEnd + 8_000 ? true : undefined), 60_000);
    expect({ main: w.runs(main), other: w.runs(w.other(main)) }).toEqual({ main: true, other: false });
    console.log(`[service row 4] the main still runs the bot ${w.secs(at)} after the service went out of reach, past its record's end`);
    const s = await w.answered(main, "during the outage", "svc-4b");
    console.log(`[service row 4] a bot answered in ${s}`);
    expect(w.turnsOf(main, "during the outage")).toBe(1);
  }, 400_000);

  test("row 5: the service is out of reach and the peer is off: the main stops and says why, in one plain sentence with the way out", async () => {
    const w = await rig("r5");
    const main = w.holder;
    await w.answered(main, "before", "svc-5a");
    for (const m of w.drivers[main].made) if (m.driver.running) m.driver.end();
    await w.stop(w.other(main));
    await w.stopService();
    const at = Date.now();
    await w.wait("the main stopping", () => (!w.runs(main) ? true : undefined), 120_000);
    console.log(`[service row 5] the main stopped running the bot ${w.secs(at)} after the service went out of reach with its peer off`);
    // What the person sees: their message to the bot.
    const r = await w.engines.get(main)!.app.request("session.send", { id: "b_alpha", message: { text: "are you there", clientMessageId: "svc-5b" } });
    const err = r["error"] as { message?: string; code?: number } | undefined;
    const said = err === undefined ? "(no refusal: the message was taken)" : String(err.message ?? "");
    console.log(`[service row 5] the person sees: ${said}`);
    const status = w.side(main).bots.get("alpha")?.state;
    console.log(`[service row 5] the bot's status line reads: ${status}`);
    // One plain sentence, the message refused (not taken, so the draft stays in the composer); never silence, never a raw error.
    expect(err).toBeDefined();
    expect(said).toContain(`Your bots are paused: this environment can't reach ${w.other(main)}, or the MOSS service that says which environment runs them. They start again as soon as it reaches either.`);
    expect(said).not.toMatch(/handshake|lease|unreachable|-32\d{3}|Error:|ECONN|undefined/i);
    // The bot keeps its real state: "paused" is only the person's own pause. The cut-off shows in the refusal on the send, with the draft kept.
    expect(status).not.toBe("paused");
  }, 400_000);

  test("a fresh environment with the lower id that has run nothing is paired with the one that ran the bot (no service): the bots stay on the first and answer", async () => {
    const w = await rig("fresh", { service: false, separateStarts: true, newerLowerId: true, newShowsCode: false, freshBeta: true });
    const at = Date.now();
    while (Date.now() - at < 30_000) await Bun.sleep(500);
    await w.stopSampling();
    console.log(`[service pairing, fresh] bots on ${w.holder}; of ${w.seen.samples} samples the new one ran alone ${w.seen.newAlone}, the old one's longest gap ${w.seen.oldGapMs} ms`);
    expect(w.holder).toBe("Alpha");
    expect({ alpha: w.runs("Alpha"), beta: w.runs("Beta") }).toEqual({ alpha: true, beta: false });
    expect(w.seen.oldGapMs).toBeLessThan(3_000);
    console.log(`[service pairing, fresh] a bot answered on the first environment in ${await w.answered("Alpha", "after pairing a fresh environment", "svc-f1")}`);
  }, 600_000);

  for (const withService of [true, false]) {
    test(`the bots run on the other environment, which is up and linked: a message sent on this one is passed there and answered, once (${withService ? "with" : "without"} the service)`, async () => {
      const w = await rig(`relay${withService ? "S" : "N"}`, { service: withService });
      const runner = w.holder;
      const here = w.other(runner);
      const s = await w.answered(here, "sent on the other environment", "svc-r1");
      console.log(`[service relay ${withService ? "with" : "without"}] a message sent on ${here} was answered by the bot on ${runner} in ${s}`);
      // Passed there once, answered there, and no turn on the computer the person typed on.
      expect({ onRunner: w.turnsOf(runner, "sent on the other environment"), onHere: w.turnsOf(here, "sent on the other environment") }).toEqual({ onRunner: 1, onHere: 0 });
      // The pause sentence is for when no computer runs the bots: never with a linked peer that does.
      expect(w.side(here).bots.get("alpha")?.state).not.toBe("paused");
    }, 400_000);
  }

  // The computer that joins is the newer one: whichever shows the code, whichever id is lower, the bots stay where they ran and answer.
  const pairingRows: { service: boolean; newerLowerId: boolean; newShowsCode: boolean }[] = [
    { service: true, newerLowerId: true, newShowsCode: true },
    { service: true, newerLowerId: true, newShowsCode: false },
    { service: true, newerLowerId: false, newShowsCode: true },
    { service: true, newerLowerId: false, newShowsCode: false },
    { service: false, newerLowerId: true, newShowsCode: false },
    { service: false, newerLowerId: false, newShowsCode: true },
  ];
  for (const r of pairingRows) {
    test(`after pairing the bots stay on the environment that already ran them and answer, then Make main on the new one moves them (${r.service ? "with" : "without"} the service; the new one's id is the ${r.newerLowerId ? "lower" : "higher"}; the new one ${r.newShowsCode ? "shows" : "types"} the code)`, async () => {
      const w = await rig(`pair${r.service ? "S" : "N"}${r.newerLowerId ? "L" : "H"}${r.newShowsCode ? "C" : "T"}`, { service: r.service, separateStarts: true, newerLowerId: r.newerLowerId, newShowsCode: r.newShowsCode });
      const at = Date.now();
      // Settled, then watched.
      while (Date.now() - at < 30_000) await Bun.sleep(500);
      await w.stopSampling();
      console.log(`[service pairing ${r.service ? "with" : "without"}, new id ${r.newerLowerId ? "lower" : "higher"}, new ${r.newShowsCode ? "shows" : "types"} the code] bots on ${w.holder}; of ${w.seen.samples} samples: both ran ${w.seen.bothRunning}, the new one alone ${w.seen.newAlone}, the old one's longest gap ${w.seen.oldGapMs} ms`);
      expect(w.holder).toBe("Alpha");
      expect({ alpha: w.runs("Alpha"), beta: w.runs("Beta") }).toEqual({ alpha: true, beta: false });
      expect(w.seen.newAlone).toBe(0);
      expect(w.seen.oldGapMs).toBeLessThan(3_000);
      // A bot answers there, with no help.
      console.log(`[service pairing] a bot answered on the old environment in ${await w.answered("Alpha", "after pairing", "svc-p1")}`);
      // The person's Make main on the new computer moves them, and a bot answers there.
      for (const m of w.drivers.Alpha.made) if (m.driver.running) m.driver.end();
      await w.engines.get("Beta")!.daemon.mossParts.links()!.main!.coordinator.chooseSelf();
      await w.wait("the bots on the new environment", () => (w.runs("Beta") && !w.runs("Alpha") ? true : undefined), 120_000);
      console.log(`[service pairing] after Make main a bot answered on the new environment in ${await w.answered("Beta", "after Make main", "svc-p2")}`);
    }, 600_000);
  }
});
