// Unsaved work in Creative's editors has its copy (plugins/office/client/kept.ts): the real controller, editors and host half over the fake page APIs.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { KeptWork } from "../../office/client/kept";
import { contentOf, type FakeFig, type FakePdf, type FakePhoto, live, pdfFile, photoFile, svgFile, textOf, world, zipFile } from "./world";

afterEach(() => { for (const c of live.splice(0)) c.dispose(); });
/** The panel's next look whether a copy is due (its own clock asks every second), and what it did then, are done. */
const looked = () => new Promise<void>((done) => {
  const tick = KeptWork.prototype.tick;
  KeptWork.prototype.tick = async function (this: KeptWork) { KeptWork.prototype.tick = tick; await tick.call(this); done(); };
});
const until = async (is: () => boolean) => { for (let i = 0; i < 300 && !is(); i++) await Bun.sleep(10); expect(is()).toBe(true); };

for (const [id, ext, make] of [["vectorcraft", "svg", svgFile], ["figcraft", "figcraft", zipFile]] as const) describe(id, () => {
  const A = `home/S/A.${ext}`, a0 = make("first");

  test("the page stops with an edit in it: its tab has the edit back by itself, unsaved, and the file is as it was", async () => {
    const w = await world(id, { [A]: a0 }, { tab: "s1/t" });
    await w.tool("CreativeOpen", { path: A, app: id });
    w.craft.edit("+edit");
    await w.editor.refresh();
    await w.rest();
    expect(w.ctl.view.dirty).toBe(true);
    w.ctl.dispose();
    const x = await world(id, {}, { of: w, tab: "s1/t" });
    await until(() => x.ctl.view.name !== undefined);
    expect(x.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A }, dirty: true, copied: "current" });
    expect(x.craft.shown!.content).toBe("first+edit");
    expect(w.fs.store.get(A)).toEqual(a0);
    if (id === "figcraft") {
      expect(await x.ctl.save()).toMatchObject({ saved: true });
      expect(contentOf(w.fs.store.get(A)!)).toBe("first+edit");
      expect(x.ctl.view.copied).toBeUndefined();
    }
  });

  if (id === "vectorcraft") test("a copy leaves the drawing unsaved in the editor too; changed again and saved in the same panel, it is saved and the copy is gone", async () => {
    const w = await world(id, { [A]: a0 }, { tab: "s1/t" });
    await w.tool("CreativeOpen", { path: A, app: id });
    w.craft.edit("+one");
    await w.editor.refresh();
    await w.rest();
    expect(w.craft.shown!.dirty).toBe(true);
    w.craft.edit("+two");
    expect((await w.tool("CreativeSave", { app: id, path: "home/S/B.svg" })).error).toBe(false);
    expect([textOf(w.fs.store.get("home/S/B.svg")!)?.includes("first+one+two"), w.ctl.view.dirty, w.ctl.view.copied, w.craft.shown!.dirty]).toEqual([true, false, undefined, false]);
  });
  if (id === "figcraft") test("a copy was made, the design changes again and is saved in the same panel, by the button and by the person's own key: it is saved and the copy is gone", async () => {
    const w = await world(id, { [A]: a0 }, { tab: "s1/t" });
    await w.tool("CreativeOpen", { path: A, app: id });
    const change = async (text: string) => { w.craft.edit(text); await w.editor.refresh(); expect(w.ctl.view.dirty).toBe(true); };
    await change("+one");
    await w.rest();
    await change("+two");
    expect(await w.ctl.save()).toMatchObject({ saved: true });
    expect([contentOf(w.fs.store.get(A)!), w.ctl.view.dirty, w.ctl.view.copied, w.craft.shown!.dirty]).toEqual(["first+one+two", false, undefined, false]);
    await change("+three");
    await w.rest();
    (w.craft as FakeFig).pressSave();
    await until(() => !w.ctl.view.dirty);
    expect([contentOf(w.fs.store.get(A)!), w.ctl.view.copied, w.craft.shown!.dirty]).toEqual(["first+one+two+three", undefined, false]);
    w.ctl.dispose();
    const x = await world(id, {}, { of: w, tab: "s1/t" });
    await Bun.sleep(50);
    expect(x.ctl.view.name).toBeUndefined();
  });

  test("opened in another tab, the file asks: Discard leaves it as it is and asks no more", async () => {
    const w = await world(id, { [A]: a0 }, { tab: "s1/t" });
    await w.tool("CreativeOpen", { path: A, app: id });
    w.craft.edit("+edit");
    await w.editor.refresh();
    await w.rest();
    w.ctl.dispose();
    const x = await world(id, {}, { of: w, tab: "s1/u" });
    await x.tool("CreativeOpen", { path: A, app: id });
    await until(() => x.ctl.view.offer !== undefined);
    expect((await x.tool("CreativeExecute", { app: id, command: "shape.rectangle", params: { x: 1 } })).text).toContain("the person is being asked");
    x.ctl.discardOffer();
    expect(x.ctl.view).toMatchObject({ dirty: false });
    await x.tool("CreativeOpen", { path: A, app: id });
    await Bun.sleep(50);
    expect(x.ctl.view.offer).toBeUndefined();
    expect(x.craft.shown!.content).toBe("first");
  });

  test("a document made in the editor has its copy too, comes back without a file, and Save as writes it where the person says", async () => {
    const w = await world(id, {}, { tab: "s1/t" });
    w.craft.add("Untitled", "new");
    w.craft.edit("+edit");
    await w.editor.refresh();
    await w.rest();
    w.ctl.dispose();
    const x = await world(id, {}, { of: w, tab: "s1/t" });
    await until(() => x.ctl.view.name !== undefined);
    expect(x.ctl.view).toMatchObject({ dirty: true, copied: "current" });
    expect(x.ctl.view.target).toBeUndefined();
    x.picks.save = { grants: [{ token: "grant:N", name: `N.${ext}`, kind: "file", access: "write" }] };
    expect(await x.ctl.saveAs()).toMatchObject({ saved: true });
    expect(textOf(w.fs.store.get("grant:N"))).toContain("new+edit");
  });
});

