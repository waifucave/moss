// The Design panel (FigCraft): a .figcraft opens and saves in place, a .fig is opened as a copy and never saved in place, a
// REST .json opens read-only, exports go under another name, and the person's own Ctrl/Cmd+S (the editor's managed save) is
// written through MOSS and confirmed. The real editor class, PanelController, Frames and tools over a fake page API (world.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { commandKey, editorTheme, shortcut } from "../../../vendor/craft/host-theme";
import { FigEditor } from "../client/editor";
import { appById } from "../shared/apps";
import { FIG_COPY, JSON_READ_ONLY } from "../shared/apps";
import { live, rawFile, textOf, world, zipFile, type FakeFig, type World } from "./world";

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, ok: () => boolean, ms = 2_000) => {
  for (let i = 0; i < ms / 10 && !ok(); i++) await tick(10);
  if (!ok()) throw new Error(`never: ${what}`);
};
const grant = (name: string) => ({ grants: [{ token: `grant:${name}`, name, kind: "file" as const, access: "write" as const }] });

const A = "home/S/A.figcraft";
const B = "home/S/B.figcraft";
const D = "home/S/D.fig";
const R = "home/S/R.json";
const a0 = zipFile("A-original");
const b0 = zipFile("B-original");
const d0 = zipFile("D-original");
const r0 = rawFile('{"name":"R"}');
const fig = (w: World) => w.craft as FakeFig;
const start = () => world("figcraft", { [A]: a0, [B]: b0, [D]: d0, [R]: r0 });

describe("design: a .figcraft opens and saves in place", () => {
  test("a bot opens it, adds a shape, saves it in place, and it re-opens holding the shape", async () => {
    const w = await start();
    const o = await w.tool("CreativeOpen", { path: A, app: "design" });
    expect(o.error).toBe(false);
    expect(o.text).toBe("Opened A.figcraft in Design.");
    expect(w.ctl.view).toMatchObject({ name: "A.figcraft", target: { kind: "path", path: A } });
    expect((await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 7 } })).error).toBe(false);
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    const s = await w.tool("CreativeSave", { app: "design" });
    expect(s.error).toBe(false);
    expect(s.text).toStartWith("Saved A.figcraft");
    expect(w.fs.store.get(A)).not.toEqual(a0);
    expect(textOf(w.fs.store.get(A))).toContain('<rect x="7"/>');
    expect(w.ctl.view.dirty).toBe(false);
    // The editor's own file commands were never the way: only the data route.
    expect(fig(w).calls).not.toContain("file.save");
    const again = await w.tool("CreativeOpen", { path: A, app: "design" });
    expect(again.error).toBe(false);
    expect(w.craft.shown?.content).toContain('<rect x="7"/>');
  });

  test("the file's own path, spelled another way, is the same in-place save", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 1 } });
    const s = await w.tool("CreativeSave", { app: "design", path: "home/s/../S/a.FIGCRAFT" });
    expect(s.error).toBe(false);
    expect(textOf(w.fs.store.get(A))).toContain('<rect x="1"/>');
  });

  test("a file the editor doesn't open from its host message is opened with its own openFile, and the open is still the editor's word", async () => {
    const w = await start();
    fig(w).viaEvent = false;
    const o = await w.tool("CreativeOpen", { path: A, app: "design" });
    expect(o.error).toBe(false);
    expect(fig(w).calls).toContain("openFile A.figcraft");
    expect((w.editor as { openRoute?: string }).openRoute).toBe("openFile");
    expect(w.ctl.view).toMatchObject({ name: "A.figcraft", target: { kind: "path", path: A } });
  });

  test("a host message that lands after the editor's wait is not followed by an openFile: one document, not two", async () => {
    const w = await world("figcraft", { [A]: a0 }, { eventMs: 0 });
    fig(w).landOnNextList = true;
    const o = await w.tool("CreativeOpen", { path: A, app: "design" });
    expect(o.error).toBe(false);
    expect(fig(w).calls.filter((c) => c.startsWith("openFile"))).toEqual([]);
    expect(w.craft.docs.length).toBe(1);
    expect(w.ctl.view).toMatchObject({ name: "A.figcraft", target: { kind: "path", path: A } });
  });

  test("a file the editor opens from its host message is not opened twice", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    expect(fig(w).calls.filter((c) => c.startsWith("openFile"))).toEqual([]);
    expect((w.editor as { openRoute?: string }).openRoute).toBe("event");
    expect(w.craft.docs.length).toBe(1);
  });

  test("an editor that gives no document id is told from its names", async () => {
    const w = await start();
    fig(w).noId = true;
    expect((await w.tool("CreativeOpen", { path: A, app: "design" })).error).toBe(false);
    expect((await w.tool("CreativeSave", { app: "design" })).error).toBe(false);
  });
});

