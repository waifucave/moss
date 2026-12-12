// A record bot's definition on the person's paired computers (lead L12, lane KS6): two computers' bot sides on their own
// temp homes, linked on the in-memory network, each with its bots' sync (sync/bots.ts) on the signed record stream. Studio
// runs the bots (the lease, as main-computer.ts reads it); the runner's bot conversations reach the other computer as the
// sessions' sync leaves them (mirrored here by the runner's tap into the other's `ingest`), and the person's message from the
// other computer is relayed to the runner as the daemon relays it.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SESSIONS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import type { NoticeInput } from "../../engine-notices/store";
import type { MainComputer } from "../../bots/main-computer";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { BotRecordStore, instructionsFile } from "../../bots/records";
import { INSTRUCTIONS_MAX_CHARS } from "../../bots/plugin-bot";
import { mountPeerUserMessageDoor, peerSessionMethods, sessionsMethods } from "../../bots/rpc";
import { linkBotRelay, linkDeliverySender, outboxRelay } from "../../links/bot-relay";
import { LinkOutbox } from "../../links/outbox";
import { makeLinkCluster } from "../../links/testing";
import { BOTS_FILE, KEPT_DIR, startBotSync, type BotSync } from "../bots";

setDefaultTimeout(30_000);
const wall = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
  removeTemps();
});

/** Both computers agree the bots run on Studio. */
const runsOn = (runner: string) => (self: string): MainComputer => ({
  self, runner: () => runner, main: () => runner, runsHere: () => self === runner, epoch: () => undefined, release: async () => {}, watch: () => () => {},
});

const theApp: Caller = { kind: "user", client: "app" };

async function until(what: string, done: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await done())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(10);
  }
}

type Name = "Studio" | "Laptop";

