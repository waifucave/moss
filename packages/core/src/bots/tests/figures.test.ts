// A bot's character on a paired phone: what is listed, what a hash gives and what is refused.
import { afterEach, describe, expect, test } from "bun:test";
import { BOT_FIGURE_PIECE, BOTS_METHODS, MOSS_METHODS, peerCallVerdict, paramsFor } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotFigures, type BotFiguresDeps } from "../figures";
import { botRecordMethods } from "../records-rpc";

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const PACKS = "acme.packs";
const FILES = { file: { kinds: [{ ext: [".model3.json"], type: "json" }, { ext: [".moc3"], type: "binary", maxBytes: 8 * 1024 * 1024 }, { ext: [".png"], type: "image" }] } };

/** A bundled plugin that draws, and a pack of somebody else's with a model in `model/`. */
function home(o: { answer?: unknown; source?: string; files?: Record<string, Uint8Array | string>; main?: string; part?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-figures-")));
  made.push(root);
  const draws = join(root, "draws"), pack = join(root, "pack");
  mkdirSync(join(draws, "phone"), { recursive: true });
  mkdirSync(join(pack, "model"), { recursive: true });
  writeFileSync(join(draws, "phone", "page.js"), "the page");
  writeFileSync(join(pack, "moss.json"), "{}");
  writeFileSync(join(pack, "outside.moc3"), "beside the model, not of it");
  const files = o.files ?? { "one.model3.json": "{}", "one.moc3": new Uint8Array(BOT_FIGURE_PIECE + 10).fill(7), "one.png": "picture", "notes.html": "<p>", "moss.json": "{}" };
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(pack, "model", name), bytes);
  const records = new Map<string, Record<string, unknown>>([
    ["acme/draws", { id: "acme/draws", enabled: true, state: "running", treeHash: "d1", folder: draws, source: o.source ?? "bundled" }],
    ["pack", { id: "pack", enabled: true, state: "running", treeHash: "p1", folder: pack, source: "folder" }],
  ]);
  if (o.part !== undefined && !o.part.includes("..")) records.set(`acme/draws/${o.part}`, { id: `acme/draws/${o.part}`, enabled: true, state: "running", treeHash: "a1", folder: join(draws, o.part), source: "bundled" });
  const entry = (pluginId: string, point: string, value: Record<string, unknown>) => ({ pluginId, point, ref: `${point}/0`, entryId: value.id, value, state: "active" });
  const asked: unknown[] = [];
  const registry = {
    get: (id: string) => records.get(id),
    points: () => [{ name: PACKS, shape: "list", declaredBy: { pluginId: "acme/draws", ref: "ui/0" }, spot: false, active: true, decl: { shape: "list", files: FILES } }],
    entries: (point: string) => point === "figures" ? [entry("acme/draws", "figures", { id: "phone", page: "phone/page.js", handler: "which", ...(o.part === undefined ? {} : { plugin: o.part }) })]
      : point === PACKS ? [entry("pack", PACKS, { id: "one", file: o.main ?? "model/one.model3.json" })] : [],
  } as unknown as BotFiguresDeps["registry"];
  const says = { answer: "answer" in o ? o.answer : { point: PACKS, plugin: "pack", entry: "one", field: "file", name: "One", about: { format: "test" } } };
  const told: string[] = [];
  const figures = new BotFigures({ registry, home: root, changed: (bot) => told.push(bot), gatherMs: 5, host: { invoke: async (r: unknown) => { asked.push(r); return says.answer; } } as never });
  return { root, draws, pack, records, figures, asked, told, says };
}

