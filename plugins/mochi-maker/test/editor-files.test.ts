// The panel's DesktopApi on the plugin API's files: the person's folder opened and saved in place, only project file names
// written, exports into a folder inside the project, big files through the channel, and the copies kept in the plugin's data.
import vm from "node:vm";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import jaTable from "../../../packages/plugin-sdk/src/ui/locales/ja.json" with { type: "json" };
import { exporters } from "../client/run-glue";
import { beforeEach, describe, expect, test } from "bun:test";
import { hostname } from "node:os";
import { performance } from "node:perf_hooks";
import { stop } from "../host/index";
import { memberName } from "../shared/project-files";
import { PIECE } from "../shared/blobs";
import { linkSync, readFileSync, chmodSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MossDesktop, READ_PART, WHOLE_READ, WRITE_ONE } from "../client/editor-files";
import { assetName, bytes, channelFor, fakeFiles, startHost, text, type FakeFiles, type Hub } from "./fakes";

const oldMesh = '{"kind":"artMesh","uid":"a"}';
let files: FakeFiles;
let hub: Hub;
let desktop: MossDesktop;
let requests: { method: string; size: number; path?: string }[];
let channel: ReturnType<typeof channelFor>["channel"];

function make(limit = Infinity): void {
  const link = channelFor(hub, limit);
  requests = link.requests;
  channel = link.channel;
  desktop = new MossDesktop({ files, channel: link.channel });
}

beforeEach(() => {
  files = fakeFiles();
  hub = startHost(files);
  files.tree.set("grant:g1/mochi-project.json", bytes('{"v":1}'));
  files.tree.set("grant:g1/meshes/a.json", bytes(oldMesh));
  files.tree.set("grant:g1/notes.txt", bytes("mine"));
  files.tree.set(`grant:g1/${assetName("a")}`, bytes("png-a"));
  files.picks.folder.push({ token: "grant:g1", name: "Hana" });
  make();
});

describe("opening a project", () => {
  test("a picked project folder is read whole, by paths inside it", async () => {
    const opened = await desktop.openProject();
    expect(opened?.dir).toBe("Hana");
    expect(opened?.name).toBe("Hana");
    expect(Object.fromEntries((opened?.files ?? []).map(([p, b]) => [p, text(b)]))).toEqual({
      "mochi-project.json": '{"v":1}', "meshes/a.json": oldMesh, "notes.txt": "mine", [assetName("a")]: "png-a",
    });
    expect(files.pickedFolderWriting).toEqual([true]);
  });

  test("a cancelled pick opens nothing", async () => {
    files.picks.folder.length = 0;
    expect(await desktop.openProject()).toBeNull();
  });

  test("a file past one call's size is read in parts", async () => {
    const big = new Uint8Array(WHOLE_READ + READ_PART + 10).map((_, i) => i % 251);
    files.tree.set("grant:g1/assets/sha256-" + "b".repeat(64) + ".png", big);
    const opened = await desktop.openProject();
    const got = opened?.files.find(([p]) => p.includes("bbbb"))?.[1];
    expect(got?.length).toBe(big.length);
    expect(got?.every((v, i) => v === big[i])).toBe(true);
    const parts = files.readCalls.filter((c) => c.path.includes("bbbb"));
    expect(parts.length).toBe(3);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(READ_PART);
  });

  test("a movie exported into the project's folder doesn't keep the project from opening", async () => {
    files.tree.set("grant:g1/export/dance.mp4", new Uint8Array(4 * 1024 * 1024));
    const { list } = files;
    files.list = async (path) => (await list(path)).map((e) => (e.path.endsWith("dance.mp4") ? { ...e, size: 600 * 2 ** 20 } : e));
    const opened = await desktop.openProject();
    expect(opened!.files.map(([p]) => p).sort()).toEqual([assetName("a"), "meshes/a.json", "mochi-project.json", "notes.txt"]);
  });

  test("the cap's refusal says too large", async () => {
    await expect(desktop.readFolder("grant:g1", { maxEntries: 2, maxEntryBytes: 1000, maxTotalBytes: 1000 })).rejects.toThrow(/too large/);
    expect(files.readCalls).toEqual([]);
  });
});

