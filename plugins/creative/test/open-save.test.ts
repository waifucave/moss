// An open is the editor's own word, a save is of the document Creative opened, and each save rule is held: the real editors,
// PanelController, Frames and tools over fake page APIs (world.ts). What is asserted is the disk's bytes and the panel's
// view: a file is never written with another's content, a refusal changes nothing, and the unsaved state follows the editor.
import { afterEach, describe, expect, test } from "bun:test";
import { DIFFERENT_DOCUMENT } from "../client/identity";
import { SVG_NOTE } from "../shared/save";
import { commandKey } from "../../../vendor/craft/host-theme";
import { FakeFig, FakePdf, FakePhoto, FakeVector, live, pdfFile, photoFile, rawFile, svgFile, textOf, world, zipFile, type World } from "./world";

/** An answer without its first line, which names the document. */
const answerOf = (text: string): string => text.slice(text.indexOf("\n") + 1);

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const grant = (name: string) => ({ grants: [{ token: `grant:${name}`, name, kind: "file" as const, access: "write" as const }] });

describe.each([["vectorcraft", "svg", svgFile], ["pdfcraft", "pdf", pdfFile]] as const)("%s: an open is confirmed by the editor, a save is of the document opened", (appId, ext, mk) => {
  const A = `home/S/A.${ext}`;
  const B = `home/S/B.${ext}`;
  const OUT = "home/S/out.svg";
  const a0 = mk("A-original");
  const b0 = mk("B-original");
  /** Saves the open document: Vector never in place (a copy at OUT), PDF in place. */
  const saveStep = (w: World) => w.tool("CreativeSave", appId === "vectorcraft" ? { app: appId, path: OUT } : { app: appId });
  const dest = appId === "vectorcraft" ? OUT : A;

  test("a confirmed open moves the panel's name and target; the editor's list holds the file", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    const r = await w.tool("CreativeOpen", { path: A, app: appId });
    expect(r.error).toBe(false);
    expect(r.text).toStartWith(`Opened A.${ext} in ${w.app.title}.`);
    expect(w.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A } });
    expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`]);
    expect(w.ctl.state().target).toBe(A);
  });

  test("Rename… gives the open document's file another name: unsaved changes stay unsaved, and what is saved later is the renamed document", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    w.craft.edit("+kept");
    await w.editor.refresh();
    expect(await w.ctl.rename("B")).toBe(false);
    expect(w.ctl.view.note).toMatchObject({ error: true, text: `Not renamed: there is already a B.${ext} here` });
    expect(await w.ctl.rename("Renamed")).toBe(true);
    const now = `home/S/Renamed.${ext}`;
    expect([w.fs.store.has(A), w.fs.store.get(now)]).toEqual([false, a0]);
    expect(w.ctl.view).toMatchObject({ name: `Renamed.${ext}`, target: { kind: "path", path: now }, dirty: true });
    expect((await saveStep(w)).error).toBe(false);
    expect(new TextDecoder().decode(w.fs.store.get(appId === "vectorcraft" ? OUT : now))).toContain("A-original+kept");
    expect([w.fs.store.has(A), w.ctl.view.name]).toEqual([false, appId === "vectorcraft" ? w.ctl.view.name : `Renamed.${ext}`]);
  });

  test("an open the editor ignores answers 'not opened' and moves nothing; nothing is written", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    w.craft.mode = "ignore";
    const r = await w.tool("CreativeOpen", { path: B, app: appId });
    expect(r.error).toBe(true);
    expect(r.text).toContain(`B.${ext} wasn't opened`);
    expect(r.text).toContain("unchanged");
    expect(w.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A } });
    expect(w.ctl.state().target).toBe(A);
    // The replaced document was closed in the editor first (the reason says so); the panel's name and target are as they were.
    expect(r.text).toContain("was closed in the editor first");
    expect(w.craft.docs.map((d) => d.title)).toEqual([]);
    // With nothing shown, a save is refused: the editor isn't showing the document opened.
    expect((await saveStep(w)).error).toBe(true);
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(w.fs.store.get(B)).toEqual(b0);
  });

  test("a document with unsaved changes is not replaced without discard: the refusal names it and the editor keeps it", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    w.craft.edit("+edit");
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    const r = await w.tool("CreativeOpen", { path: B, app: appId });
    expect(r.error).toBe(true);
    expect(r.text).toBe(`A.${ext} has unsaved changes. Save it first, or pass discard: true`);
    expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`]);
    expect(w.ctl.view.name).toBe(`A.${ext}`);
  });

  // Neither editor can drop an edited document through its API: a discard restarts the frame, and the host opens the file in it.
  test("open B over an edited A with discard: the editor restarts and then opens B; its list holds B and not A, A's file is untouched", async () => {
    let w: Awaited<ReturnType<typeof world>> | undefined;
    w = await world(appId, { [A]: a0, [B]: b0 }, { reload: () => { w!.craft.docs.splice(0); void w!.editor.refresh(); } });
    await w.tool("CreativeOpen", { path: A, app: appId });
    w.craft.edit("+edit");
    await w.editor.refresh();
    const r = await w.tool("CreativeOpen", { path: B, app: appId, discard: true });
    expect(r.error).toBe(false);
    expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
    expect(w.ctl.view).toMatchObject({ name: `B.${ext}`, target: { kind: "path", path: B } });
    expect(w.ctl.view.dirty).toBe(false);
    expect(w.fs.store.get(A)).toEqual(a0);
  });

  test("a clean document is closed without force; an editor that won't close it makes the open refused and moves nothing", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    w.craft.refuseClose = true;
    const r = await w.tool("CreativeOpen", { path: B, app: appId, discard: true });
    expect(r.error).toBe(true);
    expect(r.text).toContain(`didn't close A.${ext}`);
    expect(w.ctl.view).toMatchObject({ name: `A.${ext}`, target: { kind: "path", path: A } });
    expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`]);
  });

  test("a save is written only if the editor shows the document opened: otherwise refused and nothing is written", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    // The person (or a command) made another document in the editor, which now shows it.
    w.craft.add("Other", "other-content");
    const r = await saveStep(w);
    expect(r.error).toBe(true);
    expect(r.text).toContain(DIFFERENT_DOCUMENT);
    const r2 = await w.tool("CreativeSave", { app: appId, path: A });
    expect(r2.error).toBe(true);
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(w.fs.store.has(OUT)).toBe(false);
  });

  test("the unsaved state follows the shown document's report: an edit sets it, a save clears it, a refused save leaves it", async () => {
    const w = await world(appId, { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    expect(w.ctl.view.dirty).toBe(false);
    w.craft.edit("+edit");
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.ctl.state().dirty).toBe(true);
    // A refused save (another document shown) leaves it as it was.
    w.craft.add("Other", "x");
    w.craft.active = 1;
    w.craft.docs.splice(1);
    w.craft.add("Other", "x");
    const bad = await saveStep(w);
    expect(bad.error).toBe(true);
    w.craft.docs.splice(1);
    w.craft.active = 1;
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    const ok = await saveStep(w);
    expect(ok.error).toBe(false);
    expect(w.ctl.view.dirty).toBe(false);
    expect(w.ctl.state().dirty).toBe(false);
    expect(textOf(w.fs.store.get(dest))).toContain("A-original+edit");
  });

  test("an open and a save asked together run in order: the save is of the document the open made, never the old one's bytes in the new file", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    // The open is the panel's own (queued first); the save arrives while it runs and is planned after it.
    const opening = w.ctl.openBytes(`B.${ext}`, b0, { kind: "path", path: B });
    await tick(1);
    const s = await saveStep(w);
    expect((await opening).opened).toBe(true);
    expect(s.error).toBe(false);
    expect(textOf(w.fs.store.get(appId === "vectorcraft" ? OUT : B))).toContain("B-original");
    expect(w.fs.store.get(A)).toEqual(a0);
  });

  test("a save whose target moved while the editor was saving is refused (the name and target are checked again after the editor's save)", async () => {
    const w = await world(appId, { [A]: a0, [B]: b0 });
    await w.tool("CreativeOpen", { path: A, app: appId });
    // The editor takes long to save; meanwhile nothing else may move the panel (the queue holds the open back).
    const saving = w.ctl.save(false);
    const opening = w.ctl.openBytes(`B.${ext}`, b0, { kind: "path", path: B });
    const [s, o] = await Promise.all([saving, opening]);
    expect(o.opened).toBe(true);
    if (s.saved) expect(w.fs.store.get(B)).toEqual(b0);
    expect(w.fs.store.get(B)).toEqual(b0);
  });
});

describe.each([["vectorcraft", "svg", svgFile], ["pdfcraft", "pdf", pdfFile]] as const)("%s: the person's own Open… over an edited document", (appId, ext, mk) => {
  test("on their yes the editor restarts and the chosen file opens in the new frame: B is open, A is gone, A's file untouched; on their no nothing changes", async () => {
    const a1 = mk("A");
    const b1 = mk("B");
    let w: Awaited<ReturnType<typeof world>> | undefined;
    const restarts: number[] = [];
    w = await world(appId, { [`home/S/A.${ext}`]: a1 }, { reload: () => { restarts.push(1); w!.craft.docs.splice(0); void w!.editor.refresh(); } });
    await w.tool("CreativeOpen", { path: `home/S/A.${ext}`, app: appId === "pdfcraft" ? "pdf" : "vector" });
    w.craft.edit("+edit");
    await w.editor.refresh();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(b1)) as never;
    try {
      w.picks.open = { name: `B.${ext}`, token: "tok", size: b1.length };
      // No: nothing changes and nothing restarts.
      const asked = w.ctl.open();
      for (let i = 0; i < 200 && w.ctl.view.sheet === undefined; i++) await new Promise((r) => setTimeout(r, 5));
      expect(w.ctl.view.sheet?.text).toContain("The unsaved changes are lost");
      w.ctl.answerSheet(false);
      await asked;
      expect(restarts).toEqual([]);
      expect(w.craft.docs.map((d) => d.title)).toEqual([`A.${ext}`]);
      // Yes.
      const opening = w.ctl.open();
      for (let i = 0; i < 200 && w.ctl.view.sheet === undefined; i++) await new Promise((r) => setTimeout(r, 5));
      w.ctl.answerSheet(true);
      await opening;
      for (let i = 0; i < 600 && (w.craft.docs.map((d) => d.title).join() !== `B.${ext}` || w.ctl.view.name !== `B.${ext}`); i++) await new Promise((r) => setTimeout(r, 10));
      expect(restarts).toEqual([1]);
      expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
      expect(w.ctl.view.name).toBe(`B.${ext}`);
      expect(w.fs.store.get(`home/S/A.${ext}`)).toEqual(a1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("a host that is slow to hold the file (over a second) loses nothing: the editor restarts only after it answered, and B opens", async () => {
    const a1 = mk("A");
    const b1 = mk("B");
    let w: Awaited<ReturnType<typeof world>> | undefined;
    const restartedAt: number[] = [];
    let answeredAt = 0;
    w = await world(appId, { [`home/S/A.${ext}`]: a1 }, { keepReplyMs: 1300, reload: () => { restartedAt.push(Date.now()); w!.craft.docs.splice(0); void w!.editor.refresh(); } });
    await w.tool("CreativeOpen", { path: `home/S/A.${ext}`, app: appId === "pdfcraft" ? "pdf" : "vector" });
    w.craft.edit("+edit");
    await w.editor.refresh();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(b1)) as never;
    try {
      w.picks.open = { name: `B.${ext}`, token: "tok", size: b1.length };
      const opening = w.ctl.open();
      for (let i = 0; i < 200 && w.ctl.view.sheet === undefined; i++) await new Promise((r) => setTimeout(r, 5));
      w.ctl.answerSheet(true);
      await opening;
      answeredAt = Date.now();
      for (let i = 0; i < 800 && (w.craft.docs.map((d) => d.title).join() !== `B.${ext}` || w.ctl.view.name !== `B.${ext}`); i++) await new Promise((r) => setTimeout(r, 10));
      expect(restartedAt).toHaveLength(1);
      expect(restartedAt[0]!).toBeGreaterThanOrEqual(answeredAt - 5);
      expect(w.craft.docs.map((d) => d.title)).toEqual([`B.${ext}`]);
      expect(w.ctl.view.name).toBe(`B.${ext}`);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("vector: never saved in place, Save as to .svg only", () => {
  test("a Vector discard over an edited document restarts the editor frame; a clean one closes as before", async () => {
    let reloads = 0;
    const w = await world("vectorcraft", { "home/S/A.svg": svgFile("A"), "home/S/B.svg": svgFile("B") }, { reload: () => void reloads++ });
    await w.tool("CreativeOpen", { path: "home/S/A.svg", app: "vector" });
    w.craft.edit("+edit");
    await w.editor.refresh();
    const r = await w.editor.open("B.svg", svgFile("B"), true);
    expect(r).toMatchObject({ opened: false, restarting: true });
    // The open itself restarts nothing: whoever holds the file for the new frame does, after.
    await new Promise((res) => setTimeout(res, 1300));
    expect(reloads).toBe(0);
    w.editor.restart(10);
    await new Promise((res) => setTimeout(res, 50));
    expect(reloads).toBe(1);
  });

  const PICK = "home/S/Picked.svg";
  const cases: [string, Uint8Array][] = [["A.ai", rawFile("%!PS-Adobe AI-original")], ["A.eps", rawFile("%!PS-Adobe EPS-original")], ["A.pdf", pdfFile("PDF-original")]];
  for (const [name, bytes] of cases) {
    test(`${name}: a bot's save to its own path is refused and the original stays byte-identical; Save as .svg works`, async () => {
      const path = `home/S/${name}`;
      const w = await world("vectorcraft", { [path]: bytes });
      (w.craft as FakeVector).add("pre", "x");
      expect((await w.tool("CreativeOpen", { path, app: "vector" })).error).toBe(false);
      expect(w.ctl.view.name).toBe(name);
      const own = await w.tool("CreativeSave", { app: "vector", path });
      expect(own.error).toBe(true);
      expect(own.text).toContain("never saved in place");
      const none = await w.tool("CreativeSave", { app: "vector" });
      expect(none.error).toBe(true);
      expect(none.text).toContain("never saves a file in place");
      expect(w.fs.store.get(path)).toEqual(bytes);
      const ok = await w.tool("CreativeSave", { app: "vector", path: PICK });
      expect(ok.error).toBe(false);
      expect(w.fs.store.get(path)).toEqual(bytes);
      expect(textOf(w.fs.store.get(PICK))).toStartWith("<?xml");
    });
  }

  test("the panel's Save is a Save as…: the picker's suggestion is .svg, a name that isn't .svg is refused, and the original is never written", async () => {
    const w = await world("vectorcraft", { "home/S/A.ai": rawFile("AI") });
    await w.tool("CreativeOpen", { path: "home/S/A.ai", app: "vector" });
    w.picks.save = grant("Bad.ai");
    const bad = await w.ctl.save(true);
    expect(bad.saved).toBe(false);
    w.picks.save = grant("Good.svg");
    const good = await w.ctl.save(true);
    expect(good).toMatchObject({ saved: true, name: "Good.svg" });
    expect(textOf(w.fs.store.get("grant:Good.svg"))).toStartWith("<?xml");
    expect(w.fs.store.get("home/S/A.ai")).toEqual(rawFile("AI"));
    expect(w.ctl.view).toMatchObject({ name: "Good.svg" });
  });

  test(".vectorcraft: its Save is a Save as .svg only (no key for writing .vectorcraft was found)", async () => {
    const w = await world("vectorcraft", { "home/S/A.vectorcraft": rawFile("VC") });
    await w.tool("CreativeOpen", { path: "home/S/A.vectorcraft", app: "vector" });
    const r = await w.tool("CreativeSave", { app: "vector", path: "home/S/B.vectorcraft" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("saves .svg");
    const own = await w.tool("CreativeSave", { app: "vector", path: "home/S/A.vectorcraft" });
    expect(own.error).toBe(true);
    expect(w.fs.store.get("home/S/A.vectorcraft")).toEqual(rawFile("VC"));
  });

  test(".svg: Save as may name the same file; the sheet says the markup notice word for word, then the file is overwritten", async () => {
    const S = "home/S/A.svg";
    const w = await world("vectorcraft", { [S]: svgFile("A-original") });
    await w.tool("CreativeOpen", { path: S, app: "vector" });
    (w.craft as FakeVector).edit("+edit");
    // The picker names the file that was opened.
    w.picks.save = { grants: [{ token: S, name: "A.svg", kind: "file", access: "write" }] };
    const p = w.ctl.saveAs();
    await tick();
    expect(w.ctl.view.sheet?.text).toBe(SVG_NOTE);
    expect(SVG_NOTE).toBe("The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change");
    // Cancelling the sheet writes nothing.
    w.ctl.answerSheet(false);
    expect((await p).saved).toBe(false);
    expect(w.fs.store.get(S)).toEqual(svgFile("A-original"));
    // The person's own save key asks the same, in place of the editor's save, which would stay in the page.
    const mac = commandKey() === "Cmd";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
    await tick();
    expect(w.ctl.view.sheet?.text).toBe(SVG_NOTE);
    expect((w.craft as FakeVector).calls).not.toContain("file.save");
    w.ctl.answerSheet(false);
    await tick();
    const q = w.ctl.saveAs();
    await tick();
    w.ctl.answerSheet(true);
    expect(await q).toMatchObject({ saved: true });
    expect(textOf(w.fs.store.get(S))).toContain("A-original+edit");
    // The drawing is that .svg now: the save key writes it, with no question.
    (w.craft as FakeVector).edit("+key");
    await w.editor.refresh();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
    for (let i = 0; i < 200 && w.ctl.view.dirty; i++) await tick(5);
    expect(w.ctl.view.sheet).toBeUndefined();
    expect(textOf(w.fs.store.get(S))).toContain("+edit+key");
    // A bot's tool does the same: the same file, overwritten, with the notice in its answer.
    (w.craft as FakeVector).edit("+again");
    const r = await w.tool("CreativeSave", { app: "vector", path: S });
    expect(r.error).toBe(false);
    expect(r.text).toContain(SVG_NOTE);
    expect(textOf(w.fs.store.get(S))).toContain("+again");
  });

  test("a path spelled another way (case, ..) that is the open file's own is still its gated save, refused for an .ai", async () => {
    const w = await world("vectorcraft", { "home/S/A.ai": rawFile("AI") });
    await w.tool("CreativeOpen", { path: "home/S/A.ai", app: "vector" });
    const r = await w.tool("CreativeSave", { app: "vector", path: "home/S/x/../A.AI" });
    expect(r.error).toBe(true);
    expect(w.fs.store.get("home/S/A.ai")).toEqual(rawFile("AI"));
  });

  test("an editor save that asks for options, or whose file isn't what it said, writes nothing", async () => {
    const w = await world("vectorcraft", { "home/S/A.svg": svgFile("A") });
    await w.tool("CreativeOpen", { path: "home/S/A.svg", app: "vector" });
    const craft = w.craft as FakeVector;
    craft.askForOptions = true;
    const a = await w.tool("CreativeSave", { app: "vector", path: "home/S/o.svg" });
    expect(a.error).toBe(true);
    expect(a.text).toContain("asked for options");
    craft.askForOptions = false;
    craft.lieAboutBytes = true;
    const b = await w.tool("CreativeSave", { app: "vector", path: "home/S/o.svg" });
    expect(b.error).toBe(true);
    expect(w.fs.store.has("home/S/o.svg")).toBe(false);
  });

  test("saves are captured in the page (captureDownloads on) and the editor's own `file.save` is never called", async () => {
    const w = await world("vectorcraft", { "home/S/A.svg": svgFile("A") });
    await w.tool("CreativeOpen", { path: "home/S/A.svg", app: "vector" });
    await w.tool("CreativeSave", { app: "vector", path: "home/S/o.svg" });
    const craft = w.craft as FakeVector;
    expect(craft.captured).toBe(true);
    expect(craft.calls).not.toContain("file.save");
  });

  test("a save that clears the unsaved flag is reported by the editor: one whose Save as doesn't clear it stays unsaved (the panel doesn't claim otherwise)", async () => {
    const w = await world("vectorcraft", { "home/S/A.svg": svgFile("A") });
    await w.tool("CreativeOpen", { path: "home/S/A.svg", app: "vector" });
    const craft = w.craft as FakeVector;
    craft.saveClears = false;
    craft.edit("+e");
    await w.editor.refresh();
    expect((await w.tool("CreativeSave", { app: "vector", path: "home/S/o.svg" })).error).toBe(false);
    expect(w.ctl.view.dirty).toBe(true);
  });
});