describe("the list", () => {
  test("has the page and the files beside the character's own, each with its size and hash", async () => {
    const h = home();
    const f = (await h.figures.figure("juniper"))!;
    expect(BOTS_METHODS.botFigure.result.parse({ figure: f }).figure).toEqual(f);
    expect([f.name, f.main, f.about, f.page]).toEqual(["One", "one.model3.json", { format: "test" }, { sha256: sha("the page"), size: 8 }]);
    expect(f.files.map((x) => [x.path, x.media])).toEqual([["one.moc3", "application/octet-stream"], ["one.model3.json", "application/json"], ["one.png", "image/png"]]);
    expect(f.files[2]).toMatchObject({ sha256: sha("picture"), size: 7 });
    expect(h.asked).toEqual([expect.objectContaining({ pluginId: "acme/draws", handler: "which", args: { bot: "juniper" }, caller: { kind: "core" } })]);
  });
  test("a bot without a character has none, nor one whose plugin isn't MOSS's own, is off, or names what isn't there", async () => {
    expect(await home({ answer: null }).figures.figure("juniper")).toBeUndefined();
    expect(await home({ source: "folder" }).figures.figure("juniper")).toBeUndefined();
    const base = { point: PACKS, plugin: "pack", entry: "one", field: "file" };
    for (const answer of [{ ...base, point: "figures" }, { ...base, plugin: "gone" }, { ...base, entry: "two" }, { ...base, field: "license" }, { ...base, about: { a: "x".repeat(20_000) } }]) {
      expect(await home({ answer }).figures.figure("juniper")).toBeUndefined();
    }
    const off = home();
    off.records.get("pack")!.enabled = false;
    expect(await off.figures.figure("juniper")).toBeUndefined();
  });
  test("a phone that asked is told when the character is another one or gone, and not of a change that leaves it", async () => {
    const h = home(), until = async (what: () => boolean) => { for (let i = 0; i < 500 && !what(); i++) await Bun.sleep(10); };
    h.figures.mayHaveChanged();
    await Bun.sleep(30);
    expect(h.asked.length).toBe(0); // (No phone asked for anyone yet.)
    await h.figures.figure("juniper");
    h.figures.mayHaveChanged();
    h.figures.mayHaveChanged();
    await until(() => h.asked.length === 2);
    await h.figures.figure("juniper"); // (What is being looked at is looked at to its end.)
    await Bun.sleep(30);
    expect(h.told).toEqual([]);
    // The person removed the model: the plugin names none.
    const had = h.says.answer;
    h.says.answer = null;
    h.figures.mayHaveChanged();
    expect(await h.figures.figure("juniper")).toBeUndefined(); // (Another phone asks at that moment: the first is told all the same.)
    await until(() => h.told.length === 1);
    expect(h.told).toEqual(["juniper"]);
    h.says.answer = had;
    h.figures.mayHaveChanged();
    await until(() => h.told.length === 2);
    expect(h.told).toEqual(["juniper", "juniper"]);
  });
  test("a part of the same plugin may answer for it, while it runs", async () => {
    const h = home({ part: "avatar" });
    expect((await h.figures.figure("juniper"))!.name).toBe("One");
    expect(h.asked).toEqual([expect.objectContaining({ pluginId: "acme/draws/avatar", handler: "which" })]);
    h.records.get("acme/draws/avatar")!.enabled = false;
    expect(await h.figures.figure("juniper")).toBeUndefined();
    expect(await home({ part: "../pack" }).figures.figure("juniper")).toBeUndefined();
  });
  test("a path out of the plugin's folder brings none, however it is written", async () => {
    for (const main of ["../pack/model/one.model3.json", "model/../../secret.model3.json", "/etc/hosts", "model//one.model3.json", "model\\one.model3.json"]) {
      expect(await home({ main }).figures.figure("juniper")).toBeUndefined();
    }
  });
  test.skipIf(process.platform === "win32")("a link is never listed: a file, a folder, or the character's own folder", async () => {
    const h = home(), secret = join(h.root, "secret.png");
    writeFileSync(secret, "not theirs");
    mkdirSync(join(h.root, "elsewhere"));
    writeFileSync(join(h.root, "elsewhere", "two.png"), "not theirs either");
    symlinkSync(secret, join(h.pack, "model", "linked.png"));
    symlinkSync(join(h.root, "elsewhere"), join(h.pack, "model", "more"));
    expect((await h.figures.figure("juniper"))!.files.map((f) => f.path)).toEqual(["one.moc3", "one.model3.json", "one.png"]);
    renameSync(join(h.pack, "model"), join(h.root, "moved"));
    symlinkSync(join(h.root, "moved"), join(h.pack, "model"));
    expect(await h.figures.figure("juniper")).toBeUndefined();
  });
  test("one the person brought in: the files of its own folder in what the plugin shares, and nothing else the plugin keeps", async () => {
    const h = home({ answer: { shared: "own/imported/m-1/two.model3.json", name: "Two", about: { format: "test" } } });
    const data = join(h.root, "plugin-data", "acme", "draws"), imported = join(data, "shared", "own", "imported");
    for (const d of ["m-1/textures", "m-2"]) mkdirSync(join(imported, d), { recursive: true });
    const put = (at: string, text: string) => writeFileSync(at, text);
    put(join(imported, "m-1", "two.model3.json"), "{\"two\":2}");
    put(join(imported, "m-1", "textures", "a.png"), "her texture");
    put(join(imported, "m-1", "page.html"), "<p>");
    put(join(imported, "m-2", "other.png"), "another model's");
    put(join(data, "shared", "list.json"), "beside the models");
    put(join(data, "kept.json"), "the plugin's own");
    const f = (await h.figures.figure("juniper"))!;
    expect([f.name, f.main, f.files.map((x) => x.path)]).toEqual(["Two", "two.model3.json", ["textures/a.png", "two.model3.json"]]);
    expect(Buffer.from((await h.figures.read("juniper", sha("her texture"))).dataBase64, "base64").toString()).toBe("her texture");
    for (const text of ["another model's", "beside the models", "the plugin's own"]) await expect(h.figures.read("juniper", sha(text))).rejects.toThrow("isn't a file");
    if (process.platform !== "win32") {
      symlinkSync(join(data, "kept.json"), join(imported, "m-1", "kept.json"));
      expect((await h.figures.figure("juniper"))!.files.length).toBe(2);
      renameSync(join(imported, "m-1"), join(h.root, "m-1"));
      symlinkSync(join(h.root, "m-1"), join(imported, "m-1"));
      expect(await h.figures.figure("juniper")).toBeUndefined();
    }
  });
  test("a file named straight in what the plugin shares, out of it, or hidden brings none", async () => {
    for (const shared of ["two.model3.json", "../kept.json", "own/../../kept/two.model3.json", "own/.staging-1/two.model3.json", "/etc/hosts", 5]) {
      const h = home({ answer: { shared, name: "Two" } }), data = join(h.root, "plugin-data", "acme", "draws");
      mkdirSync(join(data, "shared", "own", ".staging-1"), { recursive: true });
      for (const at of ["shared/two.model3.json", "kept.json", "shared/own/.staging-1/two.model3.json"]) writeFileSync(join(data, at), "{}");
      expect(await h.figures.figure("juniper")).toBeUndefined();
    }
  });
  test("a file larger than its kind may be brings none", async () => {
    expect(await home({ files: { "one.model3.json": "{}", "one.moc3": new Uint8Array(8 * 1024 * 1024 + 1) } }).figures.figure("juniper")).toBeUndefined();
  });
});

