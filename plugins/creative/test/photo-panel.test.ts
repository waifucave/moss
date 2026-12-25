// The Photo panel (PhotoCraft): a picture stays as it is and its first Save makes a .psd beside it, a .psd saves in place, a copy goes back
// into a picture format under another name, and only the person writes over the picture they opened. The real editor class,
// PanelController, Frames and tools over a fake page (world.ts).
import { afterEach, describe, expect, test } from "bun:test";
import { readForPanel } from "../host/files";
import { appById, LARGE, OPEN_MAX } from "../shared/apps";
import { live, photoFile, textOf, world, type FakePhoto, type World } from "./world";

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

const SEA = "home/S/Sea.png";
const PSD = "home/S/Work.psd";
const sea = photoFile("png", "sea");
const work = photoFile("psd", "work");
const start = (more: Record<string, Uint8Array> = {}) => world("photocraft", { [SEA]: sea, [PSD]: work, ...more });
const grant = (name: string) => ({ grants: [{ token: `grant:${name}`, name, kind: "file" as const, access: "write" as const }] });
const invert = async (w: World) => {
  expect((await w.tool("CreativeExecute", { app: "photo", command: "image.adjustments.invert" })).error).toBe(false);
  await w.editor.refresh();
  expect(w.ctl.view.dirty).toBe(true);
};

describe("a picture is kept as it is", () => {
  test("a bot opens it, changes it and saves: a .psd beside it, said once, and that is the document from then on", async () => {
    const w = await start();
    expect((await w.tool("CreativeOpen", { path: SEA })).text).toBe("Opened Sea.png in Photo. Sea.png stays as it is: a save with no path writes a .psd beside it.");
    await invert(w);
    const s = await w.tool("CreativeSave", { app: "photo" });
    expect(s).toEqual({ text: "Saved Sea.psd to home/S/Sea.psd. Sea.png stays as it is; the document is Sea.psd from now on.", error: false });
    expect(w.fs.store.get(SEA)).toEqual(sea);
    expect(textOf(w.fs.store.get("home/S/Sea.psd"))).toContain("inverted");
    expect(w.ctl.view).toMatchObject({ name: "Sea.psd", dirty: false, target: { kind: "path", path: "home/S/Sea.psd" }, note: { text: "Sea.png stays as it is; the work is saved beside it as Sea.psd." } });
    // The next one is that file's own.
    await invert(w);
    expect((await w.tool("CreativeSave", { app: "photo" })).text).toBe("Saved Sea.psd to home/S/Sea.psd.");
    expect(textOf(w.fs.store.get("home/S/Sea.psd"))).toContain("inverted inverted");
  });

  test("a file of that name already there is never written over: a bot is told, a person is asked where", async () => {
    const there = photoFile("psd", "somebody's");
    const w = await start({ "home/S/Sea.psd": there });
    await w.tool("CreativeOpen", { path: SEA });
    await invert(w);
    const s = await w.tool("CreativeSave", { app: "photo" });
    expect(s.error).toBe(true);
    expect(s.text).toContain("Sea.psd is already there");
    w.picks.save = grant("Sea 2.psd");
    expect(await w.ctl.save()).toMatchObject({ saved: true, name: "Sea 2.psd" });
    expect(w.fs.store.get("home/S/Sea.psd")).toEqual(there);
    expect(textOf(w.fs.store.get("grant:Sea 2.psd"))).toContain("inverted");
  });

  test("a bot never writes over the picture that was opened, before or after the .psd is there; a copy under another name it may", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: SEA });
    await invert(w);
    const over = async () => {
      const r = await w.tool("CreativeSave", { app: "photo", path: SEA });
      expect(r.error).toBe(true);
      expect(r.text).toContain("stays as it is");
      expect(w.fs.store.get(SEA)).toEqual(sea);
    };
    await over();
    await w.tool("CreativeSave", { app: "photo" });
    await over();
    await invert(w);
    const c = await w.tool("CreativeSave", { app: "photo", path: "home/S/Sea small.jpg" });
    expect(c.error).toBe(false);
    expect(c.text).toContain("The open document keeps its own file.");
    expect(w.fs.store.get("home/S/Sea small.jpg")!.slice(0, 3)).toEqual(Uint8Array.from([0xff, 0xd8, 0xff]));
    // The copy isn't the document's own file: it is still unsaved, and its next Save goes to the .psd.
    expect(w.ctl.view).toMatchObject({ name: "Sea.psd", dirty: true });
    expect((await w.tool("CreativeSave", { app: "photo" })).text).toBe("Saved Sea.psd to home/S/Sea.psd.");
  });

  test("the person may put a copy back over the picture: they pick its name", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: SEA });
    await invert(w);
    w.picks.save = grant("Sea.png");
    expect(await w.ctl.saveAs("Sea.png", "export")).toMatchObject({ saved: true, name: "Sea.png" });
    expect(textOf(w.fs.store.get("grant:Sea.png"))).toContain("inverted");
    expect(w.ctl.view).toMatchObject({ name: "Sea.png", dirty: true, note: { text: "Exported Sea.png." } });
  });
});