describe("saving a project", () => {
  test("the panel's DesktopApi opens a picked project folder and saves it back in place", async () => {
    const opened = await desktop.openProject();
    expect(opened).not.toBeNull();
    const next: [string, Uint8Array][] = [["mochi-project.json", bytes('{"v":2}')], ["parameters.json", bytes("[]")], ["meshes/b.json", bytes("new mesh")], [assetName("a"), bytes("png-a")]];
    const saved = await desktop.saveProject("Hana", "Hana", next, "k1");
    expect(saved).toEqual({ dir: "Hana", name: "Hana" });
    // Written in place, in the folder that was picked.
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe('{"v":2}');
    expect(text(files.tree.get("grant:g1/meshes/b.json"))).toBe("new mesh");
    expect(requests.filter((r) => r.method === "writeFile" && !r.path?.startsWith("grant:g1/"))).toEqual([]);
    // The project file the new save no longer has is gone; the person's other file is left alone.
    expect(files.tree.has("grant:g1/meshes/a.json")).toBe(false);
    expect(text(files.tree.get("grant:g1/notes.txt"))).toBe("mine");
    // An asset the folder already has (its name is its content's hash) is not written again.
    expect(requests.filter((r) => r.method === "writeFile" && r.path?.includes("assets/"))).toEqual([]);
    expect(files.pickedFolderWriting).toEqual([true]);
  });

  test("a save into a folder holding package.json leaves it alone; a mesh the project dropped is removed", async () => {
    files.tree.set("grant:g1/package.json", bytes("{}"));
    files.tree.set("grant:g1/tsconfig.json", bytes("{}"));
    files.tree.set("grant:g1/meshes/b.json", bytes("old b"));
    await desktop.openProject();
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")], ["meshes/b.json", bytes("new b")], [assetName("a"), bytes("png-a")]], "k");
    expect(files.tree.has("grant:g1/package.json")).toBe(true);
    expect(files.tree.has("grant:g1/tsconfig.json")).toBe(true);
    expect(files.tree.has("grant:g1/meshes/a.json")).toBe(false);
    expect(files.removes).toEqual(["grant:g1/meshes/a.json", "grant:g1/.mochi-save.json"]);
    // A top-level file this panel saved earlier is the project's: dropped by a later save, it goes.
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")], ["parameters.json", bytes("[]")], ["meshes/b.json", bytes("b")], [assetName("a"), bytes("png-a")]], "k");
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")], ["meshes/b.json", bytes("b")], [assetName("a"), bytes("png-a")]], "k");
    expect(files.tree.has("grant:g1/parameters.json")).toBe(false);
    expect(files.tree.has("grant:g1/package.json")).toBe(true);
  });

  test("a folder only just picked for a save has nothing removed from it", async () => {
    files.picks.folder.length = 0;
    files.picks.folder.push({ token: "grant:g7", name: "Fresh" });
    files.tree.set("grant:g7/meshes/x.json", bytes("x"));
    await desktop.saveProject(null, "n", [["mochi-project.json", bytes("{}")]], "k");
    // The save's own record comes and goes; nothing that was there does.
    expect(files.removes).toEqual(["grant:g7/.mochi-save.json"]);
  });

  test("a save writes only project file names", async () => {
    for (const bad of ["../x.json", "notes.txt", "/abs.json", "meshes/../x.json", "assets/evil.png", "meshes/deep/a.json", "run.sh"]) {
      await expect(desktop.saveProject(null, "x", [["mochi-project.json", bytes("{}")], [bad, bytes("x")]], "k")).rejects.toThrow(/is not a file of a Mochi Maker project/);
    }
    expect(requests).toEqual([]);
    expect(files.writes).toEqual([]);
    expect(files.removes).toEqual([]);
    expect(files.pickedFolderWriting).toEqual([]);
  });

  test("a project with no folder yet asks for one to write in, and a cancel saves nothing", async () => {
    files.picks.folder.length = 0;
    expect(await desktop.saveProject(null, "New", [["mochi-project.json", bytes("{}")]], "k")).toBeNull();
    files.picks.folder.push({ token: "grant:g9", name: "Fresh" });
    const saved = await desktop.saveProject(null, "New", [["mochi-project.json", bytes("{}")]], "k");
    expect(saved).toEqual({ dir: "Fresh", name: "Fresh" });
    expect(files.pickedFolderWriting).toEqual([true, true]);
    expect(requests.filter((r) => r.method === "writeFile").map((r) => r.path)).toEqual(["grant:g9/.mochi-save.json", "grant:g9/mochi-project.json"]);
    expect([...files.tree.keys()].filter((p) => p.startsWith("grant:g9/"))).toEqual(["grant:g9/mochi-project.json"]);
  });

  test("a 5 MB project file is saved through the channel, whole, by the host half, inside the grant", async () => {
    const big = new Uint8Array(5 * 1024 * 1024).map((_, i) => i % 253);
    await desktop.openProject();
    const name = `assets/sha256-${"c".repeat(64)}.png`;
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")], [name, big]], "k");
    const sent = requests.find((r) => r.method === "writeFile" && r.path?.endsWith(name))!;
    expect(sent.size).toBeGreaterThanOrEqual(big.length);
    const written = files.tree.get(`grant:g1/${name}`)!;
    expect(written.length).toBe(big.length);
    expect(written.every((v, i) => v === big[i])).toBe(true);
  });

  test("a project with a 40 MB picture is saved: no write is past what one call carries", async () => {
    const big = new Uint8Array(40 * 1024 * 1024).fill(9);
    const picture = `grant:g1/${assetName("d")}`;
    // The picture stays in the fake's memory: nothing reads it from the disk, and writing 40 MB there is the test's work, not the save's.
    const onDisk = files.tree.set.bind(files.tree);
    files.tree.set = (name, value) => (name === picture ? Map.prototype.set.call(files.tree, name, value) : onDisk(name, value)) as typeof files.tree;
    await desktop.openProject();
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")], [assetName("d"), big]], "k");
    expect(Buffer.from(files.tree.get(picture)!).equals(big)).toBe(true);
    // In pieces one call carries, and in no more of them than it takes: each one waits for the disk.
    expect(files.pieces.slice(0, 5)).toEqual([PIECE, PIECE, PIECE, PIECE, PIECE]);
    expect(Math.max(...files.pieces)).toBe(PIECE);
  });

  test("a file the host half is asked to write must be inside a folder the person picked", async () => {
    await expect(desktop["o"].channel.request("writeFile", { path: "/etc/x" }, { bytes: bytes("x") })).rejects.toThrow(/inside a folder the person picked/);
    await expect(desktop["o"].channel.request("writeFile", { path: "grant:g1/../x" }, { bytes: bytes("x") })).rejects.toThrow(/inside a folder the person picked/);
  });
});

describe("a folder that holds another project", () => {
  const project: [string, Uint8Array][] = [["mochi-project.json", bytes("new")], ["meshes/n.json", bytes("n")]];
  const asked: { text: string; button: string; careful?: true }[] = [];
  /** Presses yes on a pick's question, and `over` on the one about the project that is there. */
  const panel = (over: boolean) => new MossDesktop({ files, channel: channelFor(hub).channel, press: async (ask, go) => { asked.push(ask); return ask.careful && !over ? undefined : go(); } });
  beforeEach(() => { asked.length = 0; });

  test("nothing is written into it until the person says so", async () => {
    const before = [...files.tree].map(([p, b]) => [p, text(b)]);
    const d = panel(false);
    expect(await d.pickFolder("project")).toBeNull();
    expect(asked.at(-1)).toEqual({ text: "“Hana” already holds a Mochi Maker project. Save over it? That project is lost.", button: "Save over it", careful: true });
    files.picks.folder.push({ token: "grant:g1", name: "Hana" });
    expect(await d.saveProject(null, "New", project, "k")).toBeNull();
    expect([...files.tree].map(([p, b]) => [p, text(b)])).toEqual(before);
  });

  test("saved over, it is the new project alone; the person's other files stay", async () => {
    files.tree.set("grant:g1/layers.json", bytes(JSON.stringify({ layers: [{ kind: "layer", asset: "a".repeat(64) }] })));
    const d = panel(true), dir = await d.pickFolder("project");
    expect(await d.saveProject(dir, "New", project, "k")).toEqual({ dir: "Hana", name: "Hana" });
    expect([...files.tree.keys()].sort()).toEqual(["grant:g1/meshes/n.json", "grant:g1/mochi-project.json", "grant:g1/notes.txt"]);
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe("new");
  });

  test("an empty folder, and the folder this project was opened from, are not asked about", async () => {
    files.picks.folder.push({ token: "grant:e1", name: "空 🗂" }, { token: "grant:g1", name: "Hana" });
    const d = panel(false);
    await d.openProject();
    expect(await d.pickFolder("project")).toBe("空 🗂");
    expect(await d.pickFolder("project")).toBe("Hana");
    expect(asked.some((a) => a.careful)).toBe(false);
  });
});

