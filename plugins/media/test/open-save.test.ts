// The panel and the host half together, with a fake editor: a project opened with its clip loaded from beside it, saved back with its
// recorded strings (a no-edit round trip is byte-identical), the fence, a discard, an import and the exports.
import { afterEach, describe, expect, test } from "bun:test";
import { clipsIn, live, projectFile, world } from "./world";
import { commandKey } from "../../../vendor/craft/host-theme";

/** What MediaInspect answers after its first line, which names the project. */
const told = (text: string) => JSON.parse(text.replace(/^In [^\n]* \(the (?:Video|Motion) panel\):\n/, ""));

/** The person's save key, pressed over the editor: what reaches the editor's own canvas is `reached`. */
function pressSave(canvas: HTMLElement): { reached: boolean } {
  const seen = { reached: false };
  document.body.append(canvas);
  canvas.addEventListener("keydown", () => (seen.reached = true), { once: true });
  const mac = commandKey() === "Cmd";
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
  canvas.remove();
  return seen;
}

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

const png = (n: number) => new Uint8Array([137, 80, 78, 71, n]);
const dec = (b: Uint8Array | undefined) => (b === undefined ? "" : new TextDecoder().decode(b));
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

describe("a project with its clip beside it", () => {
  const original = projectFile([{ name: "clip.png", path: "clip.png" }], 1);
  const files = () => ({ "home/S/work/Edit.fcproj": original, "home/S/work/clip.png": png(1) });

  test("opens with the clip loaded (online), not unsaved; MediaInspect says so", async () => {
    const w = await world(files());
    const r = await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    expect(r.text).toContain("Opened Edit.fcproj in Video.");
    expect(r.text).toContain("1 media file(s) loaded from beside the project");
    expect(w.film.items[0]!.path).toBe("/files/clip.png");
    expect(w.ctl.view.dirty).toBe(false);
    const info = told((await w.tool("MediaInspect", {})).text);
    expect(info.media[0]).toMatchObject({ name: "clip.png", status: "online" });
    expect(info.beside.loaded).toEqual([{ file: "home/S/work/clip.png", editorPath: "/files/clip.png" }]);
    expect(info.beside.missing).toEqual([]);
    expect(told((await w.tool("MediaInspect", { what: "beside" })).text)).toEqual({ beside: { loaded: info.beside.loaded, missing: [], steps: expect.any(Array) } });
  });

  test("Rename… gives the project's file another name: its clip stays beside it, and the next Save writes the renamed file", async () => {
    const w = await world(files());
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    const done = await w.ctl.rename("Cut");
    expect([done, w.ctl.view.note?.text]).toEqual([true, "Renamed to Cut.fcproj."]);
    expect(w.ctl.view).toMatchObject({ name: "Cut.fcproj", target: { kind: "path", path: "home/S/work/Cut.fcproj" }, dirty: false });
    expect((await w.tool("MediaSave", {})).text).toBe("Saved Cut.fcproj to home/S/work/Cut.fcproj (Video).");
    expect([w.fs.store.has("home/S/work/Edit.fcproj"), sha(w.fs.store.get("home/S/work/Cut.fcproj")!)]).toEqual([false, sha(original)]);
  });

  test("saved with no change, the project on disk is byte-identical", async () => {
    const w = await world(files());
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    const before = sha(original);
    const s = await w.tool("MediaSave", {});
    expect(s.text).toBe("Saved Edit.fcproj to home/S/work/Edit.fcproj (Video).");
    expect(sha(w.fs.store.get("home/S/work/Edit.fcproj")!)).toBe(before);
  });

  test("an edit by the bot, saved in place: the file changes, still records the clip by its string; the clip file is untouched", async () => {
    const w = await world(files());
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 1 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await new Promise((r) => setTimeout(r, 10));
    expect(w.ctl.view.dirty).toBe(true);
    expect((await w.tool("MediaSave", {})).text).toContain("Saved Edit.fcproj");
    const saved = w.fs.store.get("home/S/work/Edit.fcproj")!;
    expect(clipsIn(saved)).toBe(2);
    expect(dec(saved)).toContain('"path":"clip.png"');
    expect(dec(saved)).not.toContain("/files/");
    expect(w.fs.store.get("home/S/work/clip.png")).toEqual(png(1));
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("the person's save key is the panel's Save; a project that could not be written, or that only the editor saved, stays unsaved", async () => {
    const path = "home/S/work/Edit.fcproj";
    const w = await world(files());
    await w.tool("MediaOpen", { path });
    const before = dec(w.fs.store.get(path));
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 1 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await w.editor.refresh();
    expect(pressSave(w.editor.canvas).reached).toBe(false);
    for (let i = 0; i < 400 && (w.ctl.view.dirty || w.ctl.view.busy !== undefined); i++) await new Promise((r) => setTimeout(r, 5));
    expect(w.ctl.view.dirty).toBe(false);
    const written = w.fs.store.get(path)!;
    expect(dec(written)).not.toBe(before);
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 2 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    const begin = w.fs.writeBegin;
    w.fs.writeBegin = async () => { throw new Error("the disk is full"); };
    expect(await w.ctl.save()).toMatchObject({ saved: false });
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.ctl.view.note?.text).toContain("the disk is full");
    w.fs.writeBegin = begin;
    await w.tool("MediaExecute", { command: "file.save", params: {} });
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.fs.store.get(path)).toEqual(written);
    expect((await w.ctl.save()).saved).toBe(true);
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("the editor's own Save, chosen in the editor, becomes the panel's: the file is written; a bot's stays in the page", async () => {
    const path = "home/S/work/Edit.fcproj";
    const w = await world(files());
    await w.tool("MediaOpen", { path });
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 1 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await w.editor.refresh();
    const before = w.fs.store.get(path)!;
    await w.tool("MediaExecute", { command: "file.save", params: {} });
    await new Promise((r) => setTimeout(r, 100));
    expect(w.fs.store.get(path)).toEqual(before);
    expect(w.ctl.view.dirty).toBe(true);
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 2 } });
    for (let i = 0; i < 100 && !w.editor.dirty; i++) await w.editor.refresh();
    await w.editor.execute("file.save", {});
    for (let i = 0; i < 200 && w.ctl.view.dirty; i++) await new Promise((r) => setTimeout(r, 5));
    expect(w.ctl.view.dirty).toBe(false);
    expect(clipsIn(w.fs.store.get(path)!)).toBe(3);
  });

  test("a Save as whose press came too late for the picker says so; the project stays unsaved, and the next one saves it", async () => {
    const w = await world(files());
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 1 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await w.editor.refresh();
    w.picks.late = true;
    expect(await w.ctl.saveAs()).toMatchObject({ saved: false });
    expect(w.ctl.view).toMatchObject({ dirty: true, note: { text: "Not saved yet: use Save as… to choose where.", error: true } });
    w.picks.late = false;
    w.picks.save = { grants: [{ token: "home/S/work/As.fcproj", name: "As.fcproj", kind: "file", access: "write" }] };
    expect(await w.ctl.saveAs()).toMatchObject({ saved: true, name: "As.fcproj" });
  });

  test("a Save as reads as saved, though the editor calls the project it copied changed; the next edit is unsaved", async () => {
    const w = await world(files());
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 1 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await w.editor.refresh();
    w.picks.save = { grants: [{ token: "home/S/work/As.fcproj", name: "As.fcproj", kind: "file", access: "write" }] };
    expect(await w.ctl.saveAs()).toMatchObject({ saved: true, name: "As.fcproj" });
    await w.editor.refresh();
    expect(w.film.dirty).toBe(true);
    expect(w.ctl.view.dirty).toBe(false);
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: { seconds: 2 } });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    // That file is the open project's own now: a bot's save to its path is the project's save.
    expect((await w.tool("MediaSave", { path: "home/S/work/As.fcproj" })).text).toStartWith("Saved As.fcproj");
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("a clip brought in with an import from outside the folder keeps the editor's own path when saved", async () => {
    const w = await world({ ...files(), "home/S/else/other.png": png(2) });
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    expect((await w.tool("MediaOpen", { path: "home/S/else/other.png" })).text).toContain("only read, never written");
    await w.tool("MediaSave", {});
    const text = dec(w.fs.store.get("home/S/work/Edit.fcproj"));
    expect(text).toContain('"path":"/files/other.png"');
    expect(text).toContain('"path":"clip.png"');
    expect(w.fs.store.get("home/S/else/other.png")).toEqual(png(2));
  });
});

