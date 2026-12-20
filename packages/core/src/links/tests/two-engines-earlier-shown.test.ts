// Lane G3: after two computers pair, the person sees their whole conversation with a bot on both, at all times. Two real
// daemons on two temp homes, each with its own link sidecar (the built `moss-link`) on loopback with no relay and no lookup,
// and a stand-in for the handshake service, so the pair forms a group and the main computer's lease is shared, as it is in a
// running product. The bots are records (the default bot, alpha). Which computer runs the bot is forced through the
// product's own `main.set` (`coordinator.chooseSelf`); these rows say nothing about which one would run it by itself.
// The conversation is read as the person's clients read it: `bot.conversation` and `session.history` on each engine's own
// IPC (the history path every reader of a conversation takes, search included).
// Run by the link job, which builds the sidecar (`MOSS_LINK_REQUIRE_BINARY=1`); skipped where it isn't built, and on
// Windows. Self-contained: its harness is its own copy of `daemon-two-engines.test.ts`'s.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { createSocket } from "node:dgram";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../../auth/secret-store";
import { Drivers } from "../../bots/tests/fixtures";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { startDaemon, type RunningDaemon } from "../../daemon";
import type { MainComputerOptions } from "../../lease/main";
import { KeychainValues, memoryVault, MossSecretStore } from "../../secrets/moss-secret-store";
import { HandshakeClient } from "../handshake";
import { startFakeHandshake, type FakeHandshake } from "../handshake-fake";

setDefaultTimeout(300_000);

const BIN = process.env.MOSS_LINK_BIN ?? join(import.meta.dir, "../../../../../native/link/target/release/moss-link");
const built = existsSync(BIN);
if (!built && process.env.MOSS_LINK_REQUIRE_BINARY === "1") throw new Error(`MOSS_LINK_REQUIRE_BINARY=1, but there is no moss-link at ${BIN}`);

const running: RunningDaemon[] = [];
const services: FakeHandshake[] = [];
afterEach(async () => {
  for (const d of running.splice(0)) await d.stop();
  for (const h of services.splice(0)) h.stop();
});