describe("exports", () => {
  test("an export goes into a folder inside the open project's folder, with relative names only", async () => {
    await desktop.openProject();
    desktop.exportInto = "export";
    const out = await desktop.exportToFolder([["Hana.moc3", bytes("moc")], ["motions/idle.motion3.json", bytes("{}")]]);
    expect(out).toEqual({ dir: "Hana/export" });
    expect(files.writes).toEqual(["grant:g1/export/Hana.moc3", "grant:g1/export/motions/idle.motion3.json"]);
    expect(desktop.lastExport).toEqual({ dir: "Hana/export", files: ["Hana.moc3", "motions/idle.motion3.json"] });
    await expect(desktop.exportToFolder([["../out.moc3", bytes("x")]])).rejects.toThrow(/not a relative path/);
    // An export of several MB: a large file goes to the host half through the channel, the small ones directly.
    const moc = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 241);
    const big = await desktop.exportToFolder([["Hana.moc3", moc], ["Hana.model3.json", bytes("{}")], ["Hana.4096/texture_00.png", new Uint8Array(1_200_000)]]);
    expect(big).toEqual({ dir: "Hana/export" });
    expect(requests.filter((r) => r.method === "writeFile").length).toBe(2);
    expect(files.tree.get("grant:g1/export/Hana.moc3")?.length).toBe(moc.length);
    expect(text(files.tree.get("grant:g1/export/Hana.model3.json"))).toBe("{}");
    desktop.exportInto = "../elsewhere";
    await expect(desktop.exportToFolder([["a.moc3", bytes("x")]])).rejects.toThrow(/not a relative folder/);
  });

  test("a model made or imported after a project was opened has no folder: an agent's export is refused, and nothing goes into the project opened before", async () => {
    await desktop.openProject();
    const editor = { editor: { name: "Hana" }, desktop: { dir: "Hana" as string | null, dirty: false, exportToFolder: async () => void (await desktop.exportToFolder([["Model.moc3", bytes("moc")]])) } };
    const tools = exporters(desktop, () => editor);
    expect(tools.about!()).toEqual({ name: "Hana", folder: "Hana", unsaved: false });
    expect(await tools.exportViaEditor(undefined, "export")).toEqual({ dir: "Hana/export", files: ["Model.moc3"] });
    editor.editor.name = "New model";
    Object.assign(editor.desktop, { dir: null, dirty: true });
    files.writes.length = 0;
    expect(tools.about!()).toEqual({ name: "New model", folder: null, unsaved: true });
    await expect(tools.exportViaEditor(undefined, "export")).rejects.toThrow(/Save the project to a folder first/);
    await expect(tools.writeInProject("export", [["frame.png", bytes("x")]])).rejects.toThrow(/Save the project to a folder first/);
    expect(files.writes).toEqual([]);
  });

  test("with no project folder an agent's export says to save the project first; the person's own export asks for a folder", async () => {
    desktop.exportInto = "export";
    await expect(desktop.exportToFolder([["a", bytes("x")]])).rejects.toThrow(/Save the project to a folder first/);
    desktop.exportInto = undefined;
    files.picks.folder.length = 0;
    files.picks.folder.push({ token: "grant:g5", name: "Out" });
    expect(await desktop.exportToFolder([["a.moc3", bytes("x")]])).toEqual({ dir: "Out" });
    expect(files.pickedFolderWriting.at(-1)).toBe(true);
  });
});

describe("bytes from the editor's own frame", () => {
  test("an array of another page's kind is written as bytes, small and large", async () => {
    const other = (vm.runInNewContext("(n) => new Uint8Array(n).fill(7)") as (n: number) => Uint8Array);
    expect(other(3) instanceof Uint8Array).toBe(false);
    await desktop.openProject();
    desktop.exportInto = "export";
    await desktop.exportToFolder([["small.bin", other(3)], ["large.bin", other(1_200_000)]]);
    for (const [name, size] of [["small.bin", 3], ["large.bin", 1_200_000]] as const) {
      const got = files.tree.get(`grant:g1/export/${name}`)!;
      expect(got instanceof Uint8Array).toBe(true);
      expect([got.length, got[0], got.at(-1)]).toEqual([size, 7, 7]);
    }
  });
});

describe("the folder asked for before the work", () => {
  test("the person's save and export go where they picked first, and nobody is asked again; a cancelled pick is null", async () => {
    files.picks.folder.length = 0;
    files.picks.folder.push({ token: "grant:g6", name: "New" }, { token: "grant:g7", name: "Out" });
    const asked = files.pickedFolderWriting.length;
    const dir = await desktop.pickFolder("project");
    expect(dir).toBe("New");
    expect(await desktop.saveProject(dir, "Untitled", [["mochi-project.json", bytes("{}")]], "k")).toEqual({ dir: "New", name: "New" });
    const out = await desktop.pickFolder("export");
    expect(await desktop.exportToFolder([["a.moc3", bytes("x")]], out!)).toEqual({ dir: "Out" });
    expect(files.tree.has("grant:g6/mochi-project.json")).toBe(true);
    expect(files.writes).toContain("grant:g7/a.moc3");
    expect(files.pickedFolderWriting.slice(asked)).toEqual([true, true]);
    expect(await desktop.pickFolder("project")).toBeNull();
  });

  test("a tool's export has its place already: the person is not asked", async () => {
    await desktop.openProject();
    desktop.exportInto = "export";
    const asked = files.pickedFolderWriting.length;
    const dir = await desktop.pickFolder("export");
    expect(await desktop.exportToFolder([["Hana.moc3", bytes("moc")]], dir!)).toEqual({ dir: "Hana/export" });
    expect(files.pickedFolderWriting.length).toBe(asked);
  });
});

