// The model's files (`src/local-model/files.ts`): fetched once into the home, from a server on this computer that stands in for the release.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeLocalEngineManifest } from "@waifucave/clover-provider-runtime";
import { cantSaveText, ModelFiles, NO_ROOM_FOR_BOTH_TEXT, noRoomText, NOT_BY_PROXY_TEXT, UNREACHABLE_TEXT, WRONG_FILE_TEXT, type ModelFilesOptions } from "../../src/local-model/files";
import type { ModelFilesChoice } from "../../src/local-model/files-choice";
import { modelFolder, modelsRoot } from "../../src/local-model/where";
import { cleanUp, cleanUpWith, fileServer, madeUp, madeUpModel, temp, until, type FileServer } from "./helpers";

afterEach(cleanUp);

const GIB = 1024 ** 3;
const WEIGHTS = madeUp("small.gguf", 300_000), EYES = madeUp("eyes.gguf", 50_000);
const model = madeUpModel({ weights: WEIGHTS, vision: EYES });
const server = (): Promise<FileServer> => fileServer({ "small.gguf": WEIGHTS, "eyes.gguf": EYES });

function make(s: FileServer, o: Partial<ModelFilesOptions> & { home?: string } = {}) {
  const now: { choice?: ModelFilesChoice; said: string[] } = { said: [] };
  const home = o.home ?? temp();
  const files: ModelFiles = new ModelFiles({
    home, model, wanted: () => true, choice: () => now.choice, others: () => [], busy: () => false, conditions: async () => undefined, free: async () => 100 * GIB, env: {},
    fetch: s.fetch, changed: () => { now.said.push(files.state().at); }, waits: { firstMs: 1, againMs: 10, brokeMs: 1, lookMs: 1 }, ...o,
  });
  cleanUpWith(() => files.close());
  return { files, now, home, dir: modelFolder(home, model), at: (what: string) => until(() => files.state().at === what) };
}
const here = async (m: ReturnType<typeof make>) => { await m.at("here"); expect(m.files.state()).toEqual({ at: "here", total: 350_000 }); };
const kept = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

