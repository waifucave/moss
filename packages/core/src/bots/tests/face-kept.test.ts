// A bot's look kept as its own (face.ts, the owner's ruling of 2026-12-18): worked out from its name once, at whichever
// door made it, and stored, the kit's seed with it; a rename never changes it. A record an earlier build wrote is
// completed where it is read, never written for that alone (the bots' sync sees no change), and its look is stored with
// its next real change. A trait the person picked is never replaced.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { makeBot } from "@waifucave/moss-plugin-sdk/faces-kit";
import { completeFace, faceComplete } from "../face";
import { recordFile } from "../records";
import { boot, removeTemps, tempDir } from "./fixtures";

afterEach(removeTemps);

const start = (home: string) => boot({ home, plugins: [], botSource: "records" });
const onDisk = (home: string, id: string) => JSON.parse(readFileSync(recordFile(home, id), "utf8")) as { face?: Record<string, unknown>; name: string };
const WHOLE = ["color", "eyes", "seed", "shape", "temper"];
/** What the kit draws, as numbers: the outline, the eyes, the breathing (a drawing from the same seed is the same). */
const drawing = (b: ReturnType<typeof makeBot>) => JSON.stringify({ outline: b.outline, eye: b.eye, face: b.face, breath: b.breathSeconds, home: b.home, tilt: b.tilt, shape: b.shape, color: b.color, temper: b.temper });