describe("Mochi Maker's save journal", () => {
  const sha = (t: string) => new Bun.CryptoHasher("sha256").update(t).digest("hex");
  const record = (...files: [path: string, old: string | null, text: string | null][]) => bytes(JSON.stringify({ version: 1, files: files.map(([path, old, text]) => ({ path, oldHash: old === null ? null : sha(old), newHash: text === null ? null : sha(text), text })) }));
  const at = "grant:g1/.mochi-save.json";
  const here = () => Object.fromEntries([...files.tree].filter(([p]) => p.startsWith("grant:g1/")).map(([p, b]) => [p.slice(9), text(b)]));
  const opened = async () => Object.fromEntries((await desktop.openProject())!.files.map(([p, b]) => [p, text(b)]));
  let told: string[];
  beforeEach(() => { told = []; desktop = new MossDesktop({ files, channel, onNote: (t) => told.push(t) }); });

  test("a save of the desktop app cut short: the project opens with all of it, the person is told, and MOSS's next save finishes it and takes the record away", async () => {
    // Large, as a real one is: no size keeps it from being seen.
    const long = `{"v":2,"note":"${"x".repeat(2_500_000)}"}`;
    files.tree.set(at, record(["mochi-project.json", '{"v":1}', long], ["meshes/a.json", oldMesh, null], ["glues.json", "[1]", null], ["meshes/b.json", null, "new mesh"]));
    // A file at the folder's top that this save takes out: it goes too, or it would be back in the project the next time.
    files.tree.set("grant:g1/glues.json", bytes("[1]"));
    // One of its changes had been made already.
    files.tree.set("grant:g1/meshes/b.json", bytes("new mesh"));
    const got = await opened();
    expect([got["mochi-project.json"] === long, got["glues.json"], got["meshes/a.json"], got["meshes/b.json"], ".mochi-save.json" in got]).toEqual([true, undefined, undefined, "new mesh", false]);
    expect(told).toEqual([expect.stringContaining("was cut short. It is opened with everything")]);
    expect(files.tree.has(at)).toBe(true);
    await desktop.saveProject("Hana", "Hana", Object.entries(got).filter(([p]) => p !== "notes.txt").map(([p, t]) => [p, bytes(t)]), "k");
    expect(here()).toEqual({ "mochi-project.json": long, "meshes/b.json": "new mesh", "notes.txt": "mine", [assetName("a")]: "png-a" });
  });

  test("a record that can't be used says why, the folder is opened as it is, and no save goes over it", async () => {
    for (const [bad, why] of [[record(["meshes/a.json", "another mesh", "new"]), "because meshes/a.json was changed since"], [bytes('{"version":1,"files":[{"path":"../up.json"}]}'), "its record can’t be read"], [bytes("{"), "its record can’t be read"]] as const) {
      told = [];
      desktop = new MossDesktop({ files, channel, onNote: (t) => told.push(t) });
      files.picks.folder.push({ token: "grant:g1", name: "Hana" });
      files.tree.set(at, bad);
      const before = here();
      expect((await opened())["meshes/a.json"]).toBe(oldMesh);
      expect(told).toEqual([expect.stringContaining(why)]);
      await expect(desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")]], "k")).rejects.toThrow("save a copy in another folder");
      expect(here()).toEqual(before);
    }
  });

  test("a record that came since the project was opened here is somebody else's: the save says so and leaves it", async () => {
    await opened();
    files.tree.set(at, record(["mochi-project.json", '{"v":1}', '{"v":5}']));
    await expect(desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")]], "k")).rejects.toThrow("Another save of this project was cut short since");
    expect([files.tree.has(at), here()["mochi-project.json"]]).toEqual([true, '{"v":1}']);
  });

  test("MOSS's own save, stopped after any step: the project is the old one or the whole new one, and the next save leaves no record", async () => {
    const next: [string, string][] = [["mochi-project.json", '{"v":2}'], ["parameters.json", "[1]"], ["meshes/c.json", "third"], [assetName("a"), "png-a"], [assetName("b"), "png-b"]];
    const start = new Map(files.tree);
    const { write, remove } = files, { request } = channel;
    let steps = 0;
    for (let stop = 0; ; stop++) {
      files.tree.clear();
      for (const [p, b] of start) files.tree.set(p, b);
      files.picks.folder.push({ token: "grant:g1", name: "Hana" });
      desktop = new MossDesktop({ files, channel });
      await opened();
      let left = stop;
      const step = () => { if (left-- <= 0) throw new Error("the power went"); };
      // The files API's own write empties a file first: stopped there, half of it is left.
      files.write = async (path, data, o) => { try { step(); } catch (e) { await write.call(files, path, data.slice(0, 1) as Uint8Array, o); throw e; } return write.call(files, path, data, o); };
      channel.request = (async (...a: Parameters<typeof request>) => { if (a[0] === "writeFile" || a[0] === "removeProjectFile") step(); return request.apply(channel, a); }) as typeof request;
      files.remove = async (...a) => { step(); return remove.apply(files, a); };
      const done = await desktop.saveProject("Hana", "Hana", next.map(([p, t]) => [p, bytes(t)]), "k").then(() => true, () => false);
      Object.assign(files, { write, remove });
      channel.request = request;
      if (done) { steps = stop; break; }
      files.picks.folder.push({ token: "grant:g1", name: "Hana" });
      desktop = new MossDesktop({ files, channel });
      const { [assetName("b")]: _, ...got } = await opened();
      const old = { "mochi-project.json": '{"v":1}', "meshes/a.json": oldMesh, "notes.txt": "mine", [assetName("a")]: "png-a" };
      const whole = { "mochi-project.json": '{"v":2}', "parameters.json": "[1]", "meshes/c.json": "third", "notes.txt": "mine", [assetName("a")]: "png-a" };
      expect([stop, got]).toEqual([stop, got["mochi-project.json"] === '{"v":1}' ? old : whole]);
      await desktop.saveProject("Hana", "Hana", next.map(([p, t]) => [p, bytes(t)]), "k");
      expect([stop, files.tree.has(at), here()["meshes/a.json"], here()["meshes/c.json"]]).toEqual([stop, false, undefined, "third"]);
    }
    // The new picture, the record, three files, one removed, and the record gone.
    expect(steps).toBe(7);
  });

  test("a file too large to be the project's is named, and stays in the folder", async () => {
    files.tree.set("grant:g1/export/turn 春.mp4", new Uint8Array(1024 * 1024 + 1));
    expect("export/turn 春.mp4" in (await opened())).toBe(false);
    expect(told).toEqual([expect.stringContaining("not opened with it: export/turn 春.mp4.")]);
    expect(files.tree.has("grant:g1/export/turn 春.mp4")).toBe(true);
  });
});

describe("recent projects, autosave and recovery", () => {
  test("a project opened or saved is in the recent list, which reaches the grant again", async () => {
    await desktop.openProject();
    make();
    expect(await desktop.recent()).toEqual(["Hana"]);
    const again = await desktop.openRecent("Hana");
    expect(again.files.length).toBe(4);
  });

  test("two folders of one name in two panels stay two: the recent list never moves an open project to the other folder", async () => {
    await desktop.openProject();
    const other = new MossDesktop({ files, channel: channelFor(hub).channel });
    files.tree.set("grant:h2/mochi-project.json", bytes("the other Hana"));
    files.picks.folder.push({ token: "grant:h2", name: "Hana" });
    await other.openProject();
    // The list is read as the File menu opens: it names the folder opened last, in the other panel.
    expect((await desktop.recent())[0]).toMatch(/^Hana \(/);
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("mine")]], "k");
    expect(text(files.tree.get("grant:h2/mochi-project.json"))).toBe("the other Hana");
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe("mine");
  });

  test("a recovered copy is saved to its own folder in a panel that never opened it; where the folder isn't known, one is asked for", async () => {
    await desktop.openProject();
    await desktop.autosave("p1", "Hana", "Hana", [["mochi-project.json", bytes("unsaved")]]);
    await desktop.autosave("p2", "Loose", null, [["mochi-project.json", bytes("loose")]]);
    make();
    const kept = await desktop.recovery();
    expect(kept.map((m) => [m.key, m.dir]).sort()).toEqual([["p1", "Hana"], ["p2", null]]);
    await desktop.saveProject("Hana", "Hana", await desktop.readAutosave("p1", kept.find((m) => m.key === "p1")!.time), "p1");
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe("unsaved");
    files.picks.folder.push({ token: "grant:n1", name: "New" });
    expect(await desktop.saveProject("Unknown", "x", [["mochi-project.json", bytes("{}")]], "p2")).toEqual({ dir: "New", name: "New" });
  });

  test("a newest copy cut short does not hide the whole one before it", async () => {
    await desktop.autosave("p1", "Hana", null, [["mochi-project.json", bytes("whole")]]);
    const [whole] = await desktop.recovery();
    mkdirSync(join(hub.dataFolder, "autosave", "p1", String(whole!.time + 60_000), "project"), { recursive: true });
    expect((await desktop.recovery()).map((m) => [m.key, m.time])).toEqual([["p1", whole!.time]]);
  });

  test("copies cut short by a crash push no whole one out", async () => {
    for (const n of ["a", "b", "c"]) await desktop.autosave("p1", "Hana", null, [["mochi-project.json", bytes(n)]]);
    const kept = () => readdirSync(join(hub.dataFolder, "autosave", "p1")).map(Number).sort((a, b) => a - b), whole = kept();
    for (let i = 1; i <= 4; i++) mkdirSync(join(hub.dataFolder, "autosave", "p1", String(whole.at(-1)! + i), "project"), { recursive: true });
    await desktop.autosave("p1", "Hana", null, [["mochi-project.json", bytes("d")]]);
    expect(kept()).toHaveLength(4);
    expect(kept().slice(0, 3)).toEqual(whole);
  });

  test("a file that shrinks while it is read is said, in the window's language", async () => {
    files.tree.set(`grant:g1/${assetName("f")}`, new Uint8Array(WHOLE_READ + 10));
    const { readBytes } = files;
    files.readBytes = async (path, o) => { const b = await readBytes(path, o); return o?.offset ? b.subarray(0, 3) : b; };
    setWindowStrings(jaTable);
    try { await expect(desktop.openProject()).rejects.toThrow("は読み込み中に変更されました。"); } finally { setWindowStrings(EMPTY_STRINGS); }
  });

  test("a copy that can't be written whole leaves nothing, and the whole ones stay", async () => {
    await desktop.autosave("p1", "Hana", null, [["mochi-project.json", bytes("whole")]]);
    // A name longer than a file's may be fails on the disk, after the first file is there.
    const cut = desktop.autosave("p1", "Hana", null, [["mochi-project.json", bytes("cut")], [`meshes/${"x".repeat(400)}.json`, bytes("x")]]);
    await expect(cut).rejects.toThrow();
    expect(readdirSync(join(hub.dataFolder, "autosave", "p1"))).toHaveLength(1);
    const [m] = await desktop.recovery();
    expect(text((await desktop.readAutosave("p1", m!.time))[0]![1])).toBe("whole");
  });

  test("autosave and recovery keep copies in the plugin's data", async () => {
    await desktop.openProject();
    await desktop.autosave("p1", "Hana", "Hana", [["mochi-project.json", bytes("{}")], ["meshes/a.json", bytes("m")]]);
    const listed = await desktop.recovery();
    expect(listed.map((m) => [m.key, m.name, m.dir])).toEqual([["p1", "Hana", "Hana"]]);
    expect(readdirSync(join(hub.dataFolder, "autosave", "p1")).length).toBe(1);
    const back = await desktop.readAutosave("p1", listed[0]!.time);
    expect(Object.fromEntries(back.map(([p, b]) => [p, text(b)]))).toEqual({ "mochi-project.json": "{}", "meshes/a.json": "m" });
    await desktop.clearAutosave("p1");
    expect(await desktop.recovery()).toEqual([]);
  });

  test("only the newest five copies of a project are kept, and a save clears them", async () => {
    for (let i = 0; i < 7; i++) await desktop.autosave("p2", "Hana", null, [["mochi-project.json", bytes(String(i))]]);
    expect(readdirSync(join(hub.dataFolder, "autosave", "p2")).length).toBe(5);
    const [latest] = await desktop.recovery();
    expect(text((await desktop.readAutosave("p2", latest!.time))[0]![1])).toBe("6");
    await desktop.openProject();
    await desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("{}")]], "p2");
    expect(await desktop.recovery()).toEqual([]);
  });

  test("an autosave key that is not a plain key is refused", async () => {
    await expect(desktop.autosave("../escape", "x", null, [["mochi-project.json", bytes("{}")]])).rejects.toThrow(/auto-save key/);
  });

  test("an old copy that can't be removed costs the new one nothing", async () => {
    for (let i = 0; i < 5; i++) await desktop.autosave("p5", "Hana", null, [["mochi-project.json", bytes(String(i))]]);
    const dir = join(hub.dataFolder, "autosave", "p5"), kept = () => readdirSync(dir).map(Number).sort((a, b) => a - b), first = join(dir, String(kept()[0]), "project");
    chmodSync(first, 0o500);
    try {
      await desktop.autosave("p5", "Hana", null, [["mochi-project.json", bytes("newest")]]);
      const [m] = await desktop.recovery();
      expect(text((await desktop.readAutosave("p5", m!.time))[0]![1])).toBe("newest");
      if (process.platform !== "win32" && process.getuid?.() !== 0) expect(kept()).toHaveLength(6);
    } finally { if (existsSync(first)) chmodSync(first, 0o700); }
    await desktop.autosave("p5", "Hana", null, [["mochi-project.json", bytes("next")]]);
    expect(kept()).toHaveLength(5);
  });

  test("a copy larger than one message goes in pieces and comes back whole; one that lost a file on the way is not kept", async () => {
    const big = new Uint8Array(40 * 1024 * 1024);
    for (let i = 0; i < big.length; i += 4093) big[i] = i % 251;
    await desktop.autosave("p4", "Large", null, [["mochi-project.json", bytes("{}")], [assetName("d"), big], ["notes.txt", new Uint8Array()]]);
    expect(requests.filter((r) => r.method === "autosavePart")).toHaveLength(1 + 5 + 1);
    const back = new Map(await desktop.readAutosave("p4", (await desktop.recovery())[0]!.time));
    expect([[...back.keys()].sort(), back.get("notes.txt")!.length, Buffer.compare(back.get(assetName("d"))!, big)]).toEqual([["mochi-project.json", "notes.txt", assetName("d")].sort(), 0, 0]);
    const send = channel.request.bind(channel);
    channel.request = (async (method: string, args: { path?: string }, o: never) => (method === "autosavePart" && args.path !== "mochi-project.json" ? null : send(method, args, o))) as typeof channel.request;
    await expect(desktop.autosave("p4", "Large", null, [["mochi-project.json", bytes("{2}")], ["meshes/a.json", bytes("m")]])).rejects.toThrow("isn't whole");
    channel.request = send;
    expect(readdirSync(join(hub.dataFolder, "autosave", "p4"))).toHaveLength(1);
  });

  test("an autosave of several MB goes through the channel and comes back whole", async () => {
    const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 249);
    await desktop.autosave("p3", "Big", null, [["mochi-project.json", bytes("{}")], [assetName("e"), big]]);
    const [m] = await desktop.recovery();
    const back = await desktop.readAutosave("p3", m!.time);
    expect(back.find(([p]) => p === assetName("e"))?.[1].every((v, i) => v === big[i])).toBe(true);
  });
});