describe("the short inspect modes", () => {
  test("clips: how many items each track holds; media: the project line and the media; exports: the editor's own list, short", async () => {
    const w = await world({ "home/S/work/Edit.fcproj": projectFile([{ name: "clip.png", path: "clip.png" }], 3), "home/S/work/clip.png": png(1) });
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    const clips = told((await w.tool("MediaInspect", { what: "clips" })).text);
    expect(clips.videoItems).toBe(3);
    const media = told((await w.tool("MediaInspect", { what: "media" })).text);
    expect(media.media[0]).toMatchObject({ name: "clip.png", status: "online" });
    expect(told((await w.tool("MediaInspect", { what: "beside" })).text).beside.loaded).toHaveLength(1);
    expect(media.project.path).toBe("/projects/Edit.fcproj");
    expect(told((await w.tool("MediaInspect", { what: "exports" })).text)).toEqual([]);
  });
});

describe("the fence", () => {
  test("the inside clip loads; a .. path and an absolute path stay missing with the Import… choice; only the inside file is read", async () => {
    const proj = projectFile([{ name: "in.png", path: "in.png" }, { name: "up.png", path: "../up.png" }, { name: "abs.png", path: "/Users/x/abs.png" }]);
    const w = await world({ "home/S/work/F.fcproj": proj, "home/S/work/in.png": png(1), "home/S/up.png": png(2), "/Users/x/abs.png": png(3) });
    const r = await w.tool("MediaOpen", { path: "home/S/work/F.fcproj" });
    expect(r.text).toContain("1 media file(s) loaded");
    expect(r.text).toContain("2 missing");
    expect(r.text).toContain("use Import…");
    const info = { ...told((await w.tool("MediaInspect", {})).text), ...told((await w.tool("MediaInspect", { what: "beside" })).text) };
    expect(info.media.map((m: { name: string; status: string }) => `${m.name}=${m.status}`)).toEqual(["in.png=online", "up.png=missing", "abs.png=missing"]);
    expect(info.beside.missing.map((m: { why: string }) => m.why)).toEqual(["a path with .. is never read", "an absolute path is never read: only files in the project's own folder or below it"]);
    expect(w.fs.reads.filter((p) => p !== "home/S/work/F.fcproj")).toEqual(["home/S/work/in.png"]);
    const st = JSON.parse((await w.tool("MediaStatus", {})).text);
    expect(st.lastProjectMedia.read).toEqual(["home/S/work/in.png"]);
    expect(st.lastProjectMedia.refused).toHaveLength(2);
    expect(w.ctl.view.missing).toHaveLength(2);
  });
});