describe("the model's files", () => {
  test("they come by themselves, are checked, and the next start asks for nothing", async () => {
    const s = await server();
    const m = make(s);
    expect(await m.files.whole()).toBeUndefined();
    m.files.follow();
    await here(m);
    expect(s.asked).toEqual(["small.gguf", "eyes.gguf"]);
    expect(kept(m.dir)).toEqual(["eyes.gguf", "model.json", "small.gguf"]);
    expect(readFileSync(join(m.dir, "small.gguf")).equals(WEIGHTS)).toBe(true);
    expect(await m.files.whole()).toMatchObject({ dir: m.dir, weights: join(m.dir, "small.gguf"), vision: join(m.dir, "eyes.gguf") });

    const next = make(s, { home: m.home });
    expect(await next.files.whole()).toMatchObject({ dir: m.dir });
    next.files.follow();
    await Bun.sleep(30);
    expect(s.asked).toHaveLength(2);
  });

  test("a connection that breaks off goes on where it ended, and so does the next start of the engine", async () => {
    const s = await server();
    s.breakAfter(100_000);
    const m = make(s, { waits: { firstMs: 1, brokeMs: 60_000, lookMs: 1 } });
    m.files.follow();
    await until(() => (m.files.state() as { why?: string }).why !== undefined);
    expect(m.files.state()).toMatchObject({ at: "waiting", why: UNREACHABLE_TEXT, total: 350_000 });
    const got = (m.files.state() as { bytes: number }).bytes;
    expect(got).toBeGreaterThan(0);
    expect(got).toBeLessThanOrEqual(100_000);
    expect(kept(m.dir)).toEqual(["small.gguf.part"]);
    await m.files.close();

    const next = make(s, { home: m.home });
    expect(await next.files.whole()).toBeUndefined();
    expect(next.files.state()).toMatchObject({ at: "waiting", bytes: got });
    s.breakAfter(50_000);
    next.files.follow();
    await here(next);
    expect(s.asked[0]).toBe("small.gguf");
    expect(s.asked[1]).toBe(`small.gguf from ${got}`);
    expect(s.asked).toHaveLength(4);
    expect(readFileSync(join(m.dir, "small.gguf")).equals(WEIGHTS)).toBe(true);
  });

  test("a server that only gives the whole file is taken from the beginning", async () => {
    const s = await server();
    s.breakAfter(100_000);
    s.whole = true;
    const m = make(s);
    m.files.follow();
    await here(m);
    expect(s.asked).toEqual(["small.gguf", "small.gguf", "eyes.gguf"]);
    expect(readFileSync(join(m.dir, "small.gguf")).equals(WEIGHTS)).toBe(true);
  });

  test("downloaded again: the copy that is here stays until the new one is whole and checked, a restart in between included", async () => {
    const s = await server();
    const m = make(s, { waits: { firstMs: 1, brokeMs: 60_000, lookMs: 1 } });
    await m.files.whole();
    m.files.follow();
    await here(m);
    const first = statSync(join(m.dir, "small.gguf")).ino;
    s.breakAfter(100_000);
    expect(await m.files.again(false)).toBe("beside");
    m.files.follow(true);
    await until(() => (m.files.state() as { why?: string }).why !== undefined);
    expect(m.files.state()).toMatchObject({ at: "waiting", beside: true });
    expect(await m.files.whole()).toMatchObject({ dir: m.dir });
    expect(kept(m.dir)).toEqual(["eyes.gguf", "model.json", "small.gguf"]);
    await m.files.close();

    const next = make(s, { home: m.home });
    const old = await next.files.whole();
    expect([old?.dir, next.files.state()]).toMatchObject([m.dir, { beside: true }]);
    next.files.follow();
    await here(next);
    expect(s.asked.at(-2)).toMatch(/^small\.gguf from \d+$/);
    // Whole beside the other: what runs is the old one until the engine lets go of it.
    expect(next.files.runs(old!)).toBe(false);
    const now = await next.files.whole();
    expect([now?.dir, next.files.runs(now!), kept(modelsRoot(m.home)).length]).toEqual([m.dir, true, 1]);
    expect(statSync(join(m.dir, "small.gguf")).ino).not.toBe(first);
  });

  test("downloaded again with no room for two: said, and the one here goes first only on his yes; none at all where even that is too little", async () => {
    const s = await server();
    let free = 100 * GIB;
    const m = make(s, { free: async () => free });
    await m.files.whole();
    m.files.follow();
    await here(m);
    free = 3 * GIB - 100_000;
    expect(await m.files.again(false)).toEqual({ why: NO_ROOM_FOR_BOTH_TEXT });
    expect(m.files.state()).toEqual({ at: "here", total: 350_000, tight: true });
    expect(await m.files.again(true)).toBe("first");
    free = GIB;
    expect(await m.files.again(true)).toEqual({ why: noRoomText(GIB) });
    expect(kept(m.dir)).toEqual(["eyes.gguf", "model.json", "small.gguf"]);
  });

  test("a new copy that isn't the right file is thrown away, and he keeps the one that is here", async () => {
    const s = await server();
    const m = make(s);
    await m.files.whole();
    m.files.follow();
    await here(m);
    s.put("small.gguf", madeUp("another.gguf", 300_000));
    await m.files.again(false);
    m.files.follow(true);
    await m.at("stopped");
    expect(m.files.state()).toMatchObject({ why: WRONG_FILE_TEXT, beside: true });
    await m.files.keep();
    await here(m);
    expect([readFileSync(join(m.dir, "small.gguf")).equals(WEIGHTS), kept(modelsRoot(m.home)).length]).toEqual([true, 1]);
  });

  test("behind a proxy, with no way out beside it, the line says that MOSS's downloads don't go through it, not that GitHub is away", async () => {
    const s = await server();
    s.status = 503;
    for (const [env, says] of [[{ HTTPS_PROXY: "http://proxy.test:3128" }, NOT_BY_PROXY_TEXT], [{}, UNREACHABLE_TEXT]] as const) {
      const m = make(s, { env });
      m.files.follow();
      await until(() => (m.files.state() as { why?: string }).why !== undefined);
      expect(m.files.state()).toMatchObject({ at: "waiting", why: says });
    }
  });

  test("a file that isn't the right one is thrown away and never run, said once, and asked for again only by the person", async () => {
    const s = await server();
    const other = Buffer.from(WEIGHTS);
    other[7]! ^= 1;
    s.put("small.gguf", other);
    const m = make(s);
    m.files.follow();
    await m.at("stopped");
    expect(m.files.state()).toMatchObject({ why: WRONG_FILE_TEXT, bytes: 0 });
    expect(kept(m.dir)).toEqual([]);
    expect(await m.files.whole()).toBeUndefined();
    m.files.follow();
    await Bun.sleep(40);
    expect(s.asked).toEqual(["small.gguf"]);

    s.put("small.gguf", WEIGHTS);
    m.files.follow(true);
    await here(m);
  });

  test("one of another size isn't taken at all", async () => {
    const s = await server();
    s.put("small.gguf", madeUp("small.gguf", 200_000));
    const m = make(s);
    m.files.follow();
    await m.at("stopped");
    expect([kept(m.dir), s.asked]).toEqual([[], ["small.gguf"]]);
  });

  test("a part that went bad on the disk is fetched once more, whole", async () => {
    const s = await server();
    const m = make(s);
    mkdirSync(m.dir, { recursive: true });
    writeFileSync(join(m.dir, "small.gguf.part"), Buffer.alloc(120_000, 1));
    m.files.follow();
    await here(m);
    expect(s.asked).toEqual(["small.gguf from 120000", "small.gguf", "eyes.gguf"]);
    expect(readFileSync(join(m.dir, "small.gguf")).equals(WEIGHTS)).toBe(true);
  });

  test("with too little room nothing is fetched and a sentence says so; it goes on when there is room", async () => {
    const s = await server();
    let free = 1.2 * GIB;
    const m = make(s, { free: async () => free });
    m.files.follow();
    await m.at("stopped");
    expect(m.files.state()).toMatchObject({ why: noRoomText(free) });
    expect(noRoomText(free)).toBe("It needs 3 GB of free space, and there is 1.2 GB.");
    await Bun.sleep(40);
    expect(s.asked).toEqual([]);
    free = 4 * GIB;
    await here(m);
  });

  test("it waits for a better moment and says for what; the person's own word begins it at once", async () => {
    const s = await server();
    const m = make(s, { conditions: async () => "The battery is low." });
    m.files.follow();
    await until(() => (m.files.state() as { why?: string }).why !== undefined);
    expect(m.files.state()).toMatchObject({ at: "waiting", why: "The battery is low.", bytes: 0 });
    await Bun.sleep(30);
    expect(s.asked).toEqual([]);
    m.files.follow(true);
    await here(m);
  });

  test("a moment that turns bad on the way holds it, and it goes on from there", async () => {
    const s = await server();
    s.slowMs = 5;
    let bad: string | undefined;
    const m = make(s, { conditions: async () => bad, waits: { firstMs: 1, againMs: 5, brokeMs: 1, lookMs: 1 } });
    m.files.follow();
    await until(() => (m.files.state() as { bytes?: number }).bytes! > 0);
    bad = "It waits for the charger.";
    await until(() => m.files.state().at === "waiting");
    expect(m.files.state()).toMatchObject({ why: bad });
    bad = undefined;
    await here(m);
    expect(s.asked.length).toBeGreaterThan(2);
    expect(s.asked[1]).toMatch(/^small\.gguf from \d+$/);
  });

  test("beside a turn nothing is fetched; it goes on after it, and a person is told nothing of that", async () => {
    const s = await server();
    s.slowMs = 5;
    let turn = false;
    const m = make(s, { busy: () => turn });
    m.files.follow();
    await until(() => (m.files.state() as { bytes?: number }).bytes! > 0);
    turn = true;
    await Bun.sleep(60);
    const sent = s.sent("small.gguf");
    await Bun.sleep(100);
    expect(s.sent("small.gguf")).toBe(sent);
    expect(sent).toBeLessThan(300_000);
    expect(m.files.state().at).toBe("coming");
    turn = false;
    await here(m);
    expect(new Set(m.now.said)).toEqual(new Set(["coming", "here"]));
  });

  test("a turn that is already going when the download is due holds it without the disk being gone through again and again", async () => {
    const s = await server();
    let turn = true, tries = 0;
    const m = make(s, { busy: () => turn, free: async () => { tries++; return 100 * GIB; } });
    mkdirSync(m.dir, { recursive: true });
    writeFileSync(join(m.dir, "small.gguf.part"), WEIGHTS.subarray(0, 200_000));
    await m.files.whole();
    m.files.follow();
    await Bun.sleep(100);
    expect([tries, s.asked, m.files.state().at]).toEqual([0, [], "coming"]);
    turn = false;
    await here(m);
    expect(s.asked).toEqual(["small.gguf from 200000", "eyes.gguf"]);
  });

  test.skipIf(process.platform === "win32")("a copy in an app here that can't be read is fetched like any other", async () => {
    const s = await server();
    const app = temp();
    mkdirSync(join(app, "model"));
    writeFileSync(join(app, "model", "small.gguf"), WEIGHTS);
    writeFileSync(join(app, "model", "eyes.gguf"), EYES);
    writeLocalEngineManifest(app, model);
    chmodSync(join(app, "model", "small.gguf"), 0);
    const m = make(s, { others: () => [app] });
    m.files.follow();
    await here(m);
    expect(s.asked).toEqual(["small.gguf"]);
  });

  test("a folder that can't be written to is said as that, not as GitHub's; it goes on once it can be", async () => {
    const s = await server();
    const m = make(s);
    writeFileSync(join(m.home, "run"), "in the way");
    m.files.follow();
    await until(() => (m.files.state() as { why?: string }).why !== undefined);
    expect(m.files.state()).toMatchObject({ at: "stopped", why: cantSaveText(m.dir) });
    expect(s.asked).toEqual([]);
    // One line of the settings list, whatever the folder's name.
    expect(cantSaveText(`/home/${"long/".repeat(60)}run`).length).toBeLessThanOrEqual(200);
    rmSync(join(m.home, "run"));
    await here(m);
  });

  test("paused, it stops and keeps what came; removed, nothing of it stays and nothing is fetched until the person asks", async () => {
    const s = await server();
    s.slowMs = 5;
    const m = make(s);
    m.files.follow();
    await until(() => (m.files.state() as { bytes?: number }).bytes! > 0);
    m.now.choice = "paused";
    m.files.follow();
    await Bun.sleep(40);
    const asked = s.asked.length;
    expect(m.files.state().at).toBe("paused");
    expect(kept(m.dir)).toEqual(["small.gguf.part"]);
    await Bun.sleep(40);
    expect(s.asked).toHaveLength(asked);

    m.now.choice = undefined;
    m.files.follow(true);
    await here(m);
    m.now.choice = "removed";
    await m.files.remove();
    m.files.follow();
    await Bun.sleep(30);
    expect([m.files.state().at, existsSync(modelsRoot(m.home)), await m.files.whole()]).toEqual(["removed", false, undefined]);
    const before = s.asked.length;
    m.now.choice = undefined;
    m.files.follow(true);
    await here(m);
    expect(s.asked.slice(before)).toEqual(["small.gguf", "eyes.gguf"]);
  });

  test("a copy an app here still carries runs where it is, and is taken over with nothing fetched", async () => {
    const s = await server();
    const app = temp();
    mkdirSync(join(app, "model"));
    writeFileSync(join(app, "model", "small.gguf"), WEIGHTS);
    writeFileSync(join(app, "model", "eyes.gguf"), EYES);
    writeLocalEngineManifest(app, model);
    const m = make(s, { others: () => [app] });
    expect(await m.files.whole()).toMatchObject({ dir: join(app, "model") });
    m.files.follow();
    await here(m);
    expect(s.asked).toEqual([]);
    expect(await m.files.whole()).toMatchObject({ dir: m.dir });
    expect(kept(join(app, "model"))).toEqual(["eyes.gguf", "small.gguf"]);
  });

  test("a new model comes beside the old one, which runs until the new one is whole", async () => {
    const s = await server();
    const old = make(s);
    old.files.follow();
    await here(old);
    const later = madeUpModel({ id: "later", weights: madeUp("small.gguf", 200_000), vision: EYES });
    s.put("small.gguf", madeUp("small.gguf", 200_000));
    s.breakAfter(20_000);
    const next = make(s, { home: old.home, model: later, waits: { firstMs: 1, brokeMs: 60_000 } });
    expect((await next.files.whole())?.model.id).toBe(model.id);
    next.files.follow();
    await until(() => (next.files.state() as { why?: string }).why !== undefined);
    expect((await next.files.whole())?.model.id).toBe(model.id);
    next.files.follow(true);
    await next.at("here");
    expect((await next.files.whole())?.model.id).toBe("later");
    await next.files.clearOlder();
    expect(readdirSync(modelsRoot(old.home)).map((d) => d.split("-")[0])).toEqual(["later"]);
  });

  test("a file that changed since it was checked is checked again: the same bytes stay, others are never run", async () => {
    const s = await server();
    const m = make(s);
    m.files.follow();
    await here(m);
    const path = join(m.dir, "small.gguf");
    utimesSync(path, new Date(), new Date(Date.now() - 60_000));
    expect(await make(s, { home: m.home }).files.whole()).toMatchObject({ dir: m.dir });
    const other = Buffer.from(WEIGHTS);
    other[9]! ^= 1;
    writeFileSync(path, other);
    expect(statSync(path).size).toBe(300_000);
    const next = make(s, { home: m.home });
    expect(await next.files.whole()).toBeUndefined();
    next.files.follow();
    await here(next);
    expect(readFileSync(path).equals(WEIGHTS)).toBe(true);
    expect(s.asked).toEqual(["small.gguf", "eyes.gguf", "small.gguf"]);
  });
});
