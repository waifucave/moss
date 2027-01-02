// An unsaved video project has its copy (plugins/office/client/kept.ts): the project alone, its media read again from where they are.
import { afterEach, expect, test } from "bun:test";
import { KeptCopies } from "../../office/host/kept-store";
import { motionWorld } from "./motion-world";
import { clipsIn, live, projectFile, world } from "./world";

afterEach(() => { for (const c of live.splice(0)) c.dispose(); });
const until = async (is: () => boolean) => { for (let i = 0; i < 300 && !is(); i++) await Bun.sleep(10); expect(is()).toBe(true); };
const png = new Uint8Array([137, 80, 78, 71, 1]);
const EDIT = "home/S/work/Edit.fcproj", original = projectFile([{ name: "clip.png", path: "clip.png" }], 1);

test("the page stops with a cut in it: its tab has the project back by itself, unsaved, with its clip, and Save writes it over its file", async () => {
  const w = await world({ [EDIT]: original, "home/S/work/clip.png": png }, { tab: "s1/t" });
  await w.tool("MediaOpen", { path: EDIT });
  await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  await w.rest();
  expect(w.ctl.view.dirty).toBe(true);
  w.ctl.dispose();
  const x = await world({}, { of: w, tab: "s1/t" });
  await until(() => x.ctl.view.note !== undefined);
  expect(x.ctl.view).toMatchObject({ name: "Edit.fcproj", target: { kind: "path", path: EDIT }, dirty: true, kept: "current", missing: [] });
  expect(x.film.items.map((m) => [m.name, x.film.registry.has(m.path)])).toEqual([["clip.png", true]]);
  expect(w.fs.store.get(EDIT)).toEqual(original);
  expect(await x.ctl.save()).toMatchObject({ saved: true });
  expect(clipsIn(w.fs.store.get(EDIT)!)).toBe(2);
  expect(x.ctl.view.kept).toBeUndefined();
});

test("a copy was made, the project changes again and is saved in the same panel: it is saved, the copy is gone, and a change after that is one", async () => {
  const w = await world({ [EDIT]: original, "home/S/work/clip.png": png }, { tab: "s1/t" });
  await w.tool("MediaOpen", { path: EDIT });
  const cut = () => w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  await cut();
  await w.rest();
  const copied = w.film.revision;
  await cut();
  expect(await w.ctl.save()).toMatchObject({ saved: true });
  expect([w.ctl.view.dirty, w.ctl.view.kept, w.editor.dirty, clipsIn(w.fs.store.get(EDIT)!)]).toEqual([false, undefined, false, 3]);
  // Undone to what the copy held: that isn't what the file holds.
  w.film.revision = copied;
  w.film.dirty = true;
  await w.editor.refresh();
  expect(w.ctl.view.dirty).toBe(true);
  w.film.dirty = false;
  await w.editor.refresh();
  w.ctl.dispose();
  const x = await world({}, { of: w, tab: "s1/t" });
  await Bun.sleep(50);
  expect(x.ctl.view.name).toBeUndefined();
});

test("a clip opened from MOSS's folders, in a project with no file yet, is read again; one from the person's own picker is named as missing", async () => {
  const CLIP = "home/S/Holiday.mp4", w = await world({ [CLIP]: png }, { tab: "s1/t", sequenceFrom: CLIP });
  await w.tool("MediaOpen", { path: CLIP });
  await w.editor.importMedia("Mine.mp4", png);
  await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  await w.rest();
  w.ctl.dispose();
  const x = await world({}, { of: w, tab: "s1/t" });
  await until(() => x.ctl.view.note !== undefined);
  expect(x.ctl.view).toMatchObject({ dirty: true, missing: [{ name: "Mine.mp4" }] });
  expect(x.ctl.view.target).toBeUndefined();
  expect(x.film.items.map((m) => [m.name, x.film.registry.has(m.path)])).toEqual([["Holiday.mp4", true], ["Mine.mp4", false]]);
  // The clips themselves are in no copy.
  expect(x.film.clips).toBe(2);
});

test("clips picked with Import… are there again when the work comes back while their permission lasts; one that can't be read any more is named, with what to do", async () => {
  const w = await world({ [EDIT]: projectFile([], 1) }, { tab: "s1/t", picks: { open: ["Mine.mp4", "Gone.mp4"], held: { "Mine.mp4": png, "Gone.mp4": png } } });
  await w.tool("MediaOpen", { path: EDIT });
  await w.ctl.importPicked();
  await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  await w.rest();
  w.ctl.dispose();
  const x = await world({}, { of: w, tab: "s1/t", picks: { held: { "Mine.mp4": png } } });
  await until(() => x.ctl.view.note?.text.includes("back") === true);
  expect(x.film.items.map((m) => [m.name, x.film.registry.has(m.path)])).toEqual([["Mine.mp4", true], ["Gone.mp4", false]]);
  expect(x.ctl.view).toMatchObject({ dirty: true, missing: [{ name: "Gone.mp4" }] });
  expect(x.ctl.view.note!.text).toEndWith("Gone.mp4 came from your own files and can't be read any more: pick it again with Import…");
});

