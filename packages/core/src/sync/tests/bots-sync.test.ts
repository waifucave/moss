// A record bot's definition on the person's paired computers (lead L12, lane KS6): two computers' bot sides on their own
// temp homes, linked on the in-memory network, each with its bots' sync (sync/bots.ts) on the signed record stream. Studio
// runs the bots (the lease, as main-computer.ts reads it); the runner's bot conversations reach the other computer as the
// sessions' sync leaves them (mirrored here by the runner's tap into the other's `ingest`), and the person's message from the
// other computer is relayed to the runner as the daemon relays it.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SESSIONS_METHODS, SessionView, type Caller } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import type { NoticeInput } from "../../engine-notices/store";
import type { MainComputer } from "../../bots/main-computer";
import { boot, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { BotRecordStore, instructionsFile, recordFile } from "../../bots/records";
import { completeFace } from "../../bots/face";
import { INSTRUCTIONS_MAX_CHARS } from "../../bots/plugin-bot";
import { mountPeerUserMessageDoor, peerSessionMethods, sessionsMethods } from "../../bots/rpc";
import { linkBotRelay, linkDeliverySender, outboxRelay } from "../../links/bot-relay";
import { LinkOutbox } from "../../links/outbox";
import { makeLinkCluster } from "../../links/testing";
import { BOT_VALUE_BYTES, BOTS_FILE, KEPT_DIR, KEPT_MAX, keepReplacedInstructions, startBotSync, type BotSync } from "../bots";
import { RECORD_LIMITS } from "../record-stream";
import { tombstoneBot } from "../../deletion/tombstones";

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

/** `defaultBot`: each computer's move offers the default bot, as a fresh home's does. `secrets`: a computer's store for the
 *  stream's key, given with no status events (so an unlock brings no catch-up of its own). */
async function computers(o: { linked?: boolean; defaultBot?: boolean; secrets?: Partial<Record<Name, MemorySecretStore>>; ahead?: Partial<Record<Name, number>>; homes?: Partial<Record<Name, string>> } = {}) {
  const names: Name[] = ["Studio", "Laptop"];
  const c = await makeLinkCluster(names, { clock: wall, transport: { failFastMs: 100, dialTimeoutMs: 200 } });
  stops.push(() => c.close());
  const clock = new FakeClock();
  let now = Date.UTC(2026, 11, 12, 9);
  const tick = () => (now += 1_000);
  // Each computer's own secret store, kept across a restart as its keychain is (the stream's key lives there).
  const keys: Partial<Record<Name, MemorySecretStore>> = {};
  /** One computer on `home` (a new one by default); `stop()` shuts it down as a quit does, its link left as it is. */
  const side = async (name: Name, at?: string) => {
    const dev = c.devices.get(name)!;
    const home = at ?? o.homes?.[name] ?? tempDir();
    const mine: (() => unknown)[] = [];
    let stopped = false;
    const stop = async () => {
      if (stopped) return;
      stopped = true;
      for (const x of mine.reverse()) await x();
    };
    stops.push(stop);
    const outbox = new LinkOutbox({
      dir: join(home, "run", "outbox"), now: () => wall.now(), retryFirstMs: 30, retryMaxMs: 100, answerWaitMs: 2_000, offlineWindowMs: 300,
      send: linkDeliverySender({ transport: dev.transport, registry: dev.registry, self: () => name }),
      watchLinks: (fn) => dev.transport.watch((v) => { if (v.up) { const n = dev.registry.get(v.peer)?.computer; if (n) fn(n); } }),
    });
    mine.push(() => outbox.close());
    const relay = outboxRelay(linkBotRelay({ transport: dev.transport, registry: dev.registry, self: () => name }), outbox);
    const b = await boot({ home, clock, computer: name, plugins: [], botSource: "records", main: runsOn("Studio")(name), relay, modelOffer: () => "offered", ...(o.defaultBot === true ? { defaultBot: true } : {}) });
    mine.push(() => b.shutdown());
    const methods = sessionsMethods({ home, computer: name, bots: b.bots, host: b.host, clock, localDevice: dev.id });
    const peer = peerSessionMethods({ bots: b.bots, host: b.host, clock: wall, devices: dev.registry });
    mine.push(mountPeerUserMessageDoor(dev.transport, dev.registry, peer));
    const notices: NoticeInput[] = [];
    const logs: string[] = [];
    const sync: BotSync = await startBotSync({
      home, records: b.bots.records!, bots: b.bots, self: dev.id, key: dev.key, secrets: o.secrets?.[name] === undefined ? (keys[name] ??= new MemorySecretStore()) : { get: (r) => o.secrets![name]!.get(r), set: (r, v, opts) => o.secrets![name]!.set(r, v, opts) }, transport: dev.transport,
      devices: dev.registry, now: () => now + (o.ahead?.[name] ?? 0), notices: { add: (n) => notices.push(n) }, conflictBurstMs: 100, scanEveryMs: 0, log: (l) => logs.push(l),
    });
    mine.push(() => sync.stop());
    const call = (method: string, params: unknown) => b.side.methods({ localDevice: dev.id })[method]!(params, { caller: theApp } as never) as Promise<Record<string, unknown>>;
    return { ...b, name, dev, home, methods, sync, notices, logs, call, stop };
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
  /** `name` quit and started again on its own home (the same link): the new computer's side. */
  const restart = async (was: Awaited<ReturnType<typeof side>>) => {
    await was.stop();
    return side(was.name, was.home);
  };
  return { c, studio, laptop, link, tick, copyAll, restart };
}

const listed = (s: { bots: { list(): { id: string }[] } }, id: string) => s.bots.list().some((v) => v.id === id);
/** A home as an earlier build left it: a bot's record with no face (its look was its name's, worked out where drawn). */
function olderHome(id: string, name: string, instructions: string): string {
  const home = tempDir();
  mkdirSync(join(home, "bots", id, "instructions"), { recursive: true });
  mkdirSync(join(home, "bots", id, "memory"), { recursive: true });
  writeFileSync(instructionsFile(home, id), instructions);
  writeFileSync(recordFile(home, id), JSON.stringify({ record: 1, id, name, madeBy: { kind: "user" }, createdAt: Date.UTC(2026, 10, 1) }, null, 2));
  return home;
}
/** A home as a newer build left it: a bot whose record carries a face trait and a record field this build does not know. */
function newerHome(id: string, name: string, instructions: string): string {
  const home = tempDir();
  mkdirSync(join(home, "bots", id, "instructions"), { recursive: true });
  mkdirSync(join(home, "bots", id, "memory"), { recursive: true });
  writeFileSync(instructionsFile(home, id), instructions);
  writeFileSync(recordFile(home, id), JSON.stringify({ record: 1, id, name, face: { shape: "cup", glow: 3 }, futureField: { x: 1 }, madeBy: { kind: "user" }, createdAt: Date.UTC(2026, 10, 1) }, null, 2));
  return home;
}
/** A bot's instructions file on a computer, or undefined while it isn't there. */
const instructionsOn = (s: { home: string }, id: string): string | undefined => {
  try { return readFileSync(instructionsFile(s.home, id), "utf8"); } catch { return undefined; }
};
const sendFrom = (s: { methods: Record<string, (p: unknown, ctx: { caller: Caller }) => Promise<unknown>> }, id: string, text: string, clientMessageId: string) =>
  s.methods[SESSIONS_METHODS.sessionSend.name]!({ id, message: { text, clientMessageId } }, { caller: theApp }) as Promise<{ seq: number }>;
const spoken = (s: { drivers: { made: { ctx: { sessionId: string }; driver: { turns: { input: unknown }[] } }[] } }, session: string) =>
  s.drivers.made.filter((m) => m.ctx.sessionId === session).flatMap((m) => m.driver.turns.map((t) => (t.input as { text: string }).text));

describe("a record bot's definition on the person's two environments", () => {
  test("a bot made on the environment running the bots is listed on the other, whose message to it is taken and runs there; the other's copy of its conversation is the runner's, record for record", async () => {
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

  test("a bot made on the environment that doesn't run the bots takes the person's message there: it runs on the runner", async () => {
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

  test("a rename and an edit of the instructions arrive on the other environment", async () => {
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

  test("a bot's look, stored when it was made, is the same on the other environment, and a rename there keeps it on both", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova" })).bot as { id: string; face: Record<string, string> };
    expect(Object.keys(made.face).sort()).toEqual(["color", "eyes", "seed", "shape", "temper"]);
    await until("Nova on Laptop", () => w.laptop.bots.records!.has(made.id));
    expect(w.laptop.bots.records!.get(made.id)!.face).toEqual(made.face);
    w.tick();
    await w.laptop.call("bot.edit", { id: made.id, patch: { name: "Orbit" } });
    await until("the new name on Studio", () => w.studio.bots.records!.get(made.id)?.name === "Orbit");
    expect(w.studio.bots.records!.get(made.id)!.face).toEqual(made.face);
    expect(w.laptop.bots.records!.get(made.id)!.face).toEqual(made.face);
  });

  test("a bot whose record carries fields this build does not know crosses unchanged, and an edit on the other computer comes back with them", async () => {
    const w = await computers({ homes: { Studio: newerHome("nova", "Nova", "First words.") } });
    await until("Nova on Laptop", () => w.laptop.bots.records!.has("nova"));
    const onLaptop = JSON.parse(readFileSync(recordFile(w.laptop.home, "nova"), "utf8")) as { face?: unknown; futureField?: unknown };
    expect(onLaptop.futureField).toEqual({ x: 1 });
    expect(onLaptop.face).toEqual({ shape: "cup", glow: 3 });
    w.tick();
    await w.laptop.call("bot.edit", { id: "nova", patch: { greeting: "Hello from Laptop." } });
    await until("the edit on Studio", () => w.studio.bots.records!.record("nova")?.greeting === "Hello from Laptop.");
    const onStudio = JSON.parse(readFileSync(recordFile(w.studio.home, "nova"), "utf8")) as { face?: Record<string, unknown>; futureField?: unknown; greeting?: string };
    console.log(`[newer fields] after the round trip: futureField ${JSON.stringify(onStudio.futureField)}; face ${JSON.stringify(onStudio.face)}`);
    expect(onStudio.futureField).toEqual({ x: 1 });
    expect(onStudio.face?.glow).toBe(3);
    expect(onStudio.greeting).toBe("Hello from Laptop.");
  });

  test("an unfamiliar face choice is drawn from the name but goes back unchanged with a different pin", async () => {
    const home = newerHome("nova", "Nova", "First words.");
    const path = recordFile(home, "nova"), record = JSON.parse(readFileSync(path, "utf8"));
    record.face.eyes = "later";
    writeFileSync(path, JSON.stringify(record));
    const w = await computers({ homes: { Studio: home } });
    await until("Nova on Laptop", () => w.laptop.bots.records!.has("nova"));
    expect(w.laptop.bots.records!.get("nova")?.face?.eyes).not.toBe("later");
    w.tick();
    await w.laptop.call("bot.edit", { id: "nova", patch: { face: { color: "mint" } } });
    await until("the edit on Studio", () => w.studio.bots.records!.record("nova")?.face?.color === "mint");
    expect(JSON.parse(readFileSync(path, "utf8")).face).toMatchObject({ shape: "cup", glow: 3, eyes: "later", color: "mint" });
  });

  test("an earlier build's bot keeps its change time through the first start on this build: its look is shown, never written", async () => {
    const w = await computers({ homes: { Studio: olderHome("nova", "Nova", "First words.") } });
    await until("Nova's version on Studio", () => w.studio.sync.stream.meta("nova") !== undefined);
    const file = readFileSync(recordFile(w.studio.home, "nova"), "utf8");
    const version = w.studio.sync.stream.meta("nova");
    expect(w.studio.bots.records!.get("nova")!.face).toEqual(completeFace("Nova"));
    expect(w.studio.bots.records!.record("nova")!.face).toBeUndefined();
    w.tick();
    const again = await w.restart(w.studio);
    await again.sync.stream.scan();
    expect(again.sync.stream.meta("nova")).toEqual(version);
    expect(readFileSync(recordFile(again.home, "nova"), "utf8")).toBe(file);
    expect(again.bots.records!.get("nova")!.face).toEqual(completeFace("Nova"));
  });

  test("an earlier build's bot on both computers: an edit made on one while the other was off survives the other's first start on this build, and both show the same look", async () => {
    const w = await computers({ homes: { Studio: olderHome("nova", "Nova", "First words."), Laptop: olderHome("nova", "Nova", "First words.") } });
    // In step: both hold the same version of it.
    await until("one version of Nova on both", () => {
      const a = w.studio.sync.stream.meta("nova"), b = w.laptop.sync.stream.meta("nova");
      return a !== undefined && b !== undefined && a.ts === b.ts && a.by === b.by;
    });
    await w.studio.stop();
    w.tick();
    // Studio is off: the person edits Nova's instructions on Laptop.
    await w.laptop.call("bot.edit", { id: "nova", patch: { instructions: "Second words." } });
    await until("Laptop's version", () => w.laptop.sync.stream.meta("nova")?.by === w.laptop.dev.id);
    w.tick();
    const studio = await w.restart(w.studio);
    await until("the edit on Studio", () => instructionsOn(studio, "nova") === "Second words.");
    await studio.sync.stream.scan();
    await Bun.sleep(100);
    expect(instructionsOn(studio, "nova")).toBe("Second words.");
    expect(instructionsOn(w.laptop, "nova")).toBe("Second words.");
    expect(studio.sync.stream.meta("nova")?.by).toBe(w.laptop.dev.id);
    expect(w.laptop.sync.stream.meta("nova")?.by).toBe(w.laptop.dev.id);
    expect(studio.bots.records!.get("nova")!.face).toEqual(completeFace("Nova"));
    expect(w.laptop.bots.records!.get("nova")!.face).toEqual(completeFace("Nova"));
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

  test("a bot whose folder the disk can't open when an environment starts isn't archived on the other", async () => {
    const w = await computers();
    const made = (await w.laptop.call("bot.create", { name: "Nova", instructions: "Kept." })).bot as { id: string };
    await until("Nova on Studio", () => listed(w.studio, made.id));
    await w.laptop.stop();
    // A link that leads to itself in the folder's place: looking behind it is an error, not an absence.
    const folder = join(w.laptop.home, "bots", made.id);
    renameSync(folder, `${folder}-aside`);
    symlinkSync(folder, folder);
    w.tick();
    const again = await w.restart(w.laptop);
    await again.sync.stream.scan();
    await Bun.sleep(100);
    expect(again.sync.stream.meta(made.id)?.deleted).toBe(false);
    expect(w.studio.bots.records!.has(made.id)).toBe(true);
    expect(w.studio.bots.records!.archived()).toEqual([]);
  });

  test("a bots' folder the disk can't list says so to the sync, never that there are no bots; one that isn't there holds none", () => {
    const home = tempDir(), bots = join(home, "bots");
    expect(new BotRecordStore({ home, clock: wall }).storedRecord("nova")).toBeUndefined();
    rmSync(bots, { recursive: true, force: true });
    symlinkSync(bots, bots);
    expect(() => new BotRecordStore({ home, clock: wall }).storedRecord("nova")).toThrow("unreadable bot record");
  });

  test("the same bot made on both before they met: the later one is kept, this environment's replaced instructions are kept in a file, and the person is told once, not twice (at the first meeting, a bot whose replaced instructions were kept gives one notice)", async () => {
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
    await Bun.sleep(300); // a clash notice, if one were to come, comes within the burst window
    expect(w.studio.notices.map((n) => n.kind)).toEqual(["bot-instructions-kept"]);
    console.log(`[first meeting] one notice, not two: Studio's notice: ${w.studio.notices[0]!.text}`);
    const n0 = w.studio.notices[0]!;
    expect(n0.text).toBe("Nova was also set up on another of your environments, and its instructions from there are used now. The instructions this environment had for Nova are kept in the file shown.");
    expect(n0.text).not.toMatch(/Studio|Laptop|bots\//);
    expect(n0.where).toMatchObject({ bot: s.id, computer: "Laptop" });
    // The whole path on this computer, as the other notices' files are, so the person can find it.
    expect(n0.where!.file).toBe(join(keptDir, kept!));
    // The one that was kept keeps nothing.
    expect(existsSync(join(w.laptop.home, "bots", s.id, KEPT_DIR))).toBe(false);
    // The computer whose version stayed copies nothing; it says only which version was kept, once.
    expect(w.laptop.notices.map((n) => n.kind)).toEqual(["bot-sync-conflict"]);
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
    expect(w.laptop.notices.map((n) => n.kind)).toEqual(["bot-sync-conflict"]);
  });

  test("an instructions file that can't be read, or isn't there, is sent as nothing: neither environment's instructions are blanked", async () => {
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

  test("a bot made on the environment that doesn't run the bots is in its list at once, from its record; a message sent there before the runner opened its conversation waits for it, and reaches it once the runner did", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    // Listed at once, from its record, while the runner is out of reach.
    expect(listed(w.laptop, made.id)).toBe(true);
    const listedThrough = (await w.laptop.side.methods({ localDevice: w.laptop.dev.id })["bot.list"]!({}, { caller: theApp } as never)) as { bots: { id: string }[] };
    expect(listedThrough.bots.map((b) => b.id)).toContain(made.id);
    // Opened in the app: nothing to show yet, and followed from the copy's first record once it is here.
    const page = (await w.laptop.methods[SESSIONS_METHODS.sessionHistory.name]!({ id: made.mainSession, limit: 50 }, { caller: theApp })) as { events: unknown[] };
    expect(page.events).toEqual([]);
    const seen: { type: string }[] = [];
    const follows = new Map<string, () => void>();
    const attached = (await w.laptop.methods[SESSIONS_METHODS.sessionAttach.name]!({ id: made.mainSession }, { caller: theApp, stream: { send: (e: { type: string }) => seen.push(e), follows } } as never)) as { lastSeq: number };
    expect(attached.lastSeq).toBe(0);
    // Its conversation isn't here yet: the message waits for it.
    const sending = sendFrom(w.laptop, made.mainSession, "sent before the link", "m-apart-1");
    await Bun.sleep(200);
    await w.link();
    const r = await sending;
    expect(typeof r.seq).toBe("number");
    await until("the turn on Studio", async () => { await flush(); return spoken(w.studio, made.mainSession).includes("sent before the link"); });
    expect(spoken(w.laptop, made.mainSession)).toEqual([]);
    await until("the followed conversation's events", () => seen.length > 0);
    follows.get(made.mainSession)?.();
    expect(w.laptop.host.history(made.mainSession).every((x) => (x as { copiedFrom?: string }).copiedFrom === w.studio.dev.id)).toBe(true);
  });

  test("through the app's own doors: a bot made where the bots don't run opens from its record (bot.conversation), is marked read, and the person's user.send waits for the runner's copy, then reaches it", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    const opened = (await w.laptop.call("bot.conversation", { id: made.id, limit: 50 })) as { session: string; events: unknown[]; hasMore: boolean };
    expect(opened).toEqual({ session: made.mainSession, events: [], hasMore: false });
    expect(await w.laptop.call("bot.markRead", { id: made.id, at: 1 })).toEqual({ ok: true });
    const sending = w.laptop.call("user.send", { to: { bot: made.id }, text: "sent through user.send", clientMessageId: "m-user-send-1" });
    await Bun.sleep(200);
    await w.link();
    const r = (await sending) as { seq: number };
    expect(typeof r.seq).toBe("number");
    await until("the turn on Studio", async () => { await flush(); return spoken(w.studio, made.mainSession).includes("sent through user.send"); });
    const after = (await w.laptop.call("bot.conversation", { id: made.id, limit: 50 })) as { events: unknown[] };
    expect(after.events.length).toBeGreaterThan(0);
  });

  test("session.get on a bot listed before its conversation's copy arrives answers its conversation (kind bot, the runner's environment, its name)", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    const got = (await w.laptop.methods[SESSIONS_METHODS.sessionGet.name]!({ id: made.mainSession }, { caller: theApp })) as { session: Record<string, unknown> };
    expect(SessionView.safeParse(got.session).success).toBe(true);
    expect(got.session).toMatchObject({ id: made.mainSession, kind: "bot", bot: made.id, computer: "Studio", title: "Apart", status: "idle" });
    // Nothing was opened or written here for it.
    expect(w.laptop.host.get(made.mainSession)).toBeUndefined();
  });

  test("session.openQuestions on that bot answers none", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    expect(await w.laptop.methods[SESSIONS_METHODS.sessionOpenQuestions.name]!({ id: made.mainSession }, { caller: theApp })).toEqual({ open: [] });
  });

  test("once the copy arrives, session.get answers the copy's conversation", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    await w.link();
    await until("the copy here", () => w.laptop.host.get(made.mainSession) !== undefined);
    const got = (await w.laptop.methods[SESSIONS_METHODS.sessionGet.name]!({ id: made.mainSession }, { caller: theApp })) as { session: unknown };
    expect(got.session).toEqual(w.laptop.host.get(made.mainSession));
  });

  test("session.get on a session nobody has still answers not_found", async () => {
    const w = await computers({ linked: false });
    await expect(w.laptop.methods[SESSIONS_METHODS.sessionGet.name]!({ id: "no-such-session" }, { caller: theApp }))
      .rejects.toMatchObject({ message: "no session no-such-session", data: { code: "not_found" } });
  });

  test("a message to such a bot while the environment running the bots stays out of reach is answered as an asleep bot's, never as a missing conversation", async () => {
    const w = await computers({ linked: false });
    const made = (await w.laptop.call("bot.create", { name: "Apart", instructions: "Made apart." })).bot as { id: string; mainSession: string };
    const err = await w.laptop.bots.awaitConversation(made.mainSession, 100).then(() => undefined, (e: unknown) => e as { code?: string; message: string });
    expect(err?.code).toBe("bot_asleep");
    expect(err?.message).toBe(`can't reach Studio, the environment running ${made.id}; the draft is kept`);
  });

  test("a bot archived on one environment and brought back after the memory's sync made its folder again on the other comes back there too, its synced memory kept as it is", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "Kept across." })).bot as { id: string };
    await until("Nova on Laptop", () => w.laptop.bots.records!.has(made.id));
    w.tick();
    await w.studio.call("bot.remove", { id: made.id });
    await until("archived on Laptop", () => w.laptop.bots.records!.archived().some((a) => a.id === made.id));
    // The memory's sync remakes the folder on Laptop meanwhile.
    mkdirSync(join(w.laptop.home, "bots", made.id, "memory"), { recursive: true });
    writeFileSync(join(w.laptop.home, "bots", made.id, "memory", "late.md"), "a late memory");
    w.tick();
    await w.studio.call("bot.restore", { id: made.id });
    await until("back on Laptop", () => w.laptop.bots.records!.has(made.id));
    expect(instructionsOn(w.laptop, made.id)).toBe("Kept across.");
    expect(readFileSync(join(w.laptop.home, "bots", made.id, "memory", "late.md"), "utf8")).toBe("a late memory");
    expect(w.laptop.bots.records!.archived().some((a) => a.id === made.id)).toBe(false);
    // The archive's own memory folder is kept aside, whole; only memory went there, so nothing is said.
    const aside = readdirSync(join(w.laptop.home, "archive", "bots-aside"));
    expect(aside).toHaveLength(1);
    expect(existsSync(join(w.laptop.home, "archive", "bots-aside", aside[0]!, "bot", "memory"))).toBe(true);
    expect(w.laptop.notices).toEqual([]);
  });

  test("a bot brought back on one environment where something other than synced memory was made again in its folder on the other: both are kept, the archive's copy aside, and the person told once", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "Kept across." })).bot as { id: string };
    await until("Nova on Laptop", () => w.laptop.bots.records!.has(made.id));
    w.tick();
    await w.studio.call("bot.remove", { id: made.id });
    await until("archived on Laptop", () => w.laptop.bots.records!.archived().some((a) => a.id === made.id));
    mkdirSync(join(w.laptop.home, "bots", made.id), { recursive: true });
    writeFileSync(join(w.laptop.home, "bots", made.id, "notes.md"), "made here meanwhile");
    w.tick();
    await w.studio.call("bot.restore", { id: made.id });
    await until("back on Laptop", () => w.laptop.bots.records!.has(made.id));
    expect(instructionsOn(w.laptop, made.id)).toBe("Kept across.");
    expect(readFileSync(join(w.laptop.home, "bots", made.id, "notes.md"), "utf8")).toBe("made here meanwhile");
    const aside = readdirSync(join(w.laptop.home, "archive", "bots-aside"));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(w.laptop.home, "archive", "bots-aside", aside[0]!, "bot", "instructions", "instructions.md"), "utf8")).toBe("Kept across.");
    expect(w.laptop.notices.map((n) => n.kind)).toEqual(["bot-restored-aside"]);
  });

  test("the default bot as the build made her never offers a version: one archived on an environment stays archived when a fresh environment pairs, and the fresh environment's archives too", async () => {
    const w = await computers({ linked: false, defaultBot: true });
    for (const c of [w.studio, w.laptop]) {
      await until(`${c.name}'s default bot`, () => c.bots.records!.has("alpha"));
      await c.sync.stream.scan();
      // Untouched: no version of her own.
      expect(c.sync.stream.meta("alpha")).toBeUndefined();
    }
    w.tick();
    await w.studio.call("bot.remove", { id: "alpha" });
    await until("Studio's removal versioned", () => w.studio.sync.stream.meta("alpha")?.deleted === true);
    w.tick();
    await w.link();
    await until("Laptop archives her", () => w.laptop.bots.records!.archived().some((a) => a.id === "alpha"));
    await w.laptop.sync.stream.scan();
    await Bun.sleep(100);
    expect(w.studio.bots.records!.has("alpha")).toBe(false);
    expect(w.studio.bots.records!.archived().some((a) => a.id === "alpha")).toBe(true);
    expect(w.laptop.bots.records!.has("alpha")).toBe(false);
    expect(w.laptop.notices).toEqual([]);
    // The person brings her back on Studio: that is a version like any, and Laptop brings its own back too.
    w.tick();
    await w.studio.call("bot.restore", { id: "alpha" });
    await until("alpha back on Laptop", () => w.laptop.bots.records!.has("alpha"));
  });

  test("an untouched default bot the person archives while the environments are linked is archived on the other at once", async () => {
    const w = await computers({ defaultBot: true });
    for (const c of [w.studio, w.laptop]) await until(`${c.name}'s default bot`, () => c.bots.records!.has("alpha"));
    w.tick();
    await w.studio.call("bot.remove", { id: "alpha" });
    await until("Laptop archives her", () => w.laptop.bots.records!.archived().some((a) => a.id === "alpha"));
    expect(w.laptop.notices).toEqual([]);
  });

  test("two untouched default bots meet and neither changes the other; once the person edits one, the other takes it, with no copy kept", async () => {
    const w = await computers({ linked: false, defaultBot: true });
    for (const c of [w.studio, w.laptop]) await until(`${c.name}'s default bot`, () => c.bots.records!.has("alpha"));
    const before = instructionsOn(w.laptop, "alpha");
    await w.link();
    await Bun.sleep(200);
    expect(w.studio.sync.stream.meta("alpha")).toBeUndefined();
    expect(w.laptop.sync.stream.meta("alpha")).toBeUndefined();
    w.tick();
    await w.studio.call("bot.edit", { id: "alpha", patch: { instructions: "The person's own words for her." } });
    await until("Laptop takes the edit", () => instructionsOn(w.laptop, "alpha") === "The person's own words for her.");
    expect(before).not.toBe("The person's own words for her.");
    expect(existsSync(join(w.laptop.home, "bots", "alpha", KEPT_DIR))).toBe(false);
    expect(w.laptop.notices).toEqual([]);
  });

  test("a first meeting where this environment's stream held no version of its bot yet (its store was locked when the bot was made): the replaced instructions are kept, and the person told once", async () => {
    const locked = new MemorySecretStore({ locked: "locked by the test" });
    // Studio's clock a second ahead: its version is the later write whichever Laptop's stream hears first once it opens.
    const w = await computers({ secrets: { Laptop: locked }, ahead: { Studio: 1_000 } });
    const l = (await w.laptop.call("bot.create", { name: "Nova", instructions: "Laptop's words, never sent." })).bot as { id: string };
    await w.laptop.sync.stream.changed(l.id);
    expect(w.laptop.sync.stream.meta(l.id)).toBeUndefined();
    // The store opens; the first thing Laptop's stream hears is Studio's version of the same bot.
    locked.unlock();
    w.tick();
    const s = (await w.studio.call("bot.create", { name: "Nova", instructions: "Studio's words." })).bot as { id: string };
    expect(s.id).toBe(l.id);
    await until("Laptop takes Studio's", () => instructionsOn(w.laptop, s.id) === "Studio's words.");
    const keptDir = join(w.laptop.home, "bots", s.id, KEPT_DIR);
    await until("the kept file", () => existsSync(keptDir) && readdirSync(keptDir).length === 1);
    expect(readFileSync(join(keptDir, readdirSync(keptDir)[0]!), "utf8")).toBe("Laptop's words, never sent.");
    w.tick();
    await w.studio.call("bot.edit", { id: s.id, patch: { instructions: "Studio's words, again." } });
    await until("the later edit", () => instructionsOn(w.laptop, s.id) === "Studio's words, again.");
    expect(readdirSync(keptDir)).toHaveLength(1);
    expect(w.laptop.notices.map((n) => n.kind)).toEqual(["bot-instructions-kept"]);
  });

  test("after a first meeting with no clash, a later clash for that bot still tells the person", async () => {
    const locked = new MemorySecretStore({ locked: "locked by the test" });
    const w = await computers({ secrets: { Laptop: locked }, ahead: { Studio: 1_000 } });
    const l = (await w.laptop.call("bot.create", { name: "Nova", instructions: "Laptop's words, never sent." })).bot as { id: string };
    await w.laptop.sync.stream.changed(l.id);
    locked.unlock();
    w.tick();
    await w.studio.call("bot.create", { name: "Nova", instructions: "Studio's words." });
    await until("Laptop takes Studio's", () => instructionsOn(w.laptop, l.id) === "Studio's words.");
    await until("the kept notice", () => w.laptop.notices.length > 0);
    await Bun.sleep(300);
    expect(w.laptop.notices.map((n) => n.kind)).toEqual(["bot-instructions-kept"]);
    w.c.net.partition(w.laptop.dev.key.publicKey, w.studio.dev.key.publicKey);
    await until("the link down", () => !w.laptop.dev.transport.links().some((x) => x.peer === w.studio.dev.id && x.up));
    await w.studio.call("bot.edit", { id: l.id, patch: { instructions: "Studio's edit." } });
    for (let i = 0; i < 5; i++) w.tick();
    await w.laptop.call("bot.edit", { id: l.id, patch: { instructions: "Laptop's later edit." } });
    w.c.net.heal(w.laptop.dev.key.publicKey, w.studio.dev.key.publicKey);
    await until("linked again", () => w.link().then(() => true, () => false));
    await w.laptop.sync.stream.catchUpFrom(w.studio.dev.id);
    await w.studio.sync.stream.catchUpFrom(w.laptop.dev.id);
    await until("Laptop is told of the clash", () => w.laptop.notices.some((n) => n.kind === "bot-sync-conflict"));
    expect(instructionsOn(w.laptop, l.id)).toBe("Laptop's later edit.");
  });
});