async function rpc(path: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  const heard: Record<string, unknown>[] = [];
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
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
      // An engine that never answers fails the row at once with what was asked, never hangs it to the test's limit.
      return new Promise((r, no) => {
        const timer = setTimeout(() => { pending.delete(id); no(new Error(`${method}: no answer in 20 s`)); }, 20_000);
        pending.set(id, (m) => { clearTimeout(timer); r(m); });
      });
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
const until = async <T>(what: string, f: () => Promise<T | undefined> | T | undefined, ms = 90_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}${lastSeenText === "" ? "" : ` (last: ${lastSeenText})`}`);
    await Bun.sleep(100);
  }
};

async function freePort(): Promise<number> {
  const sock = createSocket("udp4");
  await new Promise<void>((r) => sock.bind(0, "127.0.0.1", () => r()));
  const port = sock.address().port;
  await new Promise<void>((r) => sock.close(() => r()));
  return port;
}

const LEASE_TIMINGS: NonNullable<MainComputerOptions["timings"]> = {
  ttlMs: 12_000, ttlSec: 12, marginMs: 3_000, renewEveryMs: 4_000, readEveryMs: 4_000, takeoverDelayMs: 1_000, nudgeWaitMs: 1_000, reachTimeoutMs: 2_000, retryMs: 1_000,
};

type Name = "Alpha" | "Beta";
interface Slot { name: Name; port: number; keys: MossSecretStore; drivers: Drivers }

/** An engine on `root/<name>` whose bots are records, its sessions on the slot's drivers; started again on the same slot it
 *  comes back as the same paired device (its contract secrets are kept in memory across the restart). */
async function engine(root: string, slot: Slot, handshake: FakeHandshake): Promise<{ daemon: RunningDaemon; slot: Slot; app: Conn; terminal: Conn }> {
  const home = join(root, slot.name);
  const user = join(root, `${slot.name}-user`);
  mkdirSync(user, { recursive: true });
  const was = process.env["MOSS_BOT_SOURCE"];
  process.env["MOSS_BOT_SOURCE"] = "records";
  let daemon: RunningDaemon;
  try {
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none", contractSecrets: slot.keys,
      links: {
        binary: BIN, sidecar: { relay: "disabled", n0Lookup: false, bind: `127.0.0.1:${slot.port}` }, publicTime: null,
        handshake: new HandshakeClient({ baseUrl: handshake.url, clock: { now: () => Date.now() } }),
        mainComputer: { watchSleep: false, monotonic: () => performance.now(), timings: LEASE_TIMINGS }, watch: () => () => {}, self: { name: slot.name, os: process.platform === "linux" ? "linux" : "macos" },
      },
      parts: {
        userHome: user,
        node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
        bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => slot.drivers.factory, defaultModel: () => ({ model: "winter-test/calls" }) },
        agents: false,
      },
    });
  } finally {
    if (was === undefined) delete process.env["MOSS_BOT_SOURCE"]; else process.env["MOSS_BOT_SOURCE"] = was;
  }
  running.push(daemon);
  await daemon.mossParts.ready;
  const app = await rpc(daemon.socketPath);
  expect((await app.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "test-app", features: [] }))["error"]).toBeUndefined();
  const terminal = await rpc(daemon.socketPath);
  expect((await terminal.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "cli", token: daemon.tokens.harness, clientName: "test-terminal", features: [] }))["error"]).toBeUndefined();
  expect((await terminal.request("events.subscribe", { areas: ["devices"] }))["error"]).toBeUndefined();
  return { daemon, slot, app, terminal };
}
type Engine = Awaited<ReturnType<typeof engine>>;

const wordsHeard = (c: Conn): string[] | undefined => c.heard
  .map((m) => (m["params"] ?? m) as Record<string, unknown>).map((p) => (p["event"] ?? p) as Record<string, unknown>)
  .find((ev) => ev["type"] === "pairing_changed" && ev["step"] === "words")?.["words"] as string[] | undefined;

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

/** The conversation as a person's client reads it on this engine: user messages and notes, oldest first, through both
 *  readers (they must agree). */
async function conversation(e: Engine): Promise<string[]> {
  const said = (events: Record<string, unknown>[]) => events.flatMap((x) => (x["type"] === "user_message" ? [String(x["text"])] : x["type"] === "note" ? [`note:${String(x["label"])}`] : []));
  const page = await e.app.request("bot.conversation", { id: "alpha", limit: 500 });
  if (page["error"] !== undefined) return [];
  const viaBot = said((page["result"] as { events: Record<string, unknown>[] }).events);
  const hist = await e.app.request("session.history", { id: "b_alpha", limit: 500 });
  const viaHistory = hist["error"] === undefined ? said((hist["result"] as { events: Record<string, unknown>[] }).events) : [];
  if (viaBot.join("\u0000") !== viaHistory.join("\u0000")) return [`DISAGREE bot.conversation=${JSON.stringify(viaBot)} session.history=${JSON.stringify(viaHistory)}`];
  return viaBot;
}

/** The person's message through an engine's own IPC before pairing, its turn ended at once. */
async function chat(e: Engine, text: string): Promise<void> {
  await until(`${text} sent`, async () => {
    const r = await e.app.request("session.send", { id: "b_alpha", message: { text, clientMessageId: `m-${text}` } });
    lastSeenText = JSON.stringify(r["error"] ?? "");
    return r["error"] === undefined ? true : undefined;
  }, 30_000);
  await until(`${text}'s turn`, () => {
    const d = e.slot.drivers.made.findLast((m) => m.ctx.sessionId === "b_alpha")?.driver;
    if (d?.running) { d.end({ text: `reply ${text}` }); return true; }
    return d?.turns.some((t) => (t.input as { text?: string }).text === text) ? true : undefined;
  }, 30_000);
}

const host = (e: Engine) => e.daemon.mossParts.bots()!.host;
const runsAlpha = (e: Engine) => e.daemon.mossParts.bots()?.bots.botsRunHere().includes("alpha") === true;

/** Two engines, each with its own conversation with alpha (`own` messages each), then paired, with `runner` made the main
 *  computer. While it settles, every engine's conversation is read again and again: each must hold every message it held
 *  (and every one that reached it) exactly once at every read. */