test("an editor that starts again to drop its changes leaves no copy of them", async () => {
  let restarts = 0;
  const w = await world("vectorcraft", { "home/S/A.svg": svgFile("a"), "home/S/B.svg": svgFile("b") }, { tab: "s1/t", reload: () => void restarts++ });
  await w.tool("CreativeOpen", { path: "home/S/A.svg", app: "vectorcraft" });
  w.craft.edit("+edit");
  await w.editor.refresh();
  await w.rest();
  const opens = w.tool("CreativeOpen", { path: "home/S/B.svg", app: "vectorcraft", discard: true });
  await until(() => restarts === 1);
  w.ctl.dispose();
  const x = await world("vectorcraft", {}, { of: w, tab: "s1/t" });
  await until(() => x.ctl.view.name !== undefined);
  await Bun.sleep(50);
  expect(x.ctl.view).toMatchObject({ name: "B.svg", dirty: false });
  expect(x.ctl.view.offer).toBeUndefined();
  expect((await opens).error).toBe(false);
});

for (const [id, ext, make, own] of [["pdfcraft", "pdf", pdfFile, "file.save"], ["photocraft", "psd", (t: string) => photoFile("psd", t), "app.save"]] as const) describe(id, () => {
  const A = `home/S/A.${ext}`, a0 = make("first"), held = (b: Uint8Array) => contentOf(b).replace(/^(8BPS\0\x01)+/, "");
  const edited = async (o: Parameters<typeof world>[2] = {}) => {
    const w = await world(id, { [A]: a0 }, { tab: "s1/t", ...o });
    await w.tool("CreativeOpen", { path: A, app: id });
    w.craft.edit("+edit");
    await w.editor.refresh();
    return w;
  };

  test("the page stops with an edit in it: its tab has the edit back by itself, unsaved, without the editor's own Save, and Save writes it", async () => {
    const w = await edited();
    await w.rest();
    expect([w.ctl.view.dirty, w.craft.shown!.dirty, w.craft.shown!.title, w.fs.store.get(A)]).toEqual([true, true, `A.${ext}`, a0]);
    const calls = (w.craft as FakePdf | FakePhoto).calls;
    expect([calls.includes("file.saveCopy"), calls.includes(own)]).toEqual([true, false]);
    w.ctl.dispose();
    const x = await world(id, {}, { of: w, tab: "s1/t" });
    await until(() => x.ctl.view.name !== undefined);
    expect(x.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A }, dirty: true, copied: "current" });
    expect(x.craft.shown!.content).toEndWith("first+edit");
    expect(await x.ctl.save()).toMatchObject({ saved: true });
    expect([held(x.fs.store.get(A)!), x.ctl.view.dirty, x.ctl.view.copied]).toEqual(["first+edit", false, undefined]);
  });

  test("a copy was made, the document changes again and is saved in the same panel: it is saved whole, and the copy is gone", async () => {
    const w = await edited();
    await w.rest();
    w.craft.edit("+two");
    await w.editor.refresh();
    expect(await w.ctl.save()).toMatchObject({ saved: true });
    expect([held(w.fs.store.get(A)!), w.ctl.view.dirty, w.ctl.view.copied]).toEqual(["first+edit+two", false, undefined]);
  });

  test("an older build without the command has no copy, as before: nothing says there is one, and Save works", async () => {
    const w = await edited({ older: true }), asks = spyOn(w.editor, "givesCopies");
    w.away();
    await looked();
    expect(await asks.mock.results[0]!.value).toBe(false);
    // The look after the editor said no: no copy is made some other way, and it isn't asked again.
    await looked();
    expect(asks).toHaveBeenCalledTimes(1);
    expect([w.ctl.view.dirty, w.ctl.view.copied, (w.craft as FakePdf | FakePhoto).calls.includes(own)]).toEqual([true, undefined, false]);
    expect(await w.ctl.save()).toMatchObject({ saved: true });
    expect(held(w.fs.store.get(A)!)).toBe("first+edit");
  }, 15_000); // (It waits four seconds for a copy that doesn't come: a Mac under load has no second left of bun's five.)
});

test("a PDF editor that doesn't answer at first whether it gives copies is asked again", async () => {
  const w = await world("pdfcraft", {}, { tab: "s1/t" });
  (w.craft as FakePdf).mute = 2;
  w.craft.add("New", "x");
  w.craft.edit("+edit");
  await w.editor.refresh();
  await w.rest();
  expect([w.ctl.view.copied, (w.craft as FakePdf).mute]).toEqual(["current", 0]);
}, 15_000);

test("a photo's first copy waits until the person is away from it, as it may hold the page for seconds", async () => {
  const w = await world("photocraft", {}, { tab: "s1/t" });
  w.craft.add("New", "x");
  w.craft.edit("+edit");
  await w.editor.refresh();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));
  await Bun.sleep(4_200);
  expect([w.ctl.view.dirty, w.ctl.view.copied]).toEqual([true, undefined]);
  await w.rest();
  expect(w.ctl.view.copied).toBe("current");
}, 15_000);
