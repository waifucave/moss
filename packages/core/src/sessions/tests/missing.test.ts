// A session whose folder or files the drive refuses isn't gone (`DurableSessionHost.unsure`, missing.ts): nothing of it is deleted or given up, nobody is told
// that it is gone, and it goes on once the drive answers. What the person deleted meanwhile stays deleted.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Caller, SessionView } from "@waifucave/moss-protocol";
import { pairedPhone } from "../../agents/tests/phone";
import { boot as bootSide, removeTemps, tempDir } from "../../bots/tests/fixtures";
import { ContractError } from "../../contracts/common";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { DeliveredInput } from "../../contracts/session-host";
import { clearDeleted, deleteKeptHere, deleteSession } from "../../deletion/session-rpc";
import { finishSessionDeletions } from "../../deletion/session-files";
import { isDeletedSession } from "../../deletion/tombstones";
import { botsDisk } from "../../bots/records";
import { outboxHooks } from "../../bots/wiring";
import { chatsRootOf, receivedRootOf } from "../../bots/staged-files";
import { DurableSessionHost, sessionsDisk } from "../durable-host";
import { sessionFolder, sessionLogPath, sessionMetaPath } from "../ids";
import { SessionLists } from "../kept-there";
import { SessionWatches, type IdleNotice } from "../session-watches";

const undo: (() => void)[] = [];
afterEach(() => { for (const u of undo.splice(0).reverse()) u(); removeTemps(); });

/** The drive refuses to list these folders until it is told to answer. */
function refusing(...folders: string[]): () => void {
  const names = sessionsDisk.names;
  const disk = spyOn(sessionsDisk, "names").mockImplementation((dir) => {
    if (folders.includes(dir)) throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO" });
    return names(dir);
  });
  let on = true;
  const answer = () => { if (on) disk.mockRestore(); on = false; };
  undo.push(answer);
  return answer;
}
/** The file can't be read until it is told to answer: a link that leads to itself in its place. */
function refusingFile(path: string): () => void {
  renameSync(path, `${path}-aside`);
  symlinkSync(path, path);
  return () => { rmSync(path); renameSync(`${path}-aside`, path); };
}
const home = () => { const h = mkdtempSync(join(tmpdir(), "moss-missing-")); undo.push(() => { for (const d of [h, receivedRootOf(h), chatsRootOf(h)]) rmSync(d, { recursive: true, force: true }); }); return h; };
const spec = (id: string) => ({ id, kind: "coding", computer: "Studio", backend: "fake" }) as const;
const code = (f: () => unknown): string => { try { f(); return "none"; } catch (e) { return (e as ContractError).code; } };
const start = 1_800_000_000_000;