describe("the rest of the file layer", () => {
  test("a physics file past Mochi Maker's cap for a file from others is refused unread", async () => {
    files.tree.set("grant:p1", bytes("{}"));
    files.picks.open.push({ token: "grant:p1", name: "hana.physics3.json" });
    files.stat = async (path) => ({ path, type: "file", size: 70 * 2 ** 20, modifiedAt: 1, executable: false });
    await expect(desktop.pickPhysics()).rejects.toThrow(/too large/);
  });

  test("the bridge answers an error: MOSS drives the editor through window.mochi, with no port, pairing or token", async () => {
    const b = await desktop.bridge();
    expect("error" in b).toBe(true);
    expect(JSON.stringify(b)).not.toMatch(/port|token|pairing|url/i);
  });

  test("art is picked and read through the grant, and a change reaches the editor's listener", async () => {
    files.tree.set("grant:a1", bytes("psd-bytes"));
    files.picks.open.push({ token: "grant:a1", name: "hana.psd" });
    const art = await desktop.pickArt();
    expect(art?.name).toBe("hana.psd");
    expect(text(art?.bytes)).toBe("psd-bytes");
    expect(art?.mtime).toBe(4242);
    expect(await desktop.watchArt("grant:a1")).toBe(true);
    expect(await desktop.unwatchArt()).toBe(true);
  });

  test("the unsaved-work flag reaches the panel", async () => {
    const seen: unknown[] = [];
    const d = new MossDesktop({ files, channel: channelFor(hub).channel, onDirty: (s) => seen.push(s) });
    await d.setDirty(true, "Hana", "k");
    expect(seen).toEqual([{ dirty: true, name: "Hana", key: "k" }]);
  });
});