test("the project opened in another tab asks, and Keep has the cut back", async () => {
  const w = await world({ [EDIT]: original, "home/S/work/clip.png": png }, { tab: "s1/t" });
  await w.tool("MediaOpen", { path: EDIT });
  await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  await w.rest();
  w.ctl.dispose();
  const x = await world({}, { of: w, tab: "s1/u" });
  await x.tool("MediaOpen", { path: EDIT });
  await until(() => x.ctl.view.offer !== undefined);
  expect(x.film.clips).toBe(1);
  await x.ctl.keepOffer();
  expect(x.ctl.view).toMatchObject({ dirty: true, missing: [], name: "Edit.fcproj" });
  expect(x.ctl.view.offer).toBeUndefined();
  expect(x.film.clips).toBe(2);
});

test("the editor's own Save while a copy is just being made is the panel's too: the file is written, and the copy is gone", async () => {
  const w = await world({ [EDIT]: original, "home/S/work/clip.png": png }, { tab: "s1/t" });
  await w.tool("MediaOpen", { path: EDIT });
  await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  const run = w.film.execute;
  let saved = false;
  w.film.execute = async (command, params) => {
    // The person's Save lands between the asking for the copy and the copy.
    if (command === "file.saveCopy" && !saved) { saved = true; await run("file.save", {}); }
    return run(command, params);
  };
  // (The copy that is asked for here is never one: the save comes before it.)
  void w.rest().catch(() => undefined);
  await until(() => saved && !w.ctl.view.dirty);
  expect([clipsIn(w.fs.store.get(EDIT)!), w.ctl.view.kept]).toEqual([2, undefined]);
  w.ctl.dispose();
  const x = await world({}, { of: w, tab: "s1/t" });
  await Bun.sleep(50);
  expect([x.ctl.view.name, x.ctl.view.offer]).toEqual([undefined, undefined]);
});

test("saved, and the panel is gone before its last word reaches the engine: nobody is asked about saved work", async () => {
  const w = await world({ [EDIT]: original, "home/S/work/clip.png": png }, { tab: "s1/t" });
  await w.tool("MediaOpen", { path: EDIT });
  await w.tool("MediaExecute", { command: "sequence.addEdit", params: {} });
  await w.rest();
  const serve = KeptCopies.prototype.serve;
  // What the panel says of its copy after the save is lost with it.
  KeptCopies.prototype.serve = async function (this: KeptCopies, ...a: Parameters<typeof serve>) { if (a[1].op !== "kept-drop") await serve.apply(this, a); };
  try {
    expect(await w.ctl.save()).toMatchObject({ saved: true });
    w.ctl.dispose();
    const x = await world({}, { of: w, tab: "s1/t" });
    await Bun.sleep(50);
    expect([x.ctl.view.name, x.ctl.view.offer]).toEqual([undefined, undefined]);
  } finally {
    KeptCopies.prototype.serve = serve;
  }
});

test("a motion project: its copy leaves it the project it is and unsaved, the editor's own Save after it is the panel's, and it comes back too", async () => {
  const made = await motionWorld({});
  const INTRO = "home/S/work/Intro.ecproj", first = made.fake.serialize();
  made.ctl.dispose();
  const w = await motionWorld({ [INTRO]: first }, {}, {}, { tab: "s1/m" });
  await w.tool("MediaOpen", { path: INTRO });
  const change = (name: string) => w.tool("MediaExecute", { command: "comp.new", params: { name } });
  await change("One");
  const at = w.fake.path;
  await w.rest();
  expect([w.fake.path, w.fake.dirty, w.fs.store.get(INTRO)]).toEqual([at, true, first]);
  // The person's own Save, inside the editor.
  await w.editor.refresh();
  w.fake.dirty = false;
  await w.editor.refresh();
  await until(() => !w.ctl.view.dirty);
  expect([new TextDecoder().decode(w.fs.store.get(INTRO)).includes("One"), w.ctl.view.kept]).toEqual([true, undefined]);
  await change("Two");
  await w.rest();
  w.ctl.dispose();
  const x = await motionWorld({}, {}, {}, { of: w, tab: "s1/m" });
  await until(() => x.ctl.view.note !== undefined);
  expect(x.ctl.view).toMatchObject({ name: "Intro.ecproj", target: { kind: "path", path: INTRO }, dirty: true });
  expect(x.fake.items.map((i) => i.name)).toEqual(["Comp 1", "One", "Two"]);
});

test("a new project in no session is asked about in the next new one, and not where a file is on its way", async () => {
  const w = await world({ [EDIT]: original, "home/S/work/clip.png": png }, { aside: { awaits: false } });
  await w.editor.importMedia("Mine.mp4", png);
  await w.editor.refresh();
  await w.rest();
  w.ctl.dispose();
  const x = await world({}, { of: w, aside: { awaits: true } });
  await x.tool("MediaOpen", { path: EDIT });
  await Bun.sleep(50);
  expect(x.ctl.view.offer).toBeUndefined();
  x.ctl.dispose();
  const y = await world({}, { of: w, aside: { awaits: false } });
  await until(() => y.ctl.view.offer !== undefined);
  y.ctl.discardOffer();
  expect(y.ctl.view.offer).toBeUndefined();
});