describe("a session that isn't in the list", () => {
  test("is unsure while its folder can't be listed, or its own files can't be read; gone when there is none; known again once the drive answers", async () => {
    const h = home(), clock = new FakeClock({ start });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {} });
    for (const id of ["s_one", "s_two"]) first.open(spec(id), new FakeSessionDriver());
    await first.close();
    const answerFolder = refusing(sessionFolder(h, undefined));
    const answerFile = refusingFile(sessionLogPath(h, undefined, "s_two"));
    const host = new DurableSessionHost({ home: h, clock, warn: () => {} });
    const heard: string[][] = [];
    host.onReturned((views) => void heard.push(views.map((v) => v.id)));
    expect([host.unsure("s_one"), host.unsure("b_alpha"), host.wholeList()]).toEqual([true, false, false]);
    expect(code(() => host.history("s_one"))).toBe("busy");
    answerFolder();
    clock.advance(30_000);
    expect([host.get("s_one")?.id, host.unsure("s_one"), host.unsure("s_two"), host.unsure("s_none")]).toEqual(["s_one", false, true, false]);
    expect([code(() => host.history("s_two")), code(() => host.history("s_none"))]).toEqual(["busy", "not_found"]);
    // One that can't be read is read again too, by itself.
    answerFile();
    clock.advance(10 * 60_000);
    expect([host.get("s_two")?.id, host.wholeList(), heard]).toEqual(["s_two", true, [["s_one"], ["s_two"]]]);
    await host.close();
  });

  test("one whose record the drive refuses once is in the list once it is read again", async () => {
    const h = home(), clock = new FakeClock({ start });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {} });
    first.open(spec("s_one"), new FakeSessionDriver());
    await first.close();
    const read = sessionsDisk.record, refused = new Set([sessionMetaPath(h, undefined, "s_one")]);
    const disk = spyOn(sessionsDisk, "record").mockImplementation((path) => { if (refused.delete(path)) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }); return read(path); });
    undo.push(() => disk.mockRestore());
    const host = new DurableSessionHost({ home: h, clock, warn: () => {} });
    expect([host.get("s_one"), host.unsure("s_one"), host.wholeList()]).toEqual([undefined, true, false]);
    clock.advance(30_000);
    expect([host.get("s_one")?.id, host.wholeList()]).toEqual(["s_one", true]);
    await host.close();
  });

  test("one whose own file can't be read is read again also while a folder stays unlisted", async () => {
    const h = home(), clock = new FakeClock({ start });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {} });
    first.open(spec("s_one"), new FakeSessionDriver());
    first.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    await first.close();
    refusing(sessionFolder(h, "alpha"));
    const answer = refusingFile(sessionMetaPath(h, undefined, "s_one"));
    const host = new DurableSessionHost({ home: h, clock, warn: () => {} });
    answer();
    clock.advance(30_000);
    expect([host.get("s_one")?.id, host.unsure("b_alpha"), host.unsure("s_new", { bot: undefined })]).toEqual(["s_one", true, false]);
    await host.close();
  });

  test("what is owed to it stays owed, and goes to it once it can be read", async () => {
    const h = home(), clock = new FakeClock({ start });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {} });
    first.open({ id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" }, new FakeSessionDriver());
    first.open(spec("s_from"), new FakeSessionDriver());
    const owed = { from: "task-notification", agent: "s_from", backend: "fake", stopReason: "end_turn", text: "The build passed.", transcript: "t", deliveryId: "engine:report:s_from:7" } as DeliveredInput;
    first.recordCore("s_from", { type: "delivery_owed", to: "b_alpha", bot: "alpha", input: owed });
    await first.close();
    const answer = refusing(sessionFolder(h, "alpha"));
    const host = new DurableSessionHost({ home: h, clock, warn: () => {} });
    const done = () => host.history("s_from").filter((r) => r.type === "driver" && r.event.type === "delivery_done").length;
    await flush();
    clock.advance(20_000);
    await flush();
    expect(done()).toBe(0);
    answer();
    clock.advance(20_000);
    for (let i = 0; i < 10; i++) await flush();
    expect(host.history("b_alpha").flatMap((r) => (r.type === "input" && r.input.from === "task-notification" ? [r.input.text] : []))).toEqual(["The build passed."]);
    expect(done()).toBe(1);
    await host.close();
  });

  test("one the person deleted while it couldn't be read never comes back, and its files go once they can be read", async () => {
    const h = home(), clock = new FakeClock({ start: Date.now() + 60_000 });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {} });
    for (const id of ["s_one", "s_stays"]) first.open(spec(id), new FakeSessionDriver());
    // An agent of it, in a folder that can be listed all along.
    first.open({ id: "a_helper", kind: "agent", bot: "alpha", parent: "s_one", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    await first.close();
    const answer = refusing(sessionFolder(h, undefined));
    const host = new DurableSessionHost({ home: h, clock, warn: () => {} });
    const deps = { home: h, host, openCard: (async () => ({ allowed: Promise.resolve(false) })) as never, now: () => clock.now() };
    expect(await deleteKeptHere(deps, "s_one")).toEqual({ ok: true });
    expect([isDeletedSession(h, "s_one"), host.unsure("s_one"), host.unsure("s_stays")]).toEqual([true, false, true]);
    answer();
    clock.advance(30_000);
    await clearDeleted(deps);
    expect(host.list().map((v) => v.id)).toEqual(["s_stays"]);
    expect([existsSync(sessionMetaPath(h, undefined, "s_one")), existsSync(sessionLogPath(h, undefined, "s_one"))]).toEqual([false, false]);
    await host.close();
    expect(existsSync(join(h, "transcripts", "deleting.json"))).toBe(false);
    const next = new DurableSessionHost({ home: h, clock, warn: () => {} });
    expect(next.list().map((v) => v.id)).toEqual(["s_stays"]);
    await next.close();
  });

  test("one the person deleted while it couldn't be read stays deleted over a restart in between", async () => {
    const h = home(), clock = new FakeClock({ start });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {} });
    first.open(spec("s_one"), new FakeSessionDriver());
    await first.close();
    const answer = refusing(sessionFolder(h, undefined));
    const second = new DurableSessionHost({ home: h, clock, warn: () => {} });
    const deps = (host: DurableSessionHost) => ({ home: h, host, openCard: (async () => ({ allowed: Promise.resolve(false) })) as never });
    await deleteKeptHere(deps(second), "s_one");
    await second.close();
    answer();
    const third = new DurableSessionHost({ home: h, clock, warn: () => {} });
    expect(third.list()).toEqual([]);
    await finishSessionDeletions({ home: h });
    await clearDeleted(deps(third));
    expect(existsSync(sessionLogPath(h, undefined, "s_one"))).toBe(false);
    await third.close();
  });
});