describe("design: a .fig is opened as a copy, never saved in place", () => {
  test("opening says so, and a save to its own path or none is refused with the exact sentence; the file is byte-identical", async () => {
    const w = await start();
    const o = await w.tool("CreativeOpen", { path: D, app: "design" });
    expect(o.error).toBe(false);
    expect(o.text).toContain("A .fig is opened as a copy; save as .figcraft, or export a .fig under another name.");
    // The editor names it by what the file holds, not by its file name: the panel names it by the file.
    expect(w.craft.docs.map((d) => d.title)).toEqual(["Untitled"]);
    expect(w.ctl.view).toMatchObject({ name: "D.fig", target: { kind: "path", path: D } });
    expect(FIG_COPY).toBe("a .fig is opened as a copy; save as .figcraft, or export a .fig under another name");
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 3 } });
    for (const args of [{ app: "design" }, { app: "design", path: D }, { app: "design", path: "home/s/d.FIG" }]) {
      const r = await w.tool("CreativeSave", args);
      expect(r.error).toBe(true);
      expect(r.text).toBe(FIG_COPY);
    }
    expect(w.fs.store.get(D)).toEqual(d0);
  });

  test("a Save as .figcraft beside it is written and becomes the document's file; a later save writes there, the .fig stays", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: D, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 4 } });
    const out = "home/S/D.figcraft";
    const s = await w.tool("CreativeSave", { app: "design", path: out });
    expect(s.error).toBe(false);
    expect(s.text).toContain("The document's Save now writes there.");
    expect(textOf(w.fs.store.get(out))).toContain('<rect x="4"/>');
    expect(w.fs.store.get(D)).toEqual(d0);
    expect(w.ctl.state().target).toBe(out);
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 5 } });
    const again = await w.tool("CreativeSave", { app: "design" });
    expect(again.error).toBe(false);
    expect(textOf(w.fs.store.get(out))).toContain('<rect x="5"/>');
    expect(w.fs.store.get(D)).toEqual(d0);
  });

  test("a .fig export under another name is written and is never the document's file; an export keeps the document unsaved", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 9 } });
    for (const [name, first] of [["copy.fig", 0x50], ["pic.png", 0x89], ["shape.svg", 0x3c], ["doc.pdf", 0x25]] as const) {
      const p = `home/S/${name}`;
      const r = await w.tool("CreativeSave", { app: "design", path: p });
      expect(r.error).toBe(false);
      expect(r.text).toContain("The open document keeps its own file.");
      expect(w.fs.store.get(p)![0]).toBe(first);
    }
    expect(w.ctl.state().target).toBe(A);
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.fs.store.get(A)).toEqual(a0);
    // Only the exports the editor lists, and never a name it doesn't write.
    const no = await w.tool("CreativeSave", { app: "design", path: "home/S/x.bmp" });
    expect(no.error).toBe(true);
    expect(no.text).toContain(".figcraft, .fig, .png, .jpg, .webp, .svg or .pdf");
  });
});

describe("design: a REST .json opens read-only", () => {
  test("it opens, a save to its own path is refused, and its Save as goes to .figcraft", async () => {
    const w = await start();
    const o = await w.tool("CreativeOpen", { path: R, app: "design" });
    expect(o.error).toBe(false);
    expect(o.text).toContain("A .json is opened read-only; save as .figcraft.");
    const r = await w.tool("CreativeSave", { app: "design", path: R });
    expect(r.text).toBe(JSON_READ_ONLY);
    expect(r.error).toBe(true);
    expect(w.fs.store.get(R)).toEqual(r0);
    const ok = await w.tool("CreativeSave", { app: "design", path: "home/S/R.figcraft" });
    expect(ok.error).toBe(false);
    expect(w.fs.store.get("home/S/R.figcraft")![0]).toBe(0x50);
  });
});

