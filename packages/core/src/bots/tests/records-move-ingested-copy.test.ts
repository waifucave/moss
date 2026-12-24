// The one-time move and a bot conversation copied from another computer (spec §6.4, §8.5 "Transcripts"; move.ts):
// the copy of a bot's conversation that the sessions' sync wrote here (`DurableSessionHost.ingest`) is another
// computer's bot, not a bot of this home's plugin era, whatever its start date. A later start of this home leaves it
// where the sync put it: no record of it is made here, and nothing of it goes into the archive.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BOT_MOVE_JOURNAL, BotMoveJournal } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { botSegment, mainSessionIdFor, sessionLogPath, sessionMetaPath } from "../../sessions/ids";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const journalAt = (home: string) => BotMoveJournal.parse(JSON.parse(readFileSync(join(home, ...BOT_MOVE_JOURNAL.split("/")), "utf8"))).at;

describe("the move on a home that holds another environment's bot conversation", () => {
  test("a start after the sessions' sync copied another environment's bot conversation here makes no record of that bot and archives nothing of it", async () => {
    const clock = new FakeClock();
    // The other computer: the person makes a bot there and talks to it.
    const laptopHome = tempDir();
    const laptop = await boot({ home: laptopHome, clock, plugins: [], botSource: "records", computer: "Laptop" });
    const made = await laptop.bots.createBot({ name: "Field notes", instructions: "You keep field notes." }, { kind: "user" });
    const session = made.mainSession;
    await laptop.host.sendUser(session, { text: "hello from the laptop", device: "laptop000000000000", sentAt: clock.now(), clientMessageId: "m-1" });
    await flush();
    laptop.drivers.for(session).end({ text: "hi" });
    await flush();
    const view = laptop.host.get(session)!;
    const records = laptop.host.history(session);
    expect(view.bot).toBe(made.id);

    // This home starts later: its move's first completion is after the other computer's conversation began.
    clock.advance(60_000);
    const home = tempDir();
    const first = await boot({ home, clock, plugins: [], botSource: "records" });
    expect(view.startedAt).toBeLessThan(journalAt(home));
    // The sessions' sync copies the other computer's conversation here, as a link brings it.
    first.host.ingest(view, records, { from: "laptop-device", late: false });
    const seg = botSegment(made.id);
    expect(existsSync(sessionMetaPath(home, made.id, session))).toBe(true);
    await first.shutdown();

    // The next start of this home.
    clock.advance(60_000);
    const second = await boot({ home, clock, plugins: [], botSource: "records" });
    const archived = second.bots.archivedBots().filter((a) => a.id === made.id);
    console.log(`archived here: ${JSON.stringify(archived)}; record here: ${JSON.stringify(second.bots.records!.get(made.id) ?? null)}; journal: ${JSON.stringify(second.bots.records!.journal()?.bots.filter((b) => b.id === made.id))}; in the archive: ${["bots", "transcripts", "routines"].filter((p) => existsSync(join(home, "archive", "bots", seg, p))).join(",") || "-"}; copied meta still in transcripts: ${existsSync(sessionMetaPath(home, made.id, session))}`);
    // No record of the other computer's bot is made here, live or archived.
    expect(archived).toEqual([]);
    expect(second.bots.records!.get(made.id)).toBeUndefined();
    expect(second.bots.records!.journal()?.bots.some((b) => b.id === made.id) ?? false).toBe(false);
    // Nothing of it was moved: the copied conversation is where the sync put it, and nothing of it is in the archive.
    expect(existsSync(sessionMetaPath(home, made.id, session))).toBe(true);
    for (const part of ["bots", "transcripts", "routines"]) expect(existsSync(join(home, "archive", "bots", seg, part))).toBe(false);
    expect(existsSync(join(home, "archive", "bots", seg))).toBe(false);
    await second.shutdown();
    await laptop.shutdown();
  });

  // The sender's conversation before this home starts, and its copy here (the sessions' sync), shared by the rows below.
  async function copiedHere() {
    const clock = new FakeClock();
    const laptop = await boot({ home: tempDir(), clock, plugins: [], botSource: "records", computer: "Laptop" });
    const made = await laptop.bots.createBot({ name: "Field notes", instructions: "You keep field notes." }, { kind: "user" });
    const session = made.mainSession;
    await laptop.host.sendUser(session, { text: "hello from the laptop", device: "laptop000000000000", sentAt: clock.now(), clientMessageId: "m-1" });
    await flush();
    laptop.drivers.for(session).end({ text: "hi" });
    await flush();
    clock.advance(60_000);
    const home = tempDir();
    const first = await boot({ home, clock, plugins: [], botSource: "records" });
    first.host.ingest(laptop.host.get(session)!, laptop.host.history(session), { from: "laptop-device", late: false });
    await first.shutdown();
    clock.advance(60_000);
    return { clock, laptop, made, session, home, seg: botSegment(made.id) };
  }
  /** What the laptop wrote after the copy was made, as the sync sends it: the records past what this home holds. */
  async function laterFromLaptop(c: Awaited<ReturnType<typeof copiedHere>>, held: number) {
    await c.laptop.host.sendUser(c.session, { text: "a later note", device: "laptop000000000000", sentAt: c.clock.now(), clientMessageId: "m-2" });
    await flush();
    c.laptop.drivers.for(c.session).end({ text: "noted" });
    await flush();
    return c.laptop.host.history(c.session, { afterSeq: held - 1 });
  }

  test("the copy is still where the sync put it after that start, and a later change from its writer arrives there", async () => {
    const c = await copiedHere();
    const second = await boot({ home: c.home, clock: c.clock, plugins: [], botSource: "records" });
    const held = second.host.head(c.session);
    const view = second.host.get(c.session);
    console.log(`after the start: head ${held}; session known here: ${view !== undefined}; in transcripts: ${existsSync(sessionMetaPath(c.home, c.made.id, c.session))}; in the archive: ${existsSync(join(c.home, "archive", "bots", c.seg))}`);
    expect(held).toBeGreaterThan(0);
    expect(view?.bot).toBe(c.made.id);
    expect(second.host.history(c.session).length).toBe(held);
    const later = await laterFromLaptop(c, held);
    expect(later.length).toBeGreaterThan(0);
    second.host.ingest(c.laptop.host.get(c.session)!, later, { from: "laptop-device", late: false });
    await flush();
    expect(second.host.head(c.session)).toBe(held + later.length);
    expect(second.host.history(c.session).length).toBe(held + later.length);
    expect(existsSync(sessionMetaPath(c.home, c.made.id, c.session))).toBe(true);
    expect(existsSync(join(c.home, "archive", "bots", c.seg))).toBe(false);
    await second.shutdown();
    await c.laptop.shutdown();
  });

  test("a bot this home's own plugin era recorded, dated before the journal, is moved as before", async () => {
    const clock = new FakeClock();
    const home = tempDir();
    const first = await boot({ home, clock, plugins: [], botSource: "records" });
    await first.shutdown();
    const at = journalAt(home);
    // The plugin era's own conversation: its meta and the first record of its log are this home's, none is a copy.
    const id = "old-notes";
    const session = mainSessionIdFor(id);
    const dir = join(home, "transcripts", botSegment(id));
    mkdirSync(dir, { recursive: true });
    writeFileSync(sessionMetaPath(home, id, session), JSON.stringify({ meta: 1, id: session, kind: "bot", bot: id, startedAt: at - 5_000, computer: "This", title: "Old notes" }));
    writeFileSync(sessionLogPath(home, id, session), `${JSON.stringify({ seq: 0, sessionId: session, ts: at - 4_000, epoch: 0, type: "driver", event: { type: "status" } })}\n`);
    clock.advance(60_000);
    const second = await boot({ home, clock, plugins: [], botSource: "records" });
    const archived = second.bots.archivedBots().filter((a) => a.id === id);
    console.log(`archived: ${JSON.stringify(archived)}; journal: ${JSON.stringify(second.bots.records!.journal()?.bots.filter((b) => b.id === id))}`);
    expect(archived.length).toBe(1);
    expect(second.bots.records!.journal()?.bots.find((b) => b.id === id)?.outcome).toBe("moved");
    await second.shutdown();
  });

  test("a later start leaves a copy dated before the journal where the sync put it, and the archived record an earlier start made is as it was", async () => {
    // The other computer's conversation began before this home's move first completed: by its date alone it would qualify.
    const clock = new FakeClock();
    const laptop = await boot({ home: tempDir(), clock, plugins: [], botSource: "records", computer: "Laptop" });
    const made = await laptop.bots.createBot({ name: "Other notes", instructions: "You keep other notes." }, { kind: "user" });
    await laptop.host.sendUser(made.mainSession, { text: "hello", device: "laptop000000000000", sentAt: clock.now(), clientMessageId: "m-1" });
    await flush();
    laptop.drivers.for(made.mainSession).end({ text: "hi" });
    await flush();
    clock.advance(60_000);
    // The record as an earlier start left it: moved, archived, no instructions, made by the move.
    const home = tempDir();
    const seed = await boot({ home, clock, plugins: [], botSource: "records" });
    await seed.shutdown();
    const at = journalAt(home);
    const own = "field-notes";
    const ownSession = mainSessionIdFor(own);
    mkdirSync(join(home, "transcripts", botSegment(own)), { recursive: true });
    writeFileSync(sessionMetaPath(home, own, ownSession), JSON.stringify({ meta: 1, id: ownSession, kind: "bot", bot: own, startedAt: at - 5_000, computer: "This", title: "Field notes" }));
    writeFileSync(sessionLogPath(home, own, ownSession), `${JSON.stringify({ seq: 0, sessionId: ownSession, ts: at - 4_000, epoch: 0, type: "driver", event: { type: "status" } })}\n`);
    clock.advance(60_000);
    const earlier = await boot({ home, clock, plugins: [], botSource: "records" });
    expect(earlier.bots.archivedBots().some((a) => a.id === own)).toBe(true);
    // The copy arrives while this start runs; its date is before the journal's.
    earlier.host.ingest(laptop.host.get(made.mainSession)!, laptop.host.history(made.mainSession), { from: "laptop-device", late: false });
    expect(laptop.host.get(made.mainSession)!.startedAt).toBeLessThan(at);
    await earlier.shutdown();
    const recordFile = join(home, "archive", "bots", botSegment(own), "bot", "bot.json");
    const recordBefore = readFileSync(recordFile, "utf8");
    const journalBefore = JSON.stringify(readFileSync(join(home, ...BOT_MOVE_JOURNAL.split("/")), "utf8"));
    console.log(`an archived record from an earlier start: ${recordBefore.replace(/\s+/g, " ").slice(0, 300)}`);
    clock.advance(60_000);
    const later = await boot({ home, clock, plugins: [], botSource: "records" });
    console.log(`archived after the later start: ${JSON.stringify(later.bots.archivedBots().map((a) => a.id))}; copy in transcripts: ${existsSync(sessionMetaPath(home, made.id, made.mainSession))}`);
    // The earlier record is as it was, and the copy made no record.
    expect(later.bots.archivedBots().map((a) => a.id)).toEqual([own]);
    expect(readFileSync(recordFile, "utf8")).toBe(recordBefore);
    expect(JSON.stringify(readFileSync(join(home, ...BOT_MOVE_JOURNAL.split("/")), "utf8"))).toBe(journalBefore);
    expect(later.bots.records!.get(made.id)).toBeUndefined();
    // The copy is where the sync put it and still known to the host.
    expect(existsSync(sessionMetaPath(home, made.id, made.mainSession))).toBe(true);
    expect(existsSync(join(home, "archive", "bots", botSegment(made.id)))).toBe(false);
    expect(later.host.head(made.mainSession)).toBeGreaterThan(0);
    await later.shutdown();
    await laptop.shutdown();
  });
});