describe("what goes with a session the person deletes, and can't be read then", () => {
  const deps = (h: string, host: DurableSessionHost, more: object = {}) => ({ home: h, host, openCard: (async () => ({ allowed: Promise.resolve(false) })) as never, ...more });
  const engine = (h: string, clock: FakeClock) => new DurableSessionHost({ home: h, clock, warn: () => {}, computer: "Studio" });

  for (const restarted of [false, true]) test(`its side chat, its agent and a chat's other version go once they can be read${restarted ? ", also after a restart" : ""}; other sessions stay`, async () => {
    const h = home(), clock = new FakeClock({ start }), parts = ["s_side", "a_helper", "s_later"];
    let host = engine(h, clock);
    host.open({ ...spec("s_main"), chat: {} }, new FakeSessionDriver());
    host.open(spec("s_other"), new FakeSessionDriver());
    host.duplicate("s_main", "s_side", undefined, { side: true });
    host.duplicate("s_main", "s_later", undefined, { upTo: 0, version: { root: "s_main", from: "s_main", at: 0 } });
    host.open({ id: "a_helper", kind: "agent", parent: "s_main", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    await host.close();
    const answers = [...parts, "s_other"].map((id) => refusingFile(sessionMetaPath(h, undefined, id)));
    host = engine(h, clock);
    expect(await deleteSession(deps(h, host), "s_main")).toEqual(["s_main"]);
    if (restarted) { await host.close(); host = engine(h, clock); await finishSessionDeletions({ home: h }); await clearDeleted(deps(h, host)); }
    for (const answer of answers) answer();
    clock.advance(30_000);
    await clearDeleted(deps(h, host));
    expect(host.list().map((v) => v.id)).toEqual(["s_other"]);
    expect(parts.map((id) => [existsSync(sessionMetaPath(h, undefined, id)), isDeletedSession(h, id)])).toEqual(parts.map(() => [false, true]));
    expect(existsSync(join(h, "transcripts", "deleting.json"))).toBe(false);
    await host.close();
  });

  test("a bot's emptied conversation: the agent it had then goes, the conversation that opened again and its new agent stay", async () => {
    const h = home(), clock = new FakeClock({ start });
    const bot = { id: "b_alpha", kind: "bot", bot: "alpha", computer: "Studio" } as const, agent = (id: string) => ({ id, kind: "agent", bot: "alpha", parent: "b_alpha", computer: "Studio", backend: "fake" }) as const;
    let host = engine(h, clock);
    host.open(bot, new FakeSessionDriver());
    host.open(agent("a_then"), new FakeSessionDriver());
    await host.close();
    const answer = refusingFile(sessionMetaPath(h, "alpha", "a_then"));
    host = engine(h, clock);
    clock.advance(1_000);
    await deleteSession(deps(h, host, { now: () => clock.now(), bots: { mainSession: () => "b_alpha", conversationDeleted: async () => undefined, sessionRemoved: () => {} } }), "b_alpha");
    clock.advance(1_000);
    host.open(bot, new FakeSessionDriver());
    host.open(agent("a_now"), new FakeSessionDriver());
    await host.close();
    answer();
    host = engine(h, clock);
    await clearDeleted(deps(h, host));
    expect(host.list().map((v) => v.id).sort()).toEqual(["a_now", "b_alpha"]);
    await host.close();
  });
});

describe("the list another environment tells", () => {
  test("is taken whole though one of its copies can't be read here; that one is as it was told last once it can be", async () => {
    const at = { studio: home(), laptop: home() }, clock = new FakeClock({ start });
    const studio = new DurableSessionHost({ home: at.studio, clock, warn: () => {}, computer: "Studio" });
    let laptop = new DurableSessionHost({ home: at.laptop, clock, warn: () => {}, computer: "Laptop" });
    const unheard = async (): Promise<unknown> => ({});
    let there = new SessionLists({ host: laptop, up: () => [], offer: unheard });
    const here = new SessionLists({ host: studio, up: () => ["Laptop"], offer: async (_c, p) => there.hear("Studio", p) });
    for (const id of ["agent_one0000001", "agent_two0000001"]) studio.open(spec(id), new FakeSessionDriver());
    await here.up("Laptop");
    expect(laptop.list().map((v) => v.id).sort()).toEqual(["agent_one0000001", "agent_two0000001"]);
    there.close();
    await laptop.close();
    const answer = refusingFile(sessionMetaPath(at.laptop, undefined, "agent_one0000001"));
    laptop = new DurableSessionHost({ home: at.laptop, clock, warn: () => {}, computer: "Laptop" });
    there = new SessionLists({ host: laptop, up: () => [], offer: unheard });
    studio.open({ ...spec("agent_new0000001"), model: "maker/one" }, new FakeSessionDriver());
    studio.update("agent_one0000001", { model: "maker/two" });
    await deleteKeptHere({ home: at.studio, host: studio, computer: () => "Studio", openCard: (async () => ({ allowed: Promise.resolve(false) })) as never }, "agent_two0000001");
    await here.up("Laptop");
    expect(laptop.list().map((v) => v.id)).toEqual(["agent_new0000001"]);
    answer();
    clock.advance(30_000);
    await there.up("Studio");
    expect(laptop.list().map((v) => v.id).sort()).toEqual(["agent_new0000001", "agent_one0000001"]);
    expect(laptop.get("agent_one0000001")?.model).toBe("maker/two");
    here.close(); there.close();
    await studio.close(); await laptop.close();
  });
});

describe("the list another environment is told", () => {
  test("isn't said to be the whole one while sessions can't be read here, so the other keeps their rows; it is once they can", async () => {
    const h = home(), clock = new FakeClock({ start });
    const first = new DurableSessionHost({ home: h, clock, warn: () => {}, computer: "Studio" });
    for (const id of ["s_one", "s_two"]) first.open(spec(id), new FakeSessionDriver());
    await first.close();
    const answer = refusingFile(sessionLogPath(h, undefined, "s_two"));
    const host = new DurableSessionHost({ home: h, clock, warn: () => {}, computer: "Studio" });
    const told: { all?: string[] }[] = [];
    const lists = new SessionLists({ host, up: () => ["Laptop"], offer: async (_c, p) => { told.push(p as never); return {}; } });
    await lists.up("Laptop");
    expect(told.length).toBeGreaterThan(0);
    expect(told.map((t) => t.all)).toEqual(told.map(() => undefined));
    answer();
    clock.advance(30_000);
    told.length = 0;
    await lists.up("Laptop");
    expect([...(told.at(-1)?.all ?? [])].sort()).toEqual(["s_one", "s_two"]);
    // One the person deletes is off the whole list, as ever.
    await deleteKeptHere({ home: h, host, computer: () => "Studio", openCard: (async () => ({ allowed: Promise.resolve(false) })) as never }, "s_two");
    told.length = 0;
    await lists.up("Laptop");
    expect(told.at(-1)?.all).toEqual(["s_one"]);
    lists.close();
    await host.close();
  });
});

describe("a session that was written to and can't be read", () => {
  test("isn't told as gone to the one that waits for its end; it is once it is known to be", async () => {
    let unread = true, watched: readonly string[] = ["other"], notices: readonly IdleNotice[] = [{ session: "other", at: 1, depth: 1 }];
    const said: string[] = [], me = { id: "me", status: "idle", updatedAt: 1 } as SessionView;
    const watches = new SessionWatches({ host: {
      list: () => [me], get: (id) => (id === "me" ? me : undefined), watch: () => () => {}, keptHere: () => true, unsure: () => unread,
      watchedSessions: (id) => (id === "me" ? watched : []), idleNotices: (id) => (id === "me" ? notices : []), setWatchedSessions: (_id, s, n) => { watched = s; notices = n ?? notices.filter((x) => s.includes(x.session)); },
      deliver: async (_id, input: DeliveredInput) => void said.push((input as { text: string }).text),
    } });
    watches.start();
    await Bun.sleep(5);
    expect([said, watched]).toEqual([[], ["other"]]);
    unread = false;
    watches.start();
    await Bun.sleep(5);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("isn't there any more");
    watches.close();
  });
});

describe("the bot side at a start the drive refuses", () => {
  const USER: Caller = { kind: "user", client: "app" };
  const side = (h: string, clock: FakeClock) => bootSide({ home: h, userHome: dirname(h), clock, plugins: [], botSource: "records", modelOffer: () => "offered" });
  type Side = Awaited<ReturnType<typeof side>>;
  const call = (b: Side, name: string, params: unknown) => b.side.methods({ localDevice: "studio0000000000000" })[name]!(params, { caller: USER } as never) as Promise<Record<string, unknown>>;
  const settle = async () => { for (let i = 0; i < 40; i++) { await flush(); await Bun.sleep(1); } };

  test("a bot whose conversation's folder can't be listed opens once it can be, with what was said in it", async () => {
    const h = tempDir(), clock = new FakeClock();
    let b = await side(h, clock);
    await call(b, "bot.create", { name: "Nova" });
    await b.host.sendUser("b_nova", { text: "remember the tea", device: "studio0000000000000", sentAt: 1, clientMessageId: "m1" });
    await b.shutdown();
    const answer = refusing(sessionFolder(h, "nova"));
    b = await side(h, clock);
    expect(b.host.isAttached("b_nova")).toBe(false);
    answer();
    clock.advance(30_000);
    await settle();
    expect(b.host.isAttached("b_nova")).toBe(true);
    expect(b.host.history("b_nova").some((r) => r.type === "input" && r.input.from === "user" && r.input.text === "remember the tea")).toBe(true);
    await b.shutdown();
  });

  test("bots whose folder can't be listed are there once it can be, while MOSS runs", async () => {
    const h = tempDir(), clock = new FakeClock();
    let b = await side(h, clock);
    await call(b, "bot.create", { name: "Nova" });
    await b.shutdown();
    const names = botsDisk.names, disk = spyOn(botsDisk, "names").mockImplementation(() => { throw Object.assign(new Error("EIO: i/o error, scandir"), { code: "EIO" }); });
    undo.push(() => disk.mockRestore());
    b = await side(h, clock);
    clock.advance(30_000);
    await settle();
    expect(b.bots.list()).toEqual([]);
    disk.mockImplementation(names);
    clock.advance(30_000);
    await settle();
    expect([b.bots.list().map((v) => v.id), b.host.isAttached("b_nova")]).toEqual([["nova"], true]);
    await b.shutdown();
  });

  test("the files a phone sent to a coding session stay while the session can't be read, and once it is back", async () => {
    // (Its files lie beside MOSS's home, in the person's.)
    const h = join(tempDir(), ".moss"), clock = new FakeClock();
    mkdirSync(h);
    let b = await side(h, clock);
    b.host.open(spec("c_phone0000001"), new FakeSessionDriver());
    const bytes = Buffer.from("tea, bread");
    const phone = await pairedPhone(clock);
    await b.side.methods({ localDevice: "studio0000000000000", phoneMay: phone.mayStart })["session.stageFile"]!({ id: "c_phone0000001", name: "notes.txt", size: bytes.length, dataBase64: bytes.toString("base64") }, { caller: phone.caller() } as never);
    const folder = join(receivedRootOf(h), "c_phone0000001"), file = join(folder, (readdirSync(folder, { recursive: true }) as string[]).find((n) => n.endsWith("notes.txt"))!);
    expect(readFileSync(file, "utf8")).toBe("tea, bread");
    await b.shutdown();
    const answer = refusing(sessionFolder(h, undefined));
    b = await side(h, clock);
    await call(b, "session.list", {});
    await settle();
    expect(existsSync(file)).toBe(true);
    answer();
    clock.advance(30_000);
    await settle();
    expect(b.host.get("c_phone0000001")?.id).toBe("c_phone0000001");
    expect(readFileSync(file, "utf8")).toBe("tea, bread");
    await b.shutdown();
  });

  test("a report nobody could take waits for its bot's conversation while that can't be read", async () => {
    const h = tempDir(), clock = new FakeClock();
    let b = await side(h, clock);
    await call(b, "bot.create", { name: "Nova" });
    b.host.open({ id: "a_one", kind: "agent", bot: "nova", parent: "s_far1", computer: "Studio", backend: "fake" }, new FakeSessionDriver());
    await b.shutdown();
    const answer = refusing(sessionFolder(h, "nova"));
    b = await side(h, clock);
    const report = { from: "task-notification", agent: "a_one", backend: "fake", stopReason: "end_turn", text: "The build passed.", transcript: "t" } as DeliveredInput;
    outboxHooks(b.host, b.gate.main, "Studio").onUndeliverable!({ kind: "deliver", id: "d_givenUp00000000000001", computer: "Laptop", session: "s_far1", input: report, at: 0 }, "s_far1 has ended");
    await settle();
    answer();
    clock.advance(30_000);
    await settle();
    expect(b.host.history("b_nova").flatMap((r) => (r.type === "input" && r.input.from === "task-notification" ? [r.input.text] : []))).toEqual(["The build passed."]);
    await b.shutdown();
  });
});