describe("an unsaved edit, discarded", () => {
  test("refused without discard; with it the editor restarts and the file on disk is unchanged", async () => {
    const original = projectFile([{ name: "clip.png", path: "clip.png" }], 1);
    const w = await world({ "home/S/work/Edit.fcproj": original, "home/S/work/clip.png": png(1) });
    await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
    for (let i = 0; i < 100 && !w.ctl.view.dirty; i++) await new Promise((r) => setTimeout(r, 10));
    const no = await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" });
    expect(no.error).toBe(true);
    expect(no.text).toBe("Edit.fcproj has unsaved changes. Save it first, or pass discard: true");
    const d = await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj", discard: true }).catch((e: unknown) => ({ text: String(e), error: true }));
    expect(w.fs.store.get("home/S/work/Edit.fcproj")).toEqual(original);
    expect(d.text).toBeTruthy();
    await new Promise((r) => setTimeout(r, 1300));
    expect(w.reloads).toBeGreaterThan(0);
  });
});

test("opening a clip in its own tab starts the timeline once and leaves both source files intact", async () => {
  const path = "home/S/work/clip.png", another = "home/S/work/other.png";
  const w = await world({ [path]: png(1), [another]: png(2) }, { sequenceFrom: path });
  expect((await w.tool("MediaOpen", { path })).error).toBe(false);
  expect(w.film.clips).toBe(1);
  expect((await w.tool("MediaOpen", { path: another })).error).toBe(false);
  expect(w.film.calls.filter(c => c === "file.newSequenceFromClip")).toHaveLength(1);
  expect(w.fs.store.get(path)).toEqual(png(1));
  expect(w.fs.store.get(another)).toEqual(png(2));
});