async function computers(o: { linked?: boolean } = {}) {
  const names: Name[] = ["Studio", "Laptop"];
  const c = await makeLinkCluster(names, { clock: wall, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
  stops.push(() => c.close());
  const clock = new FakeClock();
  let now = Date.UTC(2026, 11, 12, 9);
  const tick = () => (now += 1_000);
  const side = async (name: Name) => {
    const dev = c.devices.get(name)!;
    const home = tempDir();
    const outbox = new LinkOutbox({
      dir: join(home, "run", "outbox"), now: () => wall.now(), retryFirstMs: 30, retryMaxMs: 100, answerWaitMs: 2_000, offlineWindowMs: 300,
      send: linkDeliverySender({ transport: dev.transport, registry: dev.registry, self: () => name }),
      watchLinks: (fn) => dev.transport.watch((v) => { if (v.up) { const n = dev.registry.get(v.peer)?.computer; if (n) fn(n); } }),
    });
    stops.push(() => outbox.close());
    const relay = outboxRelay(linkBotRelay({ transport: dev.transport, registry: dev.registry, self: () => name }), outbox);
    const b = await boot({ home, clock, computer: name, plugins: [], botSource: "records", main: runsOn("Studio")(name), relay, modelOffer: () => "offered" });
    stops.push(() => b.shutdown());
    const methods = sessionsMethods({ home, computer: name, bots: b.bots, host: b.host, clock, localDevice: dev.id });
    const peer = peerSessionMethods({ bots: b.bots, host: b.host, clock: wall, devices: dev.registry });
    stops.push(mountPeerUserMessageDoor(dev.transport, dev.registry, peer));
    const notices: NoticeInput[] = [];
    const logs: string[] = [];
    const sync: BotSync = await startBotSync({
      home, records: b.bots.records!, bots: b.bots, self: dev.id, key: dev.key, secrets: new MemorySecretStore(), transport: dev.transport,
      devices: dev.registry, now: () => now, notices: { add: (n) => notices.push(n) }, scanEveryMs: 0, log: (l) => logs.push(l),
    });
    stops.push(() => sync.stop());
    const call = (method: string, params: unknown) => b.side.methods({ localDevice: dev.id })[method]!(params, { caller: theApp } as never) as Promise<Record<string, unknown>>;
    return { ...b, name, dev, home, methods, sync, notices, logs, call };
  };
  const studio = await side("Studio");
  const laptop = await side("Laptop");
  // The sessions' sync, as far as these rows need it: what Studio (the runner) records in a bot's conversation reaches Laptop.
  stops.push(studio.host.tap(({ view, record }) => {
    if (view.kind !== "bot") return;
    try { laptop.host.ingest(view, [record], { from: studio.dev.id, late: false }); } catch { /* a gap: the next row's whole copy fills it */ }
  }));
  const copyAll = () => {
    for (const v of studio.host.list({ kind: "bot" })) laptop.host.ingest(v, studio.host.history(v.id), { from: studio.dev.id, late: false });
  };
  const link = () => studio.dev.transport.connect(laptop.dev.id);
  if (o.linked !== false) await link();
  return { c, studio, laptop, link, tick, copyAll };
}

const listed = (s: { bots: { list(): { id: string }[] } }, id: string) => s.bots.list().some((v) => v.id === id);
/** A bot's instructions file on a computer, or undefined while it isn't there. */
const instructionsOn = (s: { home: string }, id: string): string | undefined => {
  try { return readFileSync(instructionsFile(s.home, id), "utf8"); } catch { return undefined; }
};
const sendFrom = (s: { methods: Record<string, (p: unknown, ctx: { caller: Caller }) => Promise<unknown>> }, id: string, text: string, clientMessageId: string) =>
  s.methods[SESSIONS_METHODS.sessionSend.name]!({ id, message: { text, clientMessageId } }, { caller: theApp }) as Promise<{ seq: number }>;
const spoken = (s: { drivers: { made: { ctx: { sessionId: string }; driver: { turns: { input: unknown }[] } }[] } }, session: string) =>
  s.drivers.made.filter((m) => m.ctx.sessionId === session).flatMap((m) => m.driver.turns.map((t) => (t.input as { text: string }).text));

describe("a record bot's definition on the person's two computers", () => {
  test("a bot made on the computer running the bots is listed on the other, whose message to it is taken and runs there; the other's copy of its conversation is the runner's, record for record", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "You keep the notes." })).bot as { id: string; mainSession: string };
    await until("Nova listed on Laptop", () => listed(w.laptop, made.id));
    expect(instructionsOn(w.laptop, made.id)).toBe("You keep the notes.");
    console.log(`[made on the runner] Laptop lists ${w.laptop.bots.list().map((v) => v.id).join(",")}`);
    const r = await sendFrom(w.laptop, made.mainSession, "hello from the laptop", "m-nova-1");
    expect(typeof r.seq).toBe("number");
    await until("the turn on Studio", async () => { await flush(); return spoken(w.studio, made.mainSession).includes("hello from the laptop"); });
    expect(spoken(w.laptop, made.mainSession)).toEqual([]);
    // Laptop wrote nothing of its own into the conversation (no ready, no greeting): every record it holds is Studio's.
    const held = w.laptop.host.history(made.mainSession);
    expect(held.length).toBeGreaterThan(0);
    expect(held.every((x) => (x as { copiedFrom?: string }).copiedFrom === w.studio.dev.id)).toBe(true);
  });

  test("a bot made on the computer that doesn't run the bots takes the person's message there: it runs on the runner", async () => {
    const w = await computers();
    const made = (await w.laptop.call("bot.create", { name: "Made on the laptop", instructions: "You were made on the laptop." })).bot as { id: string; mainSession: string };
    await until("the bot on Studio", () => listed(w.studio, made.id));
    expect(w.studio.bots.records!.record(made.id)?.madeBy).toEqual({ kind: "user" });
    await until("its conversation on Laptop, from Studio", () => listed(w.laptop, made.id));
    await sendFrom(w.laptop, made.mainSession, "hello to the laptop's bot", "m-laptop-1");
    await until("the turn on Studio", async () => { await flush(); return spoken(w.studio, made.mainSession).includes("hello to the laptop's bot"); });
    expect(spoken(w.laptop, made.mainSession)).toEqual([]);
    expect(w.laptop.host.history(made.mainSession).every((x) => (x as { copiedFrom?: string }).copiedFrom === w.studio.dev.id)).toBe(true);
  });

  test("a bot made while the two weren't linked crosses when they link, under the same id", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Offline", instructions: "Made while apart.", model: "acme/somewhere-else" })).bot as { id: string };
    await w.laptop.sync.stream.changed(made.id);
    expect(listed(w.studio, made.id)).toBe(false);
    await w.link();
    await until("Offline on Studio", () => w.studio.bots.records!.has(made.id));
    // A model this computer may not offer is kept as it is.
    expect(w.studio.bots.records!.record(made.id)?.model).toBe("acme/somewhere-else");
    expect(instructionsOn(w.studio, made.id)).toBe("Made while apart.");
  });

  test("a rename and an edit of the instructions arrive on the other computer", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "First words." })).bot as { id: string };
    await until("Nova on Laptop", () => w.laptop.bots.records!.has(made.id));
    w.tick();
    await w.studio.call("bot.edit", { id: made.id, patch: { name: "Nova Prime" } });
    await until("the new name on Laptop", () => w.laptop.bots.records!.get(made.id)?.name === "Nova Prime");
    w.tick();
    // The bot's own edit (a plain write, no event): found by the stream's look.
    writeFileSync(instructionsFile(w.studio.home, made.id), "Second words.");
    await w.studio.sync.stream.scan();
    await until("the new instructions on Laptop", () => instructionsOn(w.laptop, made.id) === "Second words.");
    expect(w.laptop.bots.records!.get(made.id)?.id).toBe(made.id);
  });

  test("an archive arrives as an archive (nothing deleted), and bringing it back arrives after it", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "Kept." })).bot as { id: string };
    await until("Nova on Laptop", () => listed(w.laptop, made.id));
    w.tick();
    await w.studio.call("bot.remove", { id: made.id });
    await until("archived on Laptop", () => w.laptop.bots.records!.archived().some((a) => a.id === made.id));
    expect(w.laptop.bots.records!.has(made.id)).toBe(false);
    expect(listed(w.laptop, made.id)).toBe(false);
    expect(existsSync(join(w.laptop.home, "archive", "bots", made.id, "bot", "instructions", "instructions.md"))).toBe(true);
    w.tick();
    await w.studio.call("bot.restore", { id: made.id });
    await until("back on Laptop", () => w.laptop.bots.records!.has(made.id));
    expect(w.laptop.bots.records!.archived().some((a) => a.id === made.id)).toBe(false);
    expect(instructionsOn(w.laptop, made.id)).toBe("Kept.");
  });

  test("the same bot made on both before they met: the later one is kept, this computer's replaced instructions are kept in a file, and the person is told once", async () => {
    const w = await computers({ linked: false });
    const s = (await w.studio.call("bot.create", { name: "Nova", instructions: "Studio's own words." })).bot as { id: string };
    await w.studio.sync.stream.changed(s.id);
    w.tick();
    const l = (await w.laptop.call("bot.create", { name: "Nova", instructions: "Laptop's own words." })).bot as { id: string };
    await w.laptop.sync.stream.changed(l.id);
    expect(l.id).toBe(s.id);
    await w.link();
    await until("Studio takes Laptop's later one", () => instructionsOn(w.studio, s.id) === "Laptop's own words.");
    const keptDir = join(w.studio.home, "bots", s.id, KEPT_DIR);
    await until("the kept file", () => existsSync(keptDir) && readdirSync(keptDir).length === 1);
    const [kept] = readdirSync(keptDir);
    expect(readFileSync(join(keptDir, kept!), "utf8")).toBe("Studio's own words.");
    expect(w.studio.notices.map((n) => n.kind)).toEqual(["bot-instructions-kept"]);
    console.log(`[first meeting] Studio's notice: ${w.studio.notices[0]!.text}`);
    expect(w.studio.notices[0]!.text).toContain(`bots/${s.id}/${KEPT_DIR}/${kept}`);
    // The one that was kept keeps nothing.
    expect(existsSync(join(w.laptop.home, "bots", s.id, KEPT_DIR))).toBe(false);
    expect(w.laptop.notices).toEqual([]);
    // In step now: a later edit on Studio is plain last-writer-wins, no copy and no second notice anywhere.
    w.tick();
    await w.studio.call("bot.edit", { id: s.id, patch: { instructions: "Studio's later words." } });
    await until("Laptop takes the later edit", () => instructionsOn(w.laptop, s.id) === "Studio's later words.");
    w.tick();
    await w.laptop.call("bot.edit", { id: s.id, patch: { instructions: "Laptop's later words." } });
    await until("Studio takes the next edit", () => instructionsOn(w.studio, s.id) === "Laptop's later words.");
    expect(readdirSync(keptDir)).toHaveLength(1);
    expect(existsSync(join(w.laptop.home, "bots", s.id, KEPT_DIR))).toBe(false);
    expect(w.studio.notices).toHaveLength(1);
    expect(w.laptop.notices).toEqual([]);
  });

  test("an instructions file that can't be read, or isn't there, is sent as nothing: neither computer's instructions are blanked", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "Real words." })).bot as { id: string };
    await until("Nova on Laptop", () => instructionsOn(w.laptop, made.id) === "Real words.");
    const before = w.studio.sync.stream.meta(made.id);
    // Studio's file grows past what is ever read (a turn takes it as empty): unreadable for the sync.
    const file = instructionsFile(w.studio.home, made.id);
    const big = "x".repeat(INSTRUCTIONS_MAX_CHARS * 4 + 1);
    writeFileSync(file, big);
    w.tick();
    await w.studio.sync.stream.scan();
    await w.studio.sync.stream.changed(made.id);
    expect(w.studio.sync.stream.meta(made.id)).toEqual(before);
    expect(w.studio.logs.some((l) => l.includes(`${made.id} can't be read here`))).toBe(true);
    // A turn there still takes it as empty, as before.
    expect(w.studio.bots.records!.instructions(made.id)).toBe("");
    // Then it isn't there at all (a save cut in the middle).
    rmSync(file);
    w.tick();
    await w.studio.sync.stream.scan();
    expect(w.studio.sync.stream.meta(made.id)).toEqual(before);
    await Bun.sleep(100);
    expect(instructionsOn(w.laptop, made.id)).toBe("Real words.");
    expect(w.laptop.sync.stream.meta(made.id)).toEqual(before);
    // Nothing of a value is in the stream's state file.
    const state = readFileSync(join(w.studio.home, "sync", `${BOTS_FILE}.json`), "utf8");
    expect(state.includes("Real words.")).toBe(false);
  });

  test("a bot made on the computer that doesn't run the bots while the runner is out of reach: its record is there at once; its conversation, and its line in the bots' list, come from the runner once they link", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    expect(w.laptop.bots.records!.has(made.id)).toBe(true);
    const listedBefore = listed(w.laptop, made.id);
    const sent = await sendFrom(w.laptop, made.mainSession, "too early", "m-apart-0").then(() => "taken", (e: unknown) => `refused: ${(e as Error).message}`);
    console.log(`[apart] before the link: bot.list has it: ${listedBefore}; session.send: ${sent}`);
    expect(listedBefore).toBe(false);
    expect(sent.startsWith("refused")).toBe(true);
    await w.link();
    await until("its conversation on Laptop, from Studio", () => listed(w.laptop, made.id));
    await sendFrom(w.laptop, made.mainSession, "hello once linked", "m-apart-1");
    await until("the turn on Studio", async () => { await flush(); return spoken(w.studio, made.mainSession).includes("hello once linked"); });
  });
});

describe("the record store's side", () => {
  test("a bot adopted where its memory's sync already made its folder keeps its own id, and the memory stays", async () => {
    const home = tempDir();
    mkdirSync(join(home, "bots", "nova", "memory"), { recursive: true });
    writeFileSync(join(home, "bots", "nova", "memory", "notes.md"), "from the other computer");
    const store = new BotRecordStore({ home, clock: new FakeClock() });
    const v = store.adopt("nova", { name: "Nova", madeBy: { kind: "user" }, model: "acme/elsewhere", instructions: "Hers." });
    expect(v.id).toBe("nova");
    expect(store.list().map((x) => x.id)).toEqual(["nova"]);
    expect(store.record("nova")?.model).toBe("acme/elsewhere");
    expect(readFileSync(join(home, "bots", "nova", "memory", "notes.md"), "utf8")).toBe("from the other computer");
    expect(store.syncedInstructions("nova")).toBe("Hers.");
    // Taken again: an id held here is never adopted twice.
    expect(() => store.adopt("nova", { name: "Nova", madeBy: { kind: "user" }, instructions: "" })).toThrow();
  });
});