describe("ruling (a) after the first meeting, and the edges", () => {
  test("two edits made apart after the bot was in step: the later wins with no copy and no notice", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "In step." })).bot as { id: string };
    await until("Nova on Laptop", () => instructionsOn(w.laptop, made.id) === "In step.");
    w.c.net.partition(w.laptop.dev.key.publicKey, w.studio.dev.key.publicKey);
    await until("the link down", () => !w.laptop.dev.transport.links().some((x) => x.peer === w.studio.dev.id && x.up));
    await w.laptop.call("bot.edit", { id: made.id, patch: { instructions: "Laptop's edit." } });
    w.tick();
    await w.studio.call("bot.edit", { id: made.id, patch: { instructions: "Studio's later edit." } });
    w.c.net.heal(w.laptop.dev.key.publicKey, w.studio.dev.key.publicKey);
    await until("linked again", () => w.link().then(() => true, () => false));
    await w.laptop.sync.stream.catchUpFrom(w.studio.dev.id);
    await w.studio.sync.stream.catchUpFrom(w.laptop.dev.id);
    await until("Laptop takes the later edit", () => instructionsOn(w.laptop, made.id) === "Studio's later edit.");
    await Bun.sleep(100);
    expect(existsSync(join(w.laptop.home, "bots", made.id, KEPT_DIR))).toBe(false);
    expect(existsSync(join(w.studio.home, "bots", made.id, KEPT_DIR))).toBe(false);
    // The only word is the clash notice (the next row reads it); no kept-instructions notice.
    expect([...w.laptop.notices, ...w.studio.notices].filter((n) => n.kind !== "bot-sync-conflict")).toEqual([]);
  });

  test("a bot's instructions changed on both environments while apart tell the person, and no copy is kept", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "In step." })).bot as { id: string };
    await until("Nova on Laptop", () => instructionsOn(w.laptop, made.id) === "In step.");
    w.c.net.partition(w.laptop.dev.key.publicKey, w.studio.dev.key.publicKey);
    await until("the link down", () => !w.laptop.dev.transport.links().some((x) => x.peer === w.studio.dev.id && x.up));
    await w.laptop.call("bot.edit", { id: made.id, patch: { instructions: "Laptop's edit." } });
    w.tick();
    await w.studio.call("bot.edit", { id: made.id, patch: { instructions: "Studio's later edit." } });
    w.c.net.heal(w.laptop.dev.key.publicKey, w.studio.dev.key.publicKey);
    await until("linked again", () => w.link().then(() => true, () => false));
    await w.laptop.sync.stream.catchUpFrom(w.studio.dev.id);
    await w.studio.sync.stream.catchUpFrom(w.laptop.dev.id);
    await until("Laptop takes the later edit", () => instructionsOn(w.laptop, made.id) === "Studio's later edit.");
    await until("Laptop is told", () => w.laptop.notices.length > 0);
    await Bun.sleep(300);
    const text = "Your Nova was changed on two of your environments at about the same time; the one from the environment shown is kept.";
    console.log(`[apart] Laptop's notice: ${w.laptop.notices[0]!.text}`);
    expect(w.laptop.notices).toEqual([{ kind: "bot-sync-conflict", text, where: { bot: made.id, computer: "Studio" } }]);
    expect(text).not.toMatch(/Studio|Laptop/);
    expect(existsSync(join(w.laptop.home, "bots", made.id, KEPT_DIR))).toBe(false);
    expect(existsSync(join(w.studio.home, "bots", made.id, KEPT_DIR))).toBe(false);
  });

  test("a change made on one environment only tells nothing", async () => {
    const w = await computers();
    const made = (await w.studio.call("bot.create", { name: "Nova", instructions: "In step." })).bot as { id: string };
    await until("Nova on Laptop", () => instructionsOn(w.laptop, made.id) === "In step.");
    w.tick();
    await w.studio.call("bot.edit", { id: made.id, patch: { instructions: "Only Studio edited." } });
    await until("Laptop takes it", () => instructionsOn(w.laptop, made.id) === "Only Studio edited.");
    await Bun.sleep(300);
    expect([...w.laptop.notices, ...w.studio.notices]).toEqual([]);
  });

  test("a first meeting whose copy can't be kept refuses that version (nothing replaced); once it can be, the version is taken and the copy kept", async () => {
    const w = await computers({ linked: false });
    const l = (await w.laptop.call("bot.create", { name: "Nova", instructions: "Laptop's own." })).bot as { id: string };
    w.tick();
    const s = (await w.studio.call("bot.create", { name: "Nova", instructions: "Studio's own." })).bot as { id: string };
    expect(s.id).toBe(l.id);
    // Something in the way of the kept copies' folder.
    writeFileSync(join(w.laptop.home, "bots", l.id, KEPT_DIR), "in the way");
    await w.link();
    await until("Studio's version refused on Laptop", () => w.laptop.logs.some((x) => x.includes("weren't kept, so they aren't replaced yet")));
    expect(instructionsOn(w.laptop, l.id)).toBe("Laptop's own.");
    rmSync(join(w.laptop.home, "bots", l.id, KEPT_DIR));
    await w.laptop.sync.stream.catchUpFrom(w.studio.dev.id);
    await until("taken now", () => instructionsOn(w.laptop, l.id) === "Studio's own.");
    const keptDir = join(w.laptop.home, "bots", l.id, KEPT_DIR);
    expect(readdirSync(keptDir).map((f) => readFileSync(join(keptDir, f), "utf8"))).toEqual(["Laptop's own."]);
    expect(w.laptop.notices.map((n) => n.kind)).toEqual(["bot-instructions-kept"]);
  });

  test("the default bot the person edited to a value that equals a default is theirs: it offers a version", async () => {
    const w = await computers({ defaultBot: true });
    await until("Studio's default bot", () => w.studio.bots.records!.has("alpha"));
    await w.studio.sync.stream.scan();
    expect(w.studio.sync.stream.meta("alpha")).toBeUndefined();
    const name = w.studio.bots.records!.get("alpha")!.name;
    w.tick();
    await w.studio.call("bot.edit", { id: "alpha", patch: { name } });
    await w.studio.sync.stream.scan();
    expect(w.studio.sync.stream.meta("alpha")).toBeDefined();
  });

  test("a bot made by a bot syncs as any", async () => {
    const w = await computers();
    const made = await w.studio.bots.createBot({ name: "Helper", instructions: "Made by a bot." }, { kind: "bot", id: "maker" } as never);
    await until("Helper on Laptop", () => w.laptop.bots.records!.has(made.id));
    expect(w.laptop.bots.records!.record(made.id)?.madeBy).toEqual(w.studio.bots.records!.record(made.id)!.madeBy);
    expect(instructionsOn(w.laptop, made.id)).toBe("Made by a bot.");
  });

  test("the 1 MiB value limit is the bots' stream's own: instructions past the other streams' 64 KiB cross", async () => {
    expect(RECORD_LIMITS.valueBytes).toBe(64 * 1024);
    expect(BOT_VALUE_BYTES).toBe(1024 * 1024);
    const w = await computers();
    const long = "x".repeat(100_000);
    const made = (await w.studio.call("bot.create", { name: "Long", instructions: long })).bot as { id: string };
    await until("Long on Laptop", () => instructionsOn(w.laptop, made.id) === long);
  });

  test("a bot deleted here is never taken again: the source refuses its id, and so does adopt", async () => {
    const w = await computers({ linked: false });
    const made = (await w.studio.call("bot.create", { name: "Gone", instructions: "Deleted on Laptop." })).bot as { id: string };
    tombstoneBot(w.laptop.home, made.id, Date.now());
    await w.link();
    await w.studio.sync.stream.scan();
    await Bun.sleep(200);
    expect(w.laptop.bots.records!.has(made.id)).toBe(false);
    expect(w.laptop.sync.stream.meta(made.id)).toBeUndefined();
    expect(() => w.laptop.bots.records!.adopt(made.id, { name: "Gone", madeBy: { kind: "user" }, instructions: "" })).toThrow();
  });
});