describe("a .psd", () => {
  test("is saved in place", async () => {
    const w = await start();
    expect((await w.tool("CreativeOpen", { path: PSD })).text).toBe("Opened Work.psd in Photo.");
    await invert(w);
    expect((await w.tool("CreativeSave", { app: "photo" })).text).toBe("Saved Work.psd to home/S/Work.psd.");
    expect(textOf(w.fs.store.get(PSD))).toContain("inverted");
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("a save made inside the editor is in no file: the document stays unsaved until the panel writes it", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: PSD });
    await invert(w);
    (w.craft as FakePhoto).pressSave();
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.fs.store.get(PSD)).toEqual(work);
    await w.ctl.save();
    expect(w.ctl.view.dirty).toBe(false);
    expect(textOf(w.fs.store.get(PSD))).toContain("inverted");
  });

  test("an editor that gives no file writes nothing and leaves it unsaved", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: PSD });
    await invert(w);
    (w.craft as FakePhoto).silent = true;
    const s = await w.tool("CreativeSave", { app: "photo" });
    expect(s.error).toBe(true);
    expect(s.text).toStartWith("Not saved: ");
    expect(w.fs.store.get(PSD)).toEqual(work);
    expect(w.ctl.view.dirty).toBe(true);
  });

  test("another file isn't opened over unsaved work", async () => {
    const w = await start();
    await w.tool("CreativeOpen", { path: PSD });
    await invert(w);
    const o = await w.tool("CreativeOpen", { path: SEA });
    expect(o.error).toBe(true);
    expect(o.text).toContain("has unsaved changes");
    expect(w.ctl.view.name).toBe("Work.psd");
  });
});

describe("a large file", () => {
  // The panel's own calls are paced, so these files are small and only counted as large.
  const large = () => world("photocraft", { [SEA]: sea, [PSD]: work }, { largeBytes: 8 });

  test("is written by the panel itself, whole, and never over a file that is there", async () => {
    const w = await large();
    await w.tool("CreativeOpen", { path: SEA });
    await invert(w);
    expect((await w.tool("CreativeSave", { app: "photo" })).text).toBe("Saved Sea.psd to home/S/Sea.psd. Sea.png stays as it is; the document is Sea.psd from now on.");
    expect(textOf(w.fs.store.get("home/S/Sea.psd"))).toContain("inverted");
    expect([...w.fs.store.keys()].sort()).toEqual([SEA, "home/S/Sea.psd", PSD].sort());
    await invert(w);
    expect(await w.ctl.save()).toMatchObject({ saved: true, name: "Sea.psd" });
    expect(textOf(w.fs.store.get("home/S/Sea.psd"))).toContain("inverted inverted");
  });

  test("the panel says that it is saving before the editor makes the file, which holds the page", async () => {
    // One after the other: two panels at once would share the page.
    for (const [make, held] of [[large, true], [start, undefined]] as const) {
      const w = await make();
      await w.tool("CreativeOpen", { path: PSD });
      await invert(w);
      const save = w.editor.save.bind(w.editor);
      let seen: unknown;
      w.editor.save = (format) => { seen = [w.ctl.view.busy, w.ctl.view.held]; return save(format); };
      expect((await w.ctl.save())).toMatchObject({ saved: true });
      expect(seen).toEqual(["Saving…", held]);
      expect([w.ctl.view.busy, w.ctl.view.held]).toEqual([undefined, undefined]);
    }
  });

  test("a write MOSS refuses leaves the old file and the unsaved work", async () => {
    const w = await large();
    await w.tool("CreativeOpen", { path: PSD });
    await invert(w);
    w.fs.full = true;
    const r = await w.tool("CreativeSave", { app: "photo" });
    expect(r).toEqual({ text: "Not saved: the disk is full", error: true });
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.fs.store.get(PSD)).toEqual(work);
  });

  test("the panel reads it by its path, or gets its bytes where it can't; past the editor's limit it is refused in words", async () => {
    const photo = appById("photocraft")!, vector = appById("vectorcraft")!;
    const asked: unknown[] = [];
    const sized = (size: number) => ({ ...{} as Parameters<typeof readForPanel>[0], readBytes: async (_: string, o?: unknown) => { asked.push(o); return new Uint8Array(1); }, stat: async (path: string) => ({ path, type: "file", size, modifiedAt: 0, executable: false }) as never });
    expect(await readForPanel(sized(OPEN_MAX + 1), PSD, photo)).toEqual({ read: expect.any(Function) });
    expect(await readForPanel(sized(LARGE), "home/S/A.svg", vector)).toEqual({ read: expect.any(Function) });
    // Whoever asked read a byte of it: a file they may not read is refused to them, large or not.
    expect(asked).toEqual([{ offset: 0, length: 1 }, { offset: 0, length: 1 }]);
    const closed = { ...sized(LARGE), readBytes: async () => { throw new Error("home/S/Work.psd: not yours to read"); } };
    expect(readForPanel(closed, PSD, photo)).rejects.toThrow("not yours to read");
    expect(readForPanel(sized(photo.openMax! + 1), PSD, photo)).rejects.toThrow("Photo opens files of up to 512.0 MB");
    expect(readForPanel(sized(OPEN_MAX + 1), "home/S/A.svg", vector)).rejects.toThrow("Vector opens files of up to 127.9 MB");
    const w = await large();
    expect(await w.frames.open(photo, { name: "Work.psd", path: PSD })).toMatchObject({ delivered: true });
    expect(w.ctl.view).toMatchObject({ name: "Work.psd", dirty: false, target: { kind: "path", path: PSD } });
    expect(await w.frames.open(photo, { name: "Gone.psd", path: "home/S/Gone.psd" })).toMatchObject({ delivered: false, failed: expect.stringContaining("isn't there any more") });
    expect(w.ctl.view.name).toBe("Work.psd");
    expect(await w.frames.open(photo, { name: "Sent.psd", path: "home/S/Sent.psd", read: async () => work })).toMatchObject({ delivered: true });
    expect(w.ctl.view.name).toBe("Sent.psd");
  });
});