describe("a read", () => {
  test("gives a listed file in pieces, whole at the end", async () => {
    const h = home(), f = (await h.figures.figure("juniper"))!, moc = f.files[0]!;
    const first = await h.figures.read("juniper", moc.sha256);
    expect(first.next).toBe(BOT_FIGURE_PIECE);
    const last = await h.figures.read("juniper", moc.sha256, first.next);
    expect(last.next).toBeUndefined();
    const whole = Buffer.concat([Buffer.from(first.dataBase64, "base64"), Buffer.from(last.dataBase64, "base64")]);
    expect([whole.length, sha(whole)]).toEqual([moc.size, moc.sha256]);
    expect(Buffer.from((await h.figures.read("juniper", f.page.sha256)).dataBase64, "base64").toString()).toBe("the page");
    await expect(h.figures.read("juniper", moc.sha256, moc.size + 1)).rejects.toThrow("ends before");
  });
  test("refuses a hash that isn't on this bot's list: another file's, another bot's, one never asked for", async () => {
    const h = home(), f = (await h.figures.figure("juniper"))!;
    for (const [bot, hash] of [["juniper", sha("beside the model, not of it")], ["juniper", "0".repeat(64)], ["fern", f.page.sha256]] as const) {
      await expect(h.figures.read(bot, hash)).rejects.toThrow("isn't a file of this bot's character");
    }
  });
  test("refuses a file that changed, was replaced or went after it was listed", async () => {
    const h = home(), f = (await h.figures.figure("juniper"))!, png = f.files[2]!, at = join(h.pack, "model", "one.png");
    writeFileSync(at, "another picture");
    await expect(h.figures.read("juniper", png.sha256)).rejects.toThrow("isn't a file");
    rmSync(at);
    await expect(h.figures.read("juniper", png.sha256)).rejects.toThrow("isn't a file");
    if (process.platform !== "win32") {
      writeFileSync(join(h.root, "secret.png"), "not theirs");
      symlinkSync(join(h.root, "secret.png"), at);
      await expect(h.figures.read("juniper", png.sha256)).rejects.toThrow("isn't a file");
      rmSync(at);
      linkSync(join(h.root, "secret.png"), at);
      await expect(h.figures.read("juniper", png.sha256)).rejects.toThrow("isn't a file");
    }
  });
  test("refuses once the character's plugin is off or changed, and once the bot has none", async () => {
    const h = home(), f = (await h.figures.figure("juniper"))!;
    h.records.get("pack")!.treeHash = "p2";
    await expect(h.figures.read("juniper", f.page.sha256)).rejects.toThrow("isn't a file");
    const g = home(), k = (await g.figures.figure("juniper"))!;
    g.records.get("acme/draws")!.enabled = false;
    await g.figures.figure("juniper");
    await expect(g.figures.read("juniper", k.page.sha256)).rejects.toThrow("isn't a file");
  });
});