describe("the record store's side", () => {
  test("a bot adopted where its memory's sync already made its folder keeps its own id, and the memory stays", async () => {
    const home = tempDir();
    mkdirSync(join(home, "bots", "nova", "memory"), { recursive: true });
    writeFileSync(join(home, "bots", "nova", "memory", "notes.md"), "from the other environment");
    const store = new BotRecordStore({ home, clock: new FakeClock() });
    const v = store.adopt("nova", { name: "Nova", madeBy: { kind: "user" }, model: "acme/elsewhere", instructions: "Hers." });
    expect(v.id).toBe("nova");
    expect(store.list().map((x) => x.id)).toEqual(["nova"]);
    expect(store.record("nova")?.model).toBe("acme/elsewhere");
    expect(readFileSync(join(home, "bots", "nova", "memory", "notes.md"), "utf8")).toBe("from the other environment");
    expect(store.syncedInstructions("nova")).toBe("Hers.");
    // Taken again: an id held here is never adopted twice.
    expect(() => store.adopt("nova", { name: "Nova", madeBy: { kind: "user" }, instructions: "" })).toThrow();
  });

  test("the kept copies stop at five: the oldest go", () => {
    const home = tempDir();
    mkdirSync(join(home, "bots", "nova"), { recursive: true });
    for (let i = 0; i < KEPT_MAX + 2; i++) keepReplacedInstructions(home, "nova", `copy ${i}`, 1_000 + i);
    const dir = join(home, "bots", "nova", KEPT_DIR);
    const kept = readdirSync(dir).sort().map((f) => readFileSync(join(dir, f), "utf8"));
    expect(KEPT_MAX).toBe(5);
    expect(kept).toEqual(["copy 2", "copy 3", "copy 4", "copy 5", "copy 6"]);
  });

  test("a synced restore where something other than synced memory is in the bot's folder keeps both: what is there stays, the archive's copy goes aside, and the person is told", async () => {
    const home = tempDir();
    const store = new BotRecordStore({ home, clock: new FakeClock() });
    store.adopt("nova", { name: "Nova", madeBy: { kind: "user" }, instructions: "Archived words." });
    await store.remove("nova");
    mkdirSync(join(home, "bots", "nova"), { recursive: true });
    writeFileSync(join(home, "bots", "nova", "notes.md"), "made here meanwhile");
    const r = await store.restoreSynced("nova");
    expect(r.view).toBeUndefined();
    expect(r.tell).toBe(true);
    expect(readFileSync(join(home, "bots", "nova", "notes.md"), "utf8")).toBe("made here meanwhile");
    expect(readFileSync(join(home, r.aside!, "bot", "instructions", "instructions.md"), "utf8")).toBe("Archived words.");
    expect(store.archived().some((a) => a.id === "nova")).toBe(false);
    // The synced value then comes in as the bot of that id.
    store.adopt("nova", { name: "Nova", madeBy: { kind: "user" }, instructions: "Synced words." });
    expect(store.syncedInstructions("nova")).toBe("Synced words.");
    expect(readFileSync(join(home, "bots", "nova", "notes.md"), "utf8")).toBe("made here meanwhile");
  });
});