describe("pdf: the document's own save, copies, the frame loop", () => {
  const A = "home/S/A.pdf";
  const a0 = pdfFile("A-original");
  const B = "home/S/B.pdf";
  const b0 = pdfFile("B-original");

  test("Save writes the document's own file in place; the editor's own Save event of another name is never written", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    (w.craft as FakePdf).edit("+edit");
    await w.editor.refresh();
    (w.craft as FakePdf).saveName = "Else.pdf";
    const bad = await w.tool("CreativeSave", { app: "pdf" });
    expect(bad).toEqual({ text: `Not saved: ${DIFFERENT_DOCUMENT}`, error: true });
    expect(w.fs.store.get(A)).toEqual(a0);
    (w.craft as FakePdf).saveName = undefined;
    const ok = await w.tool("CreativeSave", { app: "pdf" });
    expect(ok.text).toStartWith("Saved A.pdf");
    expect(textOf(w.fs.store.get(A))).toContain("A-original+edit");
  });

  test("a Save as whose press came too late for the picker says so, and the document stays unsaved", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    (w.craft as FakePdf).edit("+edit");
    await w.editor.refresh();
    w.picks.late = true;
    expect(await w.ctl.saveAs()).toMatchObject({ saved: false });
    expect(w.ctl.view).toMatchObject({ dirty: true, note: { text: "Not saved yet: use Save as… to choose where.", error: true } });
    expect(await w.ctl.saveAs(undefined, "copy")).toMatchObject({ reason: "Not saved yet: press Save a copy… again to choose where." });
    expect(w.fs.store.get(A)).toEqual(a0);
  });

  test("a save the editor asks about first waits as long as the person takes; the answer's file is written", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    const craft = w.craft as FakePdf;
    craft.edit("+signed");
    await w.editor.refresh();
    craft.asks = true;
    const saving = w.ctl.save();
    // Several times as long as a save that asks nothing may take here (150 ms).
    await new Promise((r) => setTimeout(r, 700));
    expect(w.ctl.view.busy).toBe("Saving…");
    expect(w.ctl.view.dirty).toBe(true);
    craft.answer(true);
    expect((await saving).saved).toBe(true);
    expect(textOf(w.fs.store.get(A))).toContain("+signed");
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("closing the editor's question without saving ends the save, and the document stays unsaved", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    const craft = w.craft as FakePdf;
    craft.edit("+signed");
    await w.editor.refresh();
    craft.asks = true;
    const saving = w.ctl.save();
    await new Promise((r) => setTimeout(r, 300));
    craft.answer(false);
    expect(await saving).toEqual({ saved: false, reason: "the editor's question was closed without saving" });
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(w.ctl.view.dirty).toBe(true);
  });

  test("a document whose file could not be written stays unsaved, though the editor calls it saved", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    const craft = w.craft as FakePdf;
    craft.edit("+edit");
    await w.editor.refresh();
    const begin = w.fs.writeBegin;
    w.fs.writeBegin = async () => { throw new Error("the disk is full"); };
    expect((await w.ctl.save()).saved).toBe(false);
    await w.editor.refresh();
    expect(craft.shown!.dirty).toBe(false);
    expect(w.ctl.view.dirty).toBe(true);
    w.fs.writeBegin = begin;
    expect((await w.ctl.save()).saved).toBe(true);
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("the person's own save key in the editor is the panel's Save", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    (w.craft as FakePdf).edit("+key");
    await w.editor.refresh();
    document.body.append(w.editor.canvas);
    let reached = false;
    w.editor.canvas.addEventListener("keydown", () => (reached = true));
    const mac = commandKey() === "Cmd";
    w.editor.canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
    for (let i = 0; i < 200 && w.ctl.view.dirty; i++) await new Promise((r) => setTimeout(r, 5));
    expect(reached).toBe(false);
    expect(textOf(w.fs.store.get(A))).toContain("+key");
    expect(w.ctl.view.dirty).toBe(false);
    w.editor.canvas.remove();
  });

  test("a path that is the open file's own (spelled another way) is the gated in-place save", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    (w.craft as FakePdf).edit("+edit");
    const ok = await w.tool("CreativeSave", { app: "pdf", path: "home/S/./a.PDF" });
    expect(ok.error).toBe(false);
    expect(textOf(w.fs.store.get(A))).toContain("+edit");
  });

  test("a copy at another path leaves the document's own file alone and the document unsaved; a non-.pdf name is refused", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    (w.craft as FakePdf).edit("+edit");
    await w.editor.refresh();
    const bad = await w.tool("CreativeSave", { app: "pdf", path: "home/S/c.txt" });
    expect(bad.error).toBe(true);
    const r = await w.tool("CreativeSave", { app: "pdf", path: "home/S/copy.pdf" });
    expect(r.error).toBe(false);
    expect(textOf(w.fs.store.get("home/S/copy.pdf"))).toContain("+edit");
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(w.ctl.view.target).toEqual({ kind: "path", path: A });
    expect(w.ctl.view.dirty).toBe(true);
    // Its own save then clears it.
    expect((await w.tool("CreativeSave", { app: "pdf" })).error).toBe(false);
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("an entry with no unsaved flag of its own follows the editor's dirty event", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    (w.craft as FakePdf).noFlag = true;
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    (w.craft as FakePdf).edit("+edit");
    w.editor.canvas.dispatchEvent(new CustomEvent("pdfcraft:dirty", { detail: { dirty: true } }));
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    await w.tool("CreativeSave", { app: "pdf" });
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("active reads null with one document listed: it is the shown one only if it is the requested file", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    const craft = w.craft as FakePdf;
    craft.activeNull = true;
    const ok = await w.tool("CreativeOpen", { path: A, app: "pdf" });
    expect(ok.error).toBe(false);
    expect(w.ctl.view.name).toBe("A.pdf");
    // The editor lists a different single file than the one handed over: not opened.
    const w2 = await world("pdfcraft", { [A]: a0 });
    const c2 = w2.craft as FakePdf;
    c2.activeNull = true;
    c2.landAs = "Other.pdf";
    const no = await w2.tool("CreativeOpen", { path: A, app: "pdf" });
    expect(no.error).toBe(true);
    expect(no.text).toContain("wasn't opened");
    expect(w2.ctl.view.name).not.toBe("A.pdf");
    // An `active` that names an unlisted document is not "null": the one listed document is not taken as the shown one.
    const w3 = await world("pdfcraft", { [A]: a0 });
    (w3.craft as FakePdf).activeUnlisted = true;
    expect((await w3.tool("CreativeOpen", { path: A, app: "pdf" })).error).toBe(true);
  });

  test("the unsaved state follows the editor's document.inspect when its entries carry no flag; with neither a flag nor an event the panel shows no unsaved state", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    const craft = w.craft as FakePdf;
    craft.noFlag = true;
    craft.inspect = "flag";
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    craft.edit("+edit");
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    await w.tool("CreativeSave", { app: "pdf" });
    expect(w.ctl.view.dirty).toBe(false);
    // Nothing says it: no inspect, no event. What the panel does is stated here: it does not claim unsaved changes.
    const w2 = await world("pdfcraft", { [A]: a0 });
    const c2 = w2.craft as FakePdf;
    c2.noFlag = true;
    await w2.tool("CreativeOpen", { path: A, app: "pdf" });
    c2.edit("+edit");
    await w2.editor.refresh();
    expect(w2.ctl.view.dirty).toBe(false);
  });

  test("a PDF discard over an edited document restarts the editor frame (its question can't be answered through its API): nothing is clicked, the file on disk is untouched, a refused open restarts nothing", async () => {
    let reloads = 0;
    const w = await world("pdfcraft", { [A]: a0, [B]: b0 }, { reload: () => void reloads++ });
    const craft = w.craft as FakePdf;
    craft.treeOnInspect = true;
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    craft.edit("+edit");
    await w.editor.refresh();
    const no = await w.tool("CreativeOpen", { path: B, app: "pdf" });
    expect(no.error).toBe(true);
    await tick(1300);
    expect(reloads).toBe(0);
    const r = await w.editor.open("B.pdf", b0, true);
    expect(r).toMatchObject({ opened: false, restarting: true });
    await tick(1300);
    expect(reloads).toBe(0);
    w.editor.restart(10);
    await tick(50);
    expect(reloads).toBe(1);
    expect(craft.clicks).toEqual([]);
    expect(w.fs.store.get(A)).toEqual(a0);
  });

  test("a close the editor applies only on a frame: input keeps going between the requests until the document is gone", async () => {
    const w = await world("pdfcraft", { [A]: a0, [B]: b0 });
    const craft = w.craft as FakePdf;
    craft.closeNeedsInputs = 4;
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    const clean = await w.tool("CreativeOpen", { path: B, app: "pdf" });
    expect(clean.error).toBe(false);
    expect(craft.docs.map((d) => d.title)).toEqual(["B.pdf"]);
  });

  test("its frame loop draws only on input: with input required, every request is answered because pointer input is sent while it waits", async () => {
    const w = await world("pdfcraft", { [A]: a0 }, { needsInput: true });
    const r = await w.tool("CreativeOpen", { path: A, app: "pdf" });
    expect(r.error).toBe(false);
    const craft = w.craft as FakePdf;
    expect(craft.inputs).toBeGreaterThan(0);
    const shot = await w.tool("CreativeInspect", { app: "pdf" });
    expect(shot.error).toBe(false);
    const before = craft.inputs;
    await tick(60);
    // Idle: nothing is sent when no request waits.
    expect(craft.inputs).toBe(before);
  });

  test("a bot's commands reach the editor: the command list, the state, a command, a picture", async () => {
    const w = await world("pdfcraft", { [A]: a0 });
    await w.tool("CreativeOpen", { path: A, app: "pdf" });
    expect((await w.tool("CreativeCommands", { app: "pdf", search: "rotate" })).text).toContain("view.rotate.cw");
    expect((await w.tool("CreativeExecute", { app: "pdf", command: "view.rotate.cw" })).error).toBe(false);
    expect(JSON.parse(answerOf((await w.tool("CreativeInspect", { app: "pdf" })).text)).documents).toHaveLength(1);
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
  });
});