describe("design: the person's Save in the editor (managed)", () => {
  test("Ctrl/Cmd+S on the open .figcraft writes the file through MOSS, then the editor is told it is stored and the panel is clean", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 2 } });
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    const id = fig(w).pressSave();
    await until("the save confirmed", () => fig(w).confirmed.includes(id));
    expect(textOf(w.fs.store.get(A))).toContain('<rect x="2"/>');
    await until("the panel clean", () => !w.ctl.view.dirty);
    expect(w.ctl.view.note?.text).toBe(`Saved to ${A}.`);
  });

  test("a first Save of the file it was handed, which the editor calls a Save as under the same name, is that file's own save", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 11 } });
    const id = fig(w).pressSave({ name: "A.figcraft", saveAs: true });
    await until("the save confirmed", () => fig(w).confirmed.includes(id));
    expect(textOf(w.fs.store.get(A))).toContain('<rect x="11"/>');
    expect(w.ctl.state().target).toBe(A);
  });

  test("the save key with Shift always asks for the place, under the document's own name too; without Shift it stays the editor's", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 13 } });
    await w.editor.refresh();
    let reached = 0;
    document.body.append(w.editor.canvas);
    w.editor.canvas.addEventListener("keydown", () => reached++);
    const mac = commandKey() === "Cmd";
    const press = (shiftKey: boolean) => w.editor.canvas.dispatchEvent(new KeyboardEvent("keydown", { key: shiftKey ? "S" : "s", shiftKey, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
    press(false);
    expect(reached).toBe(1);
    // The picker cancelled: nothing is written, and the document stays unsaved.
    press(true);
    await tick(150);
    expect(reached).toBe(1);
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(w.ctl.view.dirty).toBe(true);
    w.picks.save = grant("A.figcraft") as never;
    press(true);
    await until("the file at the place picked", () => w.fs.store.has("grant:A.figcraft"));
    expect(textOf(w.fs.store.get("grant:A.figcraft"))).toContain('<rect x="13"/>');
    expect(w.fs.store.get(A)).toEqual(a0);
    w.editor.canvas.remove();
  });

  test("a Save as the person names in the editor is never written over an existing file unasked: it goes through the picker, which asks", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 12 } });
    // B.figcraft already exists beside A: with no pick nothing is written and nothing is confirmed.
    const id = fig(w).pressSave({ name: "B.figcraft", saveAs: true });
    await tick(150);
    expect(fig(w).confirmed).not.toContain(id);
    expect(w.fs.store.get(B)).toEqual(b0);
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(w.ctl.view.note?.text).toStartWith("Not saved:");
    // With the person's pick it is written there, the file beside it untouched, and it becomes the document's file.
    w.picks.save = grant("Other.figcraft") as never;
    const id2 = fig(w).pressSave({ name: "B.figcraft", saveAs: true });
    await until("the save confirmed", () => fig(w).confirmed.includes(id2));
    expect(textOf(w.fs.store.get("grant:Other.figcraft"))).toContain('<rect x="12"/>');
    expect(w.fs.store.get(B)).toEqual(b0);
    expect(w.ctl.view.name).toBe("Other.figcraft");
  });

  test("a document opened from a .fig is saved where the person picks, never under the name the editor gives it", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: D, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 6 } });
    w.picks.save = grant("Mine.figcraft") as never;
    const id = fig(w).pressSave({ name: "Untitled.figcraft", saveAs: true });
    await until("the save confirmed", () => fig(w).confirmed.includes(id));
    expect(textOf(w.fs.store.get("grant:Mine.figcraft"))).toContain('<rect x="6"/>');
    expect(w.fs.store.get("home/S/Untitled.figcraft")).toBeUndefined();
    expect(w.fs.store.get(D)).toEqual(d0);
    // With no pick, nothing is written and nothing is confirmed.
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 7 } });
    w.picks.save = undefined;
    const id2 = fig(w).pressSave({ name: "Untitled.figcraft", saveAs: true });
    await tick(150);
    expect(fig(w).confirmed).not.toContain(id2);
    expect(w.fs.store.get("home/S/Untitled.figcraft")).toBeUndefined();
  });

  test("a file that can't be written is never confirmed: the document stays unsaved and the panel says why", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 2 } });
    const id = fig(w).pressSave({ name: "A.png", saveAs: true });
    await tick(150);
    expect(fig(w).confirmed).not.toContain(id);
    expect(w.ctl.view.note).toMatchObject({ error: true });
    expect(w.ctl.view.note?.text).toStartWith("Not saved:");
    expect(w.fs.store.get(A)).toEqual(a0);
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
  });

  test("a copy or an export the editor hands over by itself (no id) is never written", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    fig(w).emitExport("A.figcraft");
    await tick(100);
    expect(w.fs.store.get(A)).toEqual(a0);
    expect(fig(w).confirmed).toEqual([]);
  });

  test("the panel's own requests for a file don't count as the person's save", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 8 } });
    const before = fig(w).confirmed.length;
    await w.tool("CreativeSave", { app: "design" });
    expect(fig(w).confirmed.length).toBe(before);
  });
});