describe("two editors in one picked folder", () => {
  const lock = "grant:g1/.mochi-save.lock", marker = "grant:g1/.mochi-save.json";
  const save = () => desktop.saveProject("Hana", "Hana", [["mochi-project.json", bytes("mine")]], "k");

  test("the host removes picked project members and the record while the page cannot", async () => {
    await desktop.openProject();
    await expect(files.remove("grant:g1/meshes/a.json")).rejects.toThrow("picked file");
    await save();
    expect(existsSync(files.diskPath("grant:g1/meshes/a.json"))).toBe(false);
    expect(existsSync(files.diskPath(marker))).toBe(false);
    expect(existsSync(files.diskPath(lock))).toBe(false);
    expect(requests.filter((r) => r.method === "removeProjectFile").map((r) => r.path)).toContain(marker);
  });

  test("a finished desktop save, deletion or new member cannot be silently replaced", async () => {
    await desktop.openProject();
    for (const [path, value] of [["meshes/a.json", "new mesh"], ["meshes/a.json", null], ["parts.json", "new"]] as const) {
      const key = "grant:g1/" + path, was = files.tree.get(key);
      if (value === null) files.tree.delete(key); else files.tree.set(key, bytes(value));
      await expect(save()).rejects.toThrow("changed since it was opened here");
      expect(text(files.tree.get(key))).toBe(value ?? "");
      expect(existsSync(files.diskPath(lock))).toBe(false);
      if (was) files.tree.set(key, was); else files.tree.delete(key);
    }
    await save();
    await save();
    files.tree.set("grant:g1/mochi-project.json", bytes("changed again"));
    await expect(save()).rejects.toThrow("changed since it was opened here");
  });

  test("a journal finished elsewhere since open is a different revision", async () => {
    files.tree.set(marker, bytes('{"version":1,"files":[]}'));
    await desktop.openProject();
    files.tree.delete(marker);
    await expect(save()).rejects.toThrow("changed since it was opened here");
  });

  test("a complete desktop save during open restarts the read and ignores private save files", async () => {
    files.tree.set("grant:g1/.mochi-staged.tmp", bytes("part"));
    files.tree.set("grant:g1/.mochi-save-old.ignored", bytes("backup"));
    const read = files.readBytes;
    let once = true;
    files.readBytes = async (path, opts) => {
      const result = await read(path, opts);
      if (once && !opts && path.endsWith("mochi-project.json")) {
        once = false;
        files.tree.set(path, bytes('{"v":2}'));
        files.tree.set("grant:g1/meshes/a.json", bytes("new mesh"));
      }
      return result;
    };
    const opened = new Map((await desktop.openProject())!.files);
    expect(text(opened.get("mochi-project.json"))).toBe('{"v":2}');
    expect(text(opened.get("meshes/a.json"))).toBe("new mesh");
    expect([...opened.keys()].some((n) => n.startsWith(".mochi-"))).toBe(false);
  });

  test("a live or foreign writer is respected and an old local process can be recovered", async () => {
    await desktop.openProject();
    const first = channelFor(hub);
    expect(await first.channel.request("beginSave", { token: "grant:g1" })).toBe(true);
    const path = files.diskPath(lock);
    const record = JSON.parse(readFileSync(path, "utf8"));
    expect(record.hostname).toBe(hostname());
    expect(record.pid).toBe(process.pid);
    expect(record.started).toBe(performance.timeOrigin);
    if (process.platform === "linux") expect(record.pidNamespace).toMatch(/^pid:/);
    await expect(save()).rejects.toThrow(".mochi-save.lock");
    await expect(desktop.openRecent("Hana")).rejects.toThrow(".mochi-save.lock");
    first.close();
    await waitForLockRelease(path);
    files.tree.set(lock, bytes(JSON.stringify({ ...record, hostname: "elsewhere", started: 1 })));
    await expect(save()).rejects.toThrow(".mochi-save.lock");
    files.tree.set(lock, bytes(JSON.stringify({ ...record, started: 1 })));
    await save();
    expect(existsSync(path)).toBe(false);
    expect(await channel.request("beginSave", { token: "grant:g1" })).toBe(true);
    await stop();
    expect(existsSync(path)).toBe(false);
  });

  test("an older engine opens normally and refuses a save before changing anything", async () => {
    hub = startHost(files, undefined, true);
    make();
    await desktop.openProject();
    await expect(save()).rejects.toThrow("Update MOSS");
    expect(files.removes).toEqual([]);
    expect(requests.some(r => r.method === "writeFile")).toBe(false);
    expect(existsSync(files.diskPath(lock))).toBe(false);
  });

  test("names alone never add another file to a project's removal list", async () => {
    const neighbours = ["meshes/notes.json", "meshes/wrong.json", assetName("b")];
    for (const n of neighbours) files.tree.set("grant:g1/" + n, bytes(n.includes("wrong") ? oldMesh : "{}"));
    await desktop.openProject();
    await save();
    for (const n of neighbours) expect(files.tree.has("grant:g1/" + n)).toBe(true);
    expect(files.tree.has("grant:g1/meshes/a.json")).toBe(false);
  });

  test("a folder that can be read but cannot be locked stays unchanged", async () => {
    const original = files.diskPath;
    files.diskPath = (ref) => {
      if (ref === "grant:g1") throw Object.assign(new Error("Cannot open a path here"), { code: "EPERM" });
      return original(ref);
    };
    expect((await desktop.openProject())?.name).toBe("Hana");
    await expect(save()).rejects.toThrow("cannot lock it for saving");
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe('{"v":1}');
    expect(files.tree.has(marker)).toBe(false);
  });

  test("a missing journal picture stops opening with its name", async () => {
    const name = assetName("d");
    files.tree.set(marker, bytes(JSON.stringify({ version: 1, files: [], unchanged: { [name]: "a".repeat(64) } })));
    await expect(desktop.openProject()).rejects.toThrow(name);
    expect(files.tree.has(marker)).toBe(true);
    expect(files.removes).toEqual([]);
  });

  test("a picture the previous version also needs never offers an incomplete recovery", async () => {
    const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
    const old = '{"v":1}', next = '{"v":2}', layers = JSON.stringify({ layers: [{ asset: "d".repeat(64) }] });
    files.tree.set("grant:g1/layers.json", bytes(layers));
    files.tree.set(marker, bytes(JSON.stringify({ version: 1, files: [
      { path: "mochi-project.json", text: next, oldHash: sha(old), newHash: sha(next) },
    ], unchanged: { "meshes/a.json": sha(oldMesh), "layers.json": sha(layers), [assetName("a")]: sha("png-a"), [assetName("d")]: "d".repeat(64) } })));
    const offered: string[] = [];
    desktop = new MossDesktop({ files, channel, press: async (ask, go) => { if (ask.careful) offered.push(ask.button); return go(); } });
    await expect(desktop.openProject()).rejects.toThrow(assetName("d"));
    expect(offered).toEqual([]);
    expect(files.tree.has(marker)).toBe(true);
  });

  test("a hard-linked member is reported before saving and a fresh copy is possible", async () => {
    const notes: string[] = [];
    desktop = new MossDesktop({ files, channel, onNote: t => notes.push(t) });
    linkSync(files.diskPath("grant:g1/meshes/a.json"), files.diskPath("grant:g1/spare"));
    const opened = await desktop.openProject();
    expect(notes[0]).toContain("meshes/a.json is linked");
    await expect(save()).rejects.toThrow("save a copy in another folder");
    expect(files.tree.has(marker)).toBe(false);
    files.picks.folder.push({ token: "grant:other", name: "Other" });
    await desktop.saveProject(null, "New", opened!.files.filter(([p]) => p !== "notes.txt"), "key");
    expect(files.tree.has("grant:other/meshes/a.json")).toBe(true);
  });

  test("a linked folder the grant cannot read never opens as an empty one", async () => {
    const list = files.list;
    files.list = async path => (await list(path)).map(f => f.path.endsWith("/meshes") ? { ...f, type: "symlink" as const } : f);
    await expect(desktop.openProject()).rejects.toThrow("meshes is linked");
    expect(files.tree.has(marker)).toBe(false);
  });

  test("a refused writable pick says read-only, without asking for an update", async () => {
    hub = startHost(files, undefined, "readOnly");
    make();
    await desktop.openProject();
    await expect(save()).rejects.toThrow("read-only");
    expect(files.tree.has(marker)).toBe(false);
    expect(existsSync(files.diskPath(lock))).toBe(false);
  });

  test("a host with folder saves but no link inspection can open and save", async () => {
    hub = startHost(files, undefined, "noInspect");
    make();
    await desktop.openProject();
    await save();
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe("mine");
    expect(files.tree.has(marker)).toBe(false);
    expect(existsSync(files.diskPath(lock))).toBe(false);
  });

  test("an old engine's refusal is recognized by code regardless of its words", async () => {
    hub = startHost(files, undefined, "unsupported");
    make();
    await desktop.openProject();
    await expect(save()).rejects.toThrow("Update MOSS");
    expect(files.tree.has(marker)).toBe(false);
    files.tree.set(lock, bytes("busy"));
    await expect(desktop.openRecent("Hana")).rejects.toThrow("Update MOSS");
  });

  test("an edit between the panel check and the write is named and kept, also in Japanese", async () => {
    await desktop.openProject();
    const { request } = channel;
    channel.request = (async (...a: Parameters<typeof request>) => {
      if (a[0] === "writeFile" && (a[1] as { path: string }).path === "grant:g1/mochi-project.json")
        files.tree.set("grant:g1/mochi-project.json", bytes("external"));
      return request.apply(channel, a);
    }) as typeof request;
    setWindowStrings(jaTable);
    try {
      const error = await save().catch((e: Error) => e.message);
      expect(error).toContain("mochi-project.json が変更");
      expect(error).toContain("別のフォルダ");
      expect(error).not.toContain("replaced");
      await expect(desktop.saveProject(null, "new", [["notes.txt", bytes("x")]], "key")).rejects.toThrow("プロジェクトファイル");
      await expect(desktop.readFolder("grant:g1", { maxEntries: 100, maxEntryBytes: 1, maxTotalBytes: 1000 })).rejects.toThrow("大きすぎます");
    } finally { setWindowStrings(EMPTY_STRINGS); }
    expect(text(files.tree.get("grant:g1/mochi-project.json"))).toBe("external");
    expect(files.tree.has(marker)).toBe(true);
  });

  test("disk spelling is normalized only on a folded volume", () => {
    expect(memberName("Meshes", true)).toBe("meshes");
    expect(memberName("Meshes/MESH_0001.JSON", true)).toBe("meshes/mesh_0001.json");
    expect(memberName("MOCHI-PROJECT.JSON", true)).toBe("mochi-project.json");
    expect(memberName("MOCHI-PROJECT.JSON", false)).toBe("MOCHI-PROJECT.JSON");
    expect(memberName("My notes.TXT", true)).toBe("My notes.TXT");
  });

  test("a large member stays staged until its final piece, and a closed panel discards the partial write", async () => {
    await desktop.openProject();
    const first = channelFor(hub);
    const path = "grant:g1/mochi-project.json";
    const expectedHash = new Bun.CryptoHasher("sha256").update(files.tree.get(path)!).digest("hex");
    expect(await first.channel.request("beginSave", { token: "grant:g1" })).toBe(true);
    await first.channel.request("projectPart", { path, expectedHash, offset: 0, last: false }, { bytes: bytes("one") });
    expect(text(files.tree.get(path))).toBe('{"v":1}');
    first.close();
    await waitForLockRelease(files.diskPath(lock));
    expect(text(files.tree.get(path))).toBe('{"v":1}');
    expect(await channel.request("beginSave", { token: "grant:g1" })).toBe(true);
    await channel.request("projectPart", { path, expectedHash, offset: 0, last: false }, { bytes: bytes("one") });
    await channel.request("projectPart", { path, expectedHash, offset: 3, last: true }, { bytes: bytes("two") });
    await channel.request("endSave", { token: "grant:g1" });
    expect(text(files.tree.get(path))).toBe("onetwo");
  });

  test("a separate manual change and the interrupted save are both visible", async () => {
    const sha = (t: string) => new Bun.CryptoHasher("sha256").update(t).digest("hex");
    const notes: string[] = [];
    desktop = new MossDesktop({ files, channel, onNote: (s) => notes.push(s) });
    files.tree.set(marker, bytes(JSON.stringify({version: 1, files: [
      { path: "mochi-project.json", oldHash: sha('{"v":1}'), newHash: sha("new"), text: "new" },
    ], unchanged: { "meshes/a.json": sha("earlier"), [assetName("a")]: sha("png-a") } })));
    const got = new Map((await desktop.openProject())!.files);
    expect(text(got.get("mochi-project.json"))).toBe("new");
    expect(text(got.get("meshes/a.json"))).toBe(oldMesh);
    expect(notes.at(-1)).toContain("meshes/a.json");
  });

  test("a hand edit after publication survives a planned removal", async () => {
    await desktop.openProject();
    const mesh = "grant:g1/meshes/a.json", { request } = channel;
    channel.request = (async (...a: Parameters<typeof request>) => {
      const result = await request.apply(channel, a);
      if (a[0] === "writeFile" && (a[1] as { path: string }).path === marker) files.tree.set(mesh, bytes("by hand"));
      return result;
    }) as typeof request;
    await expect(save()).rejects.toThrow("changed since it was opened here");
    expect(text(files.tree.get(mesh))).toBe("by hand");
    expect(files.tree.has(marker)).toBe(true);
    expect(existsSync(files.diskPath(lock))).toBe(false);
  });

  test("a failed final removal reports a committed save and releases the lock for a retry", async () => {
    await desktop.openProject();
    const { request } = channel;
    channel.request = (async (...a: Parameters<typeof request>) => {
      if (a[0] === "removeProjectFile" && (a[1] as { path: string }).path === marker) throw new Error("busy disk");
      return request.apply(channel, a);
    }) as typeof request;
    await expect(save()).rejects.toThrow("couldn’t be finished");
    expect(files.tree.has(marker)).toBe(true);
    expect(existsSync(files.diskPath(lock))).toBe(false);
    channel.request = request;
    await save();
    expect(files.tree.has(marker)).toBe(false);
  });
});

async function waitForLockRelease(path: string): Promise<void> {
  const end = Date.now() + 2000;
  while (existsSync(path) && Date.now() < end) await Bun.sleep(5);
  expect(existsSync(path)).toBe(false);
}