describe("a bot's look", () => {
  test("material is optional, survives partial edits and can be changed back", async () => {
    const home = tempDir();
    const b = await start(home);
    const made = await b.bots.createBot({ name: "Sky", face: { material: "glow" } }, { kind: "user" });
    await b.bots.editBot(made.id, { face: { eyes: "dot" } });
    expect(onDisk(home, made.id).face).toEqual({ ...made.face, eyes: "dot", material: "glow" });
    await b.bots.editBot(made.id, { face: { material: "flat" } });
    expect(onDisk(home, made.id).face).toEqual({ ...made.face, eyes: "dot", material: "flat" });
    await b.shutdown();
  });

  test("a new bot holds its whole look, the one its name gives (the kit's seed too), in its record", async () => {
    const home = tempDir();
    const b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    expect(made.face).toEqual(completeFace("Nova"));
    expect(Object.keys(made.face!).sort()).toEqual(WHOLE);
    expect(made.face!.seed).toBe(makeBot("Nova").hash);
    expect(onDisk(home, made.id).face).toEqual(completeFace("Nova"));
    await b.shutdown();
  });

  test("a bot a bot made (its MakeBot, yes'd) holds its whole look too", async () => {
    const home = tempDir();
    const b = await start(home);
    await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    const asked = await b.bots.records!.proposeByBot("nova", { name: "Scout", instructions: "Find things.", face: { shape: "drop" } }, []);
    expect("proposal" in asked).toBe(true);
    const r = await b.bots.records!.answerProposal((asked as { proposal: { id: string } }).proposal.id, true);
    expect(r).toEqual({ outcome: "made", id: "scout" });
    expect(b.bots.records!.record("scout")!.face).toEqual(completeFace("Scout", { shape: "drop" }));
    expect(b.bots.records!.get("scout")!.face!.shape).toBe("drop");
    await b.shutdown();
  });

  test("a rename keeps the look and the seed, in the store and after a restart", async () => {
    const home = tempDir();
    let b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    const look = made.face;
    await b.bots.editBot(made.id, { name: "Orbit" });
    expect(b.bots.records!.get(made.id)).toMatchObject({ name: "Orbit", face: look });
    expect(b.bots.records!.get(made.id)!.face!.seed).toBe(makeBot("Nova").hash);
    await b.shutdown();
    b = await start(home);
    expect(b.bots.records!.get(made.id)).toMatchObject({ name: "Orbit", face: look });
    expect(onDisk(home, made.id).face).toEqual(look);
    await b.shutdown();
  });

  test("the face drawn before and after a rename comes from the same seed, so it is the same drawing", () => {
    const look = completeFace("Nova");
    expect(drawing(makeBot("Orbit", look as never))).toBe(drawing(makeBot("Nova", look as never)));
    expect(drawing(makeBot("Orbit", look as never))).toBe(drawing(makeBot("Nova")));
  });

  test("a face without a seed draws from the name as before: the name's own seed is the same drawing", () => {
    for (const name of ["Nova", "MOSS", "Juniper", "a b c", ""]) {
      const plain = makeBot(name);
      expect(drawing(makeBot(name, { seed: plain.hash }))).toBe(drawing(plain));
      // A seed the kit can't take is ignored: the name's own.
      expect(drawing(makeBot(name, { seed: -1 }))).toBe(drawing(plain));
      expect(drawing(makeBot(name, { seed: 1.5 }))).toBe(drawing(plain));
    }
  });

  test("a picked trait is never replaced: not at making, not by a rename, not by a face that leaves it out", async () => {
    const home = tempDir();
    const b = await start(home);
    const made = await b.bots.createBot({ name: "Nova", face: { color: "sky" } }, { kind: "user" });
    expect(made.face).toEqual(completeFace("Nova", { color: "sky" }));
    await b.bots.editBot(made.id, { name: "Orbit" });
    expect(b.bots.records!.get(made.id)!.face!.color).toBe("sky");
    // A face with only the shape changed keeps the colour, eyes, temper and seed it held.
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

  test("an existing bot an earlier build wrote with no face shows the look its name gives; its record is left as it was until its next real change", async () => {
    const home = tempDir();
    let b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    await b.shutdown();
    // As an earlier build left it: no face in the record.
    const older = onDisk(home, made.id);
    delete older.face;
    writeFileSync(recordFile(home, made.id), JSON.stringify(older, null, 2));
    const before = readFileSync(recordFile(home, made.id), "utf8");
    b = await start(home);
    expect(b.bots.records!.get(made.id)!.face).toEqual(completeFace("Nova"));
    expect(b.bots.records!.record(made.id)!.face).toBeUndefined();
    await b.shutdown();
    b = await start(home);
    expect(readFileSync(recordFile(home, made.id), "utf8")).toBe(before);
    // Its next real change (a rename) stores the look it had: the name's before the rename.
    await b.bots.editBot(made.id, { name: "Orbit" });
    expect(b.bots.records!.get(made.id)!.face).toEqual(completeFace("Nova"));
    expect(onDisk(home, made.id).face).toEqual(completeFace("Nova"));
    await b.shutdown();
  });

  test("an earlier build's record with one trait picked keeps it; the rest of its look comes from its name", async () => {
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
    expect(b.bots.records!.record(made.id)!.face).toEqual({ shape: "cup" });
    await b.shutdown();
  });

  test("from another computer: a record is kept as it came (the sync's value); one with no face shows the look of the name it holds", async () => {
    const home = tempDir();
    const b = await start(home);
    const store = b.bots.records!;
    const adopted = store.adopt("lumen", { name: "Lumen", madeBy: { kind: "user" }, instructions: "" });
    expect(adopted.face).toEqual(completeFace("Lumen"));
    expect(store.record("lumen")!.face).toBeUndefined();
    // Renamed there by an earlier build, which sends no face: the newer edit decides the record, and the look is the
    // one the winning record's name gives.
    const { view } = store.takeSynced("lumen", { name: "Lantern", madeBy: { kind: "user" }, instructions: "" });
    expect(view).toMatchObject({ name: "Lantern", face: completeFace("Lantern") });
    expect(store.record("lumen")!.face).toBeUndefined();
    // A version that carries the whole look keeps it.
    const other = completeFace("Other");
    expect(store.takeSynced("lumen", { name: "Lantern", madeBy: { kind: "user" }, face: other, instructions: "" }).view.face).toEqual(other);
    expect(store.record("lumen")!.face).toEqual(other);
    await b.shutdown();
  });

  test("a record from a newer build (fields this build does not know, in the face and the maker too) is read, kept, and given back unchanged after an edit of a known field", async () => {
    const home = tempDir();
    let b = await start(home);
    const made = await b.bots.createBot({ name: "Nova" }, { kind: "user" });
    await b.shutdown();
    // As a newer build left it: a face trait and a record field this build has never heard of.
    const newer = onDisk(home, made.id) as unknown as Record<string, any>;
    newer.face = { shape: "cup", glow: 3 };
    newer.futureField = { x: 1 };
    newer.madeBy = { kind: "user", futureBy: "yes" };
    writeFileSync(recordFile(home, made.id), JSON.stringify(newer, null, 2));
    b = await start(home);
    const held = b.bots.records!.record(made.id)! as unknown as Record<string, any>;
    expect(b.bots.records!.record(made.id)).toBeDefined();
    expect(held.face).toEqual({ shape: "cup", glow: 3 });
    expect(held.futureField).toEqual({ x: 1 });
    expect((b.bots.records!.get(made.id)!.face as unknown as Record<string, unknown>).glow).toBe(3);
    await b.bots.editBot(made.id, { greeting: "Hello there." });
    const after = onDisk(home, made.id) as unknown as Record<string, any>;
    console.log(`unknown fields after an edit: face ${JSON.stringify(after.face)}; futureField ${JSON.stringify(after.futureField)}; madeBy ${JSON.stringify(after.madeBy)}`);
    expect(after.greeting).toBe("Hello there.");
    expect(after.futureField).toEqual({ x: 1 });
    expect(after.madeBy).toEqual({ kind: "user", futureBy: "yes" });
    expect(after.face).toEqual({ ...(completeFace("Nova", { shape: "cup" }) as unknown as Record<string, unknown>), glow: 3 });
    await b.shutdown();
  });

  test("completeFace keeps a colour given as #rrggbb, and a whole face is left as it is", () => {
    expect(completeFace("Nova", { color: "#112233" }).color).toBe("#112233");
    const full = completeFace("Nova");
    expect(faceComplete(full)).toBe(true);
    expect(completeFace("Someone else", full)).toEqual(full);
  });
});