async function pairWithHistory(prefix: string, runnerName: Name, own: { Alpha: string[]; Beta: string[] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  const hs = startFakeHandshake({ registrationsPerMinute: 100 });
  services.push(hs);
  const slots: Record<Name, Slot> = {
    Alpha: { name: "Alpha", port: await freePort(), keys: new MossSecretStore({ home: join(root, "Alpha"), values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } }), drivers: new Drivers() },
    Beta: { name: "Beta", port: await freePort(), keys: new MossSecretStore({ home: join(root, "Beta"), values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } }), drivers: new Drivers() },
  };
  const engines: Record<Name, Engine> = { Alpha: await engine(root, slots.Alpha, hs), Beta: await engine(root, slots.Beta, hs) };
  for (const n of ["Alpha", "Beta"] as const) for (const t of own[n]) await chat(engines[n], t);
  const look = () => (["Alpha", "Beta"] as const).map((n) => `${n}: runs=${runsAlpha(engines[n])} head=${host(engines[n]).get("b_alpha") ? host(engines[n]).head("b_alpha") : "-"} earlier=${JSON.stringify(host(engines[n]).get("b_alpha") ? host(engines[n]).earlier("b_alpha").map((e) => ({ n: e.records, d: e.delivered !== undefined })) : [])}`).join("; ");
  const violations: string[] = [];
  /** One read of both conversations: what must be there, once each, is. */
  const sample = async (must: { Alpha: string[]; Beta: string[] }, off?: Name) => {
    for (const n of ["Alpha", "Beta"] as const) {
      if (n === off) continue;
      const c = await conversation(engines[n]);
      for (const t of must[n]) {
        const k = c.filter((x) => x === t).length;
        if (k !== 1) violations.push(`${n} showed ${JSON.stringify(t)} ${k} time(s) at ${Date.now()}: ${JSON.stringify(c)} (${look()})`);
      }
      if (c.some((x) => x.startsWith("DISAGREE"))) violations.push(`${n}: ${c[0]}`);
    }
  };
  await sample(own);
  await pairEngines(engines.Alpha, engines.Beta);
  await until("the group's lease scope on both", () => ((["Alpha", "Beta"] as const).every((n) => engines[n].daemon.mossParts.links()!.registry.group() !== undefined && engines[n].daemon.mossParts.links()!.main!.lease.hasScope()) ? true : undefined));
  await engines[runnerName].daemon.mossParts.links()!.main!.coordinator.chooseSelf();
  return { root, hs, slots, engines, look, violations, sample };
}

/** One "Earlier on X" note in the conversation, X one of the two, with X's own records after it and the other's before. */
function expectOneNote(c: string[], own: { Alpha: string[]; Beta: string[] }): void {
  const notes = c.filter((t) => t.startsWith("note:Earlier on "));
  expect(notes).toHaveLength(1);
  const late = notes[0]!.slice("note:Earlier on ".length) as Name;
  expect(["Alpha", "Beta"]).toContain(late);
  const at = c.indexOf(notes[0]!);
  for (const t of own[late]) expect(c.indexOf(t)).toBeGreaterThan(at);
  for (const t of own[late === "Alpha" ? "Beta" : "Alpha"]) expect(c.indexOf(t)).toBeLessThan(at);
}

const other = (n: Name): Name => (n === "Alpha" ? "Beta" : "Alpha");