describe("who may ask", () => {
  const doors = (figures: BotFigures, paired = true) => botRecordMethods({ bots: { records: { has: (id: string) => id === "juniper" } } as never, host: {} as never, phoneMay: (d) => paired && d === "phone-1", figures });
  const phone = { kind: "user", client: "ios", device: "phone-1" };
  const call = async (m: ReturnType<typeof doors>, name: string, params: unknown, caller: unknown = phone) => m[name]!(params as never, { caller } as never);
  test("the person's paired phone", async () => {
    const m = doors(home().figures), { figure } = (await call(m, "bot.figure", { bot: "juniper" })) as { figure: { page: { sha256: string } } };
    expect(await call(m, "bot.figureRead", { bot: "juniper", sha256: figure.page.sha256 })).toEqual({ dataBase64: Buffer.from("the page").toString("base64") });
    await expect(call(m, "bot.figure", { bot: "gone" })).rejects.toThrow("no bot gone");
  });
  test("a phone that isn't paired any more, one that names no device, a bot, a plugin and a session are refused both", async () => {
    const h = home(), hash = (await h.figures.figure("juniper"))!.page.sha256;
    for (const [name, params] of [["bot.figure", { bot: "juniper" }], ["bot.figureRead", { bot: "juniper", sha256: hash }]] as const) {
      await expect(call(doors(h.figures, false), name, params)).rejects.toThrow("isn't paired");
      await expect(call(doors(h.figures), name, params, { kind: "user", client: "android" })).rejects.toThrow("isn't paired");
      await expect(call(doors(h.figures), name, params, { kind: "user", client: "web", device: "browser-1" })).rejects.toThrow("isn't paired");
      for (const caller of [{ kind: "bot", bot: "juniper", session: "s_1" }, { kind: "plugin", pluginId: "pack" }, { kind: "session", session: "s_1" }, { kind: "core" }]) {
        await expect(call(doors(h.figures), name, params, caller)).rejects.toThrow();
      }
      expect(MOSS_METHODS.get(name)!.roles).toEqual(["remote"]);
      // Another computer can't make them for a phone.
      expect(peerCallVerdict(name, "remote", { kind: "user" })).toBe("refused");
    }
  });
  test("a phone can't name a path, and sends nothing but the bot, the hash and where it reads from", () => {
    const takes = (p: unknown) => paramsFor(MOSS_METHODS.get("bot.figureRead")!, "remote").safeParse(p).success;
    const hash = "a".repeat(64);
    expect(takes({ bot: "juniper", sha256: hash, offset: 5 })).toBe(true);
    for (const p of [{ bot: "juniper", path: "model/one.png" }, { bot: "juniper", sha256: "../one.png" }, { bot: "juniper", sha256: hash.toUpperCase() }, { bot: "juniper", sha256: hash, path: "x" }, { bot: "juniper", sha256: hash, offset: -1 }]) expect(takes(p)).toBe(false);
  });
});
