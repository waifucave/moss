// The one-time move and a bot conversation copied from another computer (spec §6.4, §8.5 "Transcripts"; move.ts):
// the copy of a bot's conversation that the sessions' sync wrote here (`DurableSessionHost.ingest`) is another
// computer's bot, not a bot of this home's plugin era, whatever its start date. A later start of this home leaves it
// where the sync put it: no record of it is made here, and nothing of it goes into the archive.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BOT_MOVE_JOURNAL, BotMoveJournal } from "@waifucave/moss-protocol";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { botSegment, sessionMetaPath } from "../../sessions/ids";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const journalAt = (home: string) => BotMoveJournal.parse(JSON.parse(readFileSync(join(home, ...BOT_MOVE_JOURNAL.split("/")), "utf8"))).at;

describe("the move on a home that holds another computer's bot conversation", () => {
  test("a start after the sessions' sync copied another computer's bot conversation here makes no record of that bot and archives nothing of it", async () => {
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
});