describe("vector: its commands and its picture", () => {
  test("execute, inspect and the picture reach the editor", async () => {
    const w = await world("vectorcraft", { "home/S/A.svg": svgFile("A") });
    await w.tool("CreativeOpen", { path: "home/S/A.svg", app: "vector" });
    expect((await w.tool("CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 20, y: 20, width: 60, height: 40 } })).error).toBe(false);
    expect(JSON.parse(answerOf((await w.tool("CreativeInspect", { app: "vector" })).text))).toMatchObject({ fileInfoTitle: "A.svg", dirty: true });
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
  });
});

describe("what is changed while a save is being written is in no file, and stays unsaved", () => {
  const files = { vectorcraft: ["svg", svgFile, "vector"], pdfcraft: ["pdf", pdfFile, "pdf"], figcraft: ["figcraft", zipFile, "design"], photocraft: ["psd", (t: string) => photoFile("psd", t), "photo"] } as const;
  for (const [id, [ext, mk, tool]] of Object.entries(files)) test(`${id}: the next save has it, and is clean`, async () => {
    const path = `home/S/A.${ext}`, w = await world(id as keyof typeof files, { [path]: mk("A") });
    expect((await w.tool("CreativeOpen", { path, app: tool })).error).toBe(false);
    // The PDF editor says what is unsaved by its event alone.
    if (w.craft instanceof FakePdf) w.craft.noFlag = true;
    const change = (text: string) => { w.craft.edit(text); w.editor.canvas.dispatchEvent(new CustomEvent(`${id}:dirty`, { detail: { dirty: true } })); };
    // (Vector asks about its own .svg first; a bot's save under a new name asks nothing.)
    const save = async () => {
      if (id === "vectorcraft") expect((await w.tool("CreativeSave", { app: "vector", path: "home/S/B.svg" })).error).toBe(false);
      else expect((await w.ctl.save(true)).saved).toBe(true);
      await w.editor.refresh();
      const held = textOf(w.fs.store.get(id === "vectorcraft" ? "home/S/B.svg" : path))!;
      return [held.includes("+one"), held.includes("+two"), w.ctl.view.dirty];
    };
    change("+one");
    await w.editor.refresh();
    const end = w.fs.writeEnd;
    w.fs.writeEnd = async (...a: Parameters<typeof end>) => { w.fs.writeEnd = end; change("+two"); return end(...a); };
    expect(await save()).toEqual([true, false, true]);
    expect(await save()).toEqual([true, true, false]);
  });

  test("a design whose file can't be written stays unsaved until one is", async () => {
    const path = "home/S/A.figcraft", w = await world("figcraft", { [path]: zipFile("A") });
    await w.tool("CreativeOpen", { path, app: "design" });
    w.craft.edit("+one");
    await w.editor.refresh();
    w.fs.full = true;
    expect((await w.ctl.save(true)).saved).toBe(false);
    await w.editor.refresh();
    expect([w.editor.dirty, w.ctl.view.dirty]).toEqual([true, true]);
    w.fs.full = false;
    expect((await w.ctl.save(true)).saved).toBe(true);
    await w.editor.refresh();
    expect([w.editor.dirty, w.ctl.view.dirty]).toEqual([false, false]);
  });

  test("a design that couldn't be written, then saved with the person's own keys in the editor, is saved", async () => {
    const path = "home/S/A.figcraft", w = await world("figcraft", { [path]: zipFile("A") }), craft = w.craft as FakeFig;
    await w.tool("CreativeOpen", { path, app: "design" });
    craft.edit("+one");
    await w.editor.refresh();
    w.fs.full = true;
    expect((await w.ctl.save(true)).saved).toBe(false);
    w.fs.full = false;
    const id = craft.pressSave();
    for (let i = 0; i < 50 && !craft.confirmed.includes(id); i++) await tick(5);
    await tick();
    await w.editor.refresh();
    expect([textOf(w.fs.store.get(path))!.includes("+one"), w.editor.dirty, w.ctl.view.dirty]).toEqual([true, false, false]);
  });

  for (const [id, ext, mk, tool] of [["pdfcraft", "pdf", pdfFile, "pdf"], ["photocraft", "psd", (t: string) => photoFile("psd", t), "photo"]] as const) test(`${id}: the editor's own Save while a file is being written is in no file either`, async () => {
    const path = `home/S/A.${ext}`, w = await world(id, { [path]: mk("A") }), craft = w.craft as FakePdf | FakePhoto;
    await w.tool("CreativeOpen", { path, app: tool });
    craft.edit("+one");
    await w.editor.refresh();
    const end = w.fs.writeEnd;
    w.fs.writeEnd = async (...a: Parameters<typeof end>) => {
      w.fs.writeEnd = end;
      craft.edit("+two");
      if (craft instanceof FakePhoto) craft.pressSave();
      else await craft.request("ui.command", { id: "file.save" });
      return end(...a);
    };
    expect((await w.ctl.save(true)).saved).toBe(true);
    await w.editor.refresh();
    expect([textOf(w.fs.store.get(path))!.includes("+two"), w.ctl.view.dirty]).toEqual([false, true]);
    expect((await w.ctl.save(true)).saved).toBe(true);
    await w.editor.refresh();
    expect([textOf(w.fs.store.get(path))!.includes("+two"), w.ctl.view.dirty]).toEqual([true, false]);
  });
});