describe("design: the panel's own Save, Save as… and Export…", () => {
  test("Save of a document opened from a .fig says the sentence and goes to a Save as .figcraft", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: D, app: "design" });
    w.picks.save = grant("D.figcraft") as never;
    const r = await w.ctl.save();
    expect(r).toMatchObject({ saved: true, name: "D.figcraft" });
    expect(w.fs.store.get(D)).toEqual(d0);
    expect(w.ctl.view.name).toBe("D.figcraft");
  });

  test("Save as… takes .figcraft only; Export… takes the exports, and never the document's own file name", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: D, app: "design" });
    w.picks.save = grant("pic.png") as never;
    const no = await w.ctl.saveAs();
    expect(no).toMatchObject({ saved: false });
    w.picks.save = grant("D.fig") as never;
    const same = await w.ctl.saveAs(undefined, "export");
    expect(same).toEqual({ saved: false, reason: FIG_COPY });
    expect(w.fs.store.get("grant:D.fig")).toBeUndefined();
    w.picks.save = grant("pic.png") as never;
    const ok = await w.ctl.saveAs(undefined, "export");
    expect(ok).toMatchObject({ saved: true, name: "pic.png" });
    expect(w.ctl.view.name).toBe("D.fig");
  });
});

describe("design: opening over unsaved work", () => {
  test("refused with the Vector rule's words, then opened with discard: the editor restarts and B opens, A's file is untouched", async () => {
    let w: World | undefined;
    w = await world("figcraft", { [A]: a0, [B]: b0 }, { reload: () => { w!.craft.docs.splice(0); void w!.editor.refresh(); } });
    await w.tool("CreativeOpen", { path: A, app: "design" });
    await w.tool("CreativeExecute", { app: "design", command: "shape.rectangle", params: { x: 3 } });
    await w.editor.refresh();
    const refused = await w.tool("CreativeOpen", { path: B, app: "design" });
    expect(refused.error).toBe(true);
    expect(refused.text).toBe("A.figcraft has unsaved changes. Save it first, or pass discard: true");
    expect(w.craft.docs.map((d) => d.title)).toEqual(["A"]);
    const done = await w.tool("CreativeOpen", { path: B, app: "design", discard: true });
    expect(done.error).toBe(false);
    expect(w.craft.docs.map((d) => d.title)).toEqual(["B"]);
    expect(w.ctl.view).toMatchObject({ name: "B.figcraft", target: { kind: "path", path: B } });
    expect(w.fs.store.get(A)).toEqual(a0);
  });

  test("a clean document is closed and the next opens in its place", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: A, app: "design" });
    const r = await w.tool("CreativeOpen", { path: B, app: "design" });
    expect(r.error).toBe(false);
    expect(w.craft.docs.map((d) => d.title)).toEqual(["B"]);
  });
});

test("a shortcut reads as the system's own menus write it", () => {
  expect(shortcut("S", false, { platform: "MacIntel" })).toBe("⌘S");
  expect(shortcut("Z", true, { platform: "MacIntel" })).toBe("⇧⌘Z");
  expect(shortcut("Z", true, { platform: "Win32" })).toBe("Ctrl+Shift+Z");
});

test("Design asks for the embedded canvas and sends the latest appearance at ready and on every switch", async () => {
  expect(commandKey({ platform: "MacIntel" })).toBe("Cmd");
  expect(commandKey({ userAgentData: { platform: "macOS" } })).toBe("Cmd");
  for (const platform of ["Win32", "Linux x86_64"]) expect(commandKey({ platform })).toBe("Ctrl");
  const ed = new FigEditor(appById("figcraft")!, document, { watchMs: 0, startMs: 500 });
  const canvas = ed.canvas;
  expect(canvas.dataset.chrome).toBe("none");
  expect(canvas.dataset.save).toBe("managed");
  expect(canvas.dataset.commandKey).toBe(commandKey());
  const received: unknown[] = [];
  canvas.addEventListener("figcraft:theme", (e) => received.push((e as CustomEvent).detail));
  const light = editorTheme({ appearance: "light" });
  const dark = editorTheme({ appearance: "dark" });
  ed.setTheme(light);
  ed.setTheme(dark);
  expect(received).toEqual([]);
  const win = globalThis as Record<string, unknown>;
  const old = win.figcraft;
  try {
    await ed.start("http://localhost/", async () => ({ default: async () => {
      win.figcraft = { request() {}, execute() {}, docInspect() {} };
      canvas.dispatchEvent(new Event("figcraft:ready"));
    } }));
    expect(ed.status).toBe("ready");
    ed.setTheme(light);
    expect(received).toEqual([dark, light].map(({ appearance, theme }) => ({ appearance, theme: JSON.stringify(theme) })));
    expect(canvas.dataset.mossAppearance).toBe("light");
  } finally {
    if (old === undefined) delete win.figcraft;
    else win.figcraft = old;
  }
});
