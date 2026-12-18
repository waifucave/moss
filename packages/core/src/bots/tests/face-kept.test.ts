// A bot's look kept as its own (face.ts, the owner's ruling of 2026-12-18): worked out from its name once, at whichever
// door made it, and stored; a rename never changes it; a record an earlier build wrote takes its look once at the start;
// a trait the person picked is never replaced.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { completeFace, faceComplete } from "../face";
import { recordFile } from "../records";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const start = (home: string) => boot({ home, plugins: [], botSource: "records" });
const onDisk = (home: string, id: string) => JSON.parse(readFileSync(recordFile(home, id), "utf8")) as { face?: Record<string, string>; name: string };

describe("a bot's look", () => {
  test("a new bot holds all four traits, the ones its name gives, in its record", async () => {
    const home = tempDir();
    const b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    expect(made.face).toEqual(completeFace("Nova"));
    expect(Object.keys(made.face!).sort()).toEqual(["color", "eyes", "shape", "temper"]);
    expect(onDisk(home, made.id).face).toEqual(completeFace("Nova"));
    await b.shutdown();
  });

  test("a bot a bot made (its MakeBot, yes'd) holds all four too", async () => {
    const home = tempDir();
    const b = await start(home);
    await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    const asked = await b.bots.records!.proposeByBot("nova", { name: "Scout", instructions: "Find things.", face: { shape: "drop" } }, []);
    expect("proposal" in asked).toBe(true);
    const r = await b.bots.records!.answerProposal((asked as { proposal: { id: string } }).proposal.id, true);
    expect(r).toEqual({ outcome: "made", id: "scout" });
    expect(b.bots.records!.get("scout")!.face).toEqual(completeFace("Scout", { shape: "drop" }));
    expect(b.bots.records!.get("scout")!.face!.shape).toBe("drop");
    await b.shutdown();
  });

  test("a rename keeps the look, in the store and after a restart", async () => {
    const home = tempDir();
    let b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    const look = made.face;
    await b.bots.editBot(made.id, { name: "Orbit" });
    expect(b.bots.records!.get(made.id)).toMatchObject({ name: "Orbit", face: look });
    await b.shutdown();
    b = await start(home);
    expect(b.bots.records!.get(made.id)).toMatchObject({ name: "Orbit", face: look });
    expect(onDisk(home, made.id).face).toEqual(look);
    await b.shutdown();
  });

  test("a picked trait is never replaced: not at making, not by a rename, not by a face that leaves it out", async () => {
    const home = tempDir();
    const b = await start(home);
    const made = await b.bots.createBot({ name: "Nova", face: { color: "sky" } }, { kind: "user" });
    expect(made.face).toEqual(completeFace("Nova", { color: "sky" }));
    await b.bots.editBot(made.id, { name: "Orbit" });
    expect(b.bots.records!.get(made.id)!.face!.color).toBe("sky");
    // A face with only the shape changed keeps the colour, eyes and temper it held.
    await b.bots.editBot(made.id, { face: { shape: "gem" } });
    expect(b.bots.records!.get(made.id)!.face).toEqual({ ...made.face, shape: "gem" });
    await b.shutdown();
  });

  test("a face cleared takes the look the name gives now, stored again", async () => {
    const home = tempDir();
    const b = await start(home);
    const made = await b.bots.createBot({ name: "Nova", face: { color: "sky", shape: "gem" } }, { kind: "user" });
    await b.bots.editBot(made.id, { name: "Orbit" });
    await b.bots.editBot(made.id, { face: null });
    expect(b.bots.records!.get(made.id)!.face).toEqual(completeFace("Orbit"));
    expect(onDisk(home, made.id).face).toEqual(completeFace("Orbit"));
    await b.shutdown();
  });

  test("an existing bot an earlier build wrote with no face takes the look its name gives, stored once at the start", async () => {
    const home = tempDir();
    let b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    await b.shutdown();
    // As an earlier build left it: no face in the record.
    const older = onDisk(home, made.id);
    delete older.face;
    writeFileSync(recordFile(home, made.id), JSON.stringify(older, null, 2));
    b = await start(home);
    expect(b.bots.records!.get(made.id)!.face).toEqual(completeFace("Nova"));
    expect(onDisk(home, made.id).face).toEqual(completeFace("Nova"));
    const stored = readFileSync(recordFile(home, made.id), "utf8");
    await b.shutdown();
    // Stored once: the next start writes nothing, and a rename then keeps it.
    b = await start(home);
    expect(readFileSync(recordFile(home, made.id), "utf8")).toBe(stored);
    await b.bots.editBot(made.id, { name: "Orbit" });
    expect(b.bots.records!.get(made.id)!.face).toEqual(completeFace("Nova"));
    await b.shutdown();
  });

  test("an earlier build's record with one trait picked keeps it; the others are stored from its name", async () => {
    const home = tempDir();
    let b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    await b.shutdown();
    const older = onDisk(home, made.id);
    older.face = { shape: "cup" };
    writeFileSync(recordFile(home, made.id), JSON.stringify(older, null, 2));
    b = await start(home);
    expect(b.bots.records!.get(made.id)!.face).toEqual(completeFace("Nova", { shape: "cup" }));
    expect(b.bots.records!.get(made.id)!.face!.shape).toBe("cup");
    await b.shutdown();
  });

  test("from another computer: a bot with no face (an earlier build's) takes its name's look; a later version with none keeps the look held here", async () => {
    const home = tempDir();
    const b = await start(home);
    const store = b.bots.records!;
    const adopted = store.adopt("lumen", { name: "Lumen", madeBy: { kind: "user" }, instructions: "" });
    expect(adopted.face).toEqual(completeFace("Lumen"));
    const look = adopted.face;
    // Renamed there by an earlier build, which sends no face: the look held here stays.
    const { view } = store.takeSynced("lumen", { name: "Lantern", madeBy: { kind: "user" }, instructions: "" });
    expect(view).toMatchObject({ name: "Lantern", face: look });
    // A version that carries the whole look takes it.
    const other = completeFace("Other");
    expect(store.takeSynced("lumen", { name: "Lantern", madeBy: { kind: "user" }, face: other, instructions: "" }).view.face).toEqual(other);
    await b.shutdown();
  });

  test("completeFace keeps a colour given as #rrggbb, and a complete face is left as it is", () => {
    expect(completeFace("Nova", { color: "#112233" }).color).toBe("#112233");
    const full = completeFace("Nova");
    expect(faceComplete(full)).toBe(true);
    expect(completeFace("Someone else", full)).toEqual(full);
  });
});