describe.skipIf(!built || process.platform === "win32")("two paired engines keep the whole conversation in view (lane G3)", () => {
  for (const runner of ["Alpha", "Beta"] as const) {
    test(`a) and b) each had its own history, then they pair and ${runner} runs the bot: both conversations show every record at every read, before, during and after delivery, and the other's records land on ${runner} with no message sent`, async () => {
      const own = { Alpha: ["alpha-own-1", "alpha-own-2"], Beta: ["beta-own-1", "beta-own-2"] };
      const p = await pairWithHistory(`moss-g3-a-${runner}-`, runner, own);
      const rest = other(runner);
      try {
        // Until the late copies have come back to the other computer: every read keeps each engine's own records once.
        await until("the other's records on the runner and back again", async () => {
          lastSeenText = p.look();
          await p.sample(own);
          const onRunner = await conversation(p.engines[runner]);
          const onRest = await conversation(p.engines[rest]);
          const all = [...own.Alpha, ...own.Beta];
          return all.every((t) => onRunner.includes(t) && onRest.includes(t)) && (["Alpha", "Beta"] as const).every((n) => host(p.engines[n]).shownEarlier("b_alpha").length === 0) ? true : undefined;
        }, 150_000);
        const all = [...own.Alpha, ...own.Beta];
        await p.sample({ Alpha: all, Beta: all });
        const onRunner = await conversation(p.engines[runner]);
        const onRest = await conversation(p.engines[rest]);
        console.log(`[g3 a ${runner}] runner: ${JSON.stringify(onRunner)}; other: ${JSON.stringify(onRest)}; ${p.look()}`);
        // The same conversation on both: the runner's own, then the other's behind one note naming it.
        expect(onRest).toEqual(onRunner);
        // One note, over the records of the computer whose log parted (which one ran the bot when the logs were compared is
        // the lease's: these rows don't say which); the other's records before it.
        expectOneNote(onRunner, own);
        // No message was sent after the pairing: the drivers ran no turn for any of the other's records.
        for (const n of ["Alpha", "Beta"] as const) expect(p.slots[n].drivers.made.flatMap((m) => m.driver.turns).filter((t) => own[other(n)].includes((t.input as { text?: string }).text ?? ""))).toHaveLength(0);
        expect(p.violations).toEqual([]);
      } finally {
        for (const n of ["Alpha", "Beta"] as const) { p.engines[n].app.close(); p.engines[n].terminal.close(); }
      }
    });
  }

  for (const restarting of ["runner", "other"] as const) {
    test(`d) the ${restarting} restarts between set-aside and delivery: nothing is lost and nothing is shown twice, on either environment`, async () => {
      const runner: Name = "Beta";
      const rest = other(runner);
      const own = { Alpha: ["alpha-d-1"], Beta: ["beta-d-1"] };
      const p = await pairWithHistory(`moss-g3-d-${restarting}-`, runner, own);
      const who: Name = restarting === "runner" ? runner : rest;
      try {
        // As soon as the other computer has set its records aside, the restarting one stops (delivery may or may not have
        // happened yet; the rows hold either way) and starts again on the same home.
        await until("one environment's records set aside", async () => {
          lastSeenText = p.look();
          await p.sample(own);
          return (["Alpha", "Beta"] as const).some((n) => host(p.engines[n]).get("b_alpha") !== undefined && host(p.engines[n]).earlier("b_alpha").length > 0) ? true : undefined;
        }, 150_000);
        const before = p.look();
        const e = p.engines[who];
        e.app.close();
        e.terminal.close();
        await e.daemon.stop();
        running.splice(running.indexOf(e.daemon), 1);
        // While it is off, the computer still on shows everything it held.
        const on = other(who);
        await p.sample({ Alpha: on === "Alpha" ? own.Alpha : [], Beta: on === "Beta" ? own.Beta : [] }, who);
        p.engines[who] = await engine(p.root, p.slots[who], p.hs);
        await until(`${who}'s bot side again`, () => p.engines[who].daemon.mossParts.bots());
        const all = [...own.Alpha, ...own.Beta];
        await until("every record on both, once", async () => {
          lastSeenText = p.look();
          await p.sample(own);
          const a = await conversation(p.engines.Alpha);
          const b = await conversation(p.engines.Beta);
          return all.every((t) => a.includes(t) && b.includes(t)) && (["Alpha", "Beta"] as const).every((n) => host(p.engines[n]).shownEarlier("b_alpha").length === 0) ? true : undefined;
        }, 150_000);
        await p.sample({ Alpha: all, Beta: all });
        console.log(`[g3 d ${restarting}] stopped at: ${before}; now: ${p.look()}`);
        expect(await conversation(p.engines.Alpha)).toEqual(await conversation(p.engines.Beta));
        expectOneNote(await conversation(p.engines[runner]), own);
        expect(p.violations).toEqual([]);
      } finally {
        for (const n of ["Alpha", "Beta"] as const) { p.engines[n].app.close(); p.engines[n].terminal.close(); }
      }
    });
  }

  for (const runner of ["Alpha", "Beta"] as const) {
    test(`c) two fresh installs pair (${runner} runs the bot): no "Earlier on" note anywhere, and nothing late in either log`, async () => {
      const p = await pairWithHistory(`moss-g3-c-${runner}-`, runner, { Alpha: [], Beta: [] });
      try {
        // Settled: the other has taken the runner's log (and set its own opening aside, or held nothing of its own).
        await until("one log on both", async () => {
          lastSeenText = p.look();
          const [a, b] = [host(p.engines.Alpha), host(p.engines.Beta)];
          return a.get("b_alpha") && b.get("b_alpha") && a.head("b_alpha") === b.head("b_alpha") && runsAlpha(p.engines[runner]) ? true : undefined;
        }, 150_000);
        // Long enough for a set-aside run to have been sent and taken, had it been.
        await Bun.sleep(5_000);
        for (const n of ["Alpha", "Beta"] as const) {
          const c = await conversation(p.engines[n]);
          console.log(`[g3 c ${runner}] ${n}: ${JSON.stringify(c)}`);
          expect(c.some((t) => t.startsWith("note:Earlier on"))).toBe(false);
          // Nothing delivered late (`appendLate`'s records name where they came from). A copy taken from a record written
          // under an earlier lease is marked late too (`ingest`), which says nothing about delivery: not counted.
          const delivered = host(p.engines[n]).history("b_alpha").filter((r) => (r as { lateFrom?: unknown }).lateFrom !== undefined);
          expect(delivered.map((r) => ({ seq: r.seq, type: r.type }))).toEqual([]);
        }
        expect(p.violations).toEqual([]);
      } finally {
        for (const n of ["Alpha", "Beta"] as const) { p.engines[n].app.close(); p.engines[n].terminal.close(); }
      }
    });
  }
});