describe("exports and saved copies", () => {
  test("a GIF export writes one file; H.264 is refused; a copy to another path is a project there", async () => {
    const w = await world({ "home/S/work/clip.png": png(1) });
    await w.tool("MediaOpen", { path: "home/S/work/clip.png" });
    const g = await w.tool("MediaExport", { format: "gif", path: "home/S/work/cut.gif" });
    const edl = await w.tool("MediaExport", { format: "edl", path: "home/S/work/cut.edl" });
    expect(edl.text).toContain("Exported EDL to home/S/work/cut.edl");
    expect(g.text).toContain("Exported GIF to home/S/work/cut.gif");
    expect(dec(w.fs.store.get("home/S/work/cut.gif"))).toBe("GIF89a-fake");
    expect((await w.tool("MediaExport", { format: "h264", path: "home/S/work/cut.mp4" })).text).toContain("MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are");
    const c = await w.tool("MediaSave", { path: "home/S/work/New.fcproj" });
    expect(c.text).toContain("Saved New.fcproj");
    expect(dec(w.fs.store.get("home/S/work/New.fcproj"))).toContain("filmcraft.project");
    expect(w.fs.store.get("home/S/work/clip.png")).toEqual(png(1));
  });
});

describe("a project opened while the panel's editor is not up yet", () => {
  const original = projectFile([{ name: "clip.png", path: "clip.png" }], 1);
  const files = () => ({ "home/S/work/Edit.fcproj": original, "home/S/work/clip.png": png(1) });

  test("the host keeps it, hands it over when the editor says ready, and the clip is found online with no import left over", async () => {
    const w = await world(files(), { holdReady: true });
    const asked = await w.tool("MediaOpen", { path: "home/S/work/Edit.fcproj" }).catch((e: unknown) => ({ text: String(e), error: true }));
    // Nothing was delivered: the editor is not there.
    expect(w.film.path).toBeUndefined();
    await w.release();
    for (let i = 0; i < 400 && w.film.path === undefined; i++) await new Promise((r) => setTimeout(r, 5));
    for (let i = 0; i < 400 && w.ctl.view.note?.text === undefined; i++) await new Promise((r) => setTimeout(r, 5));
    // The open is done when its note says what it loaded.
    for (let i = 0; i < 400 && !(w.ctl.view.note?.text ?? "").includes("media file"); i++) await new Promise((r) => setTimeout(r, 5));
    const info = told((await w.tool("MediaInspect", {})).text);
    const beside = told((await w.tool("MediaInspect", { what: "beside" })).text).beside;
    expect(`${asked.text}`.length).toBeGreaterThan(0);
    expect(info.project.path).toBe("/projects/Edit.fcproj");
    // The file is there beside the project: the entry is online, and the import's own copy is gone.
    expect(info.media).toEqual([{ item: 1, name: "clip.png", path: "/files/clip.png", status: "online" }]);
    expect(beside.missing).toEqual([]);
    expect(beside.steps.join(" | ")).toContain("relink item 1");
  });
});
