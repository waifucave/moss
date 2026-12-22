// The save guard: a Motion project that records footage is never saved in place. Its footage opens missing (the editor's browser build never
// relinks it), so a save over the file would write that loss back. The refusal is one plain sentence, the same to the person and to the bot, and
// only a copy at another path is written. Judged from the project's own item list, never from the flag the editor keeps on an item.
import { afterEach, describe, expect, test } from "bun:test";
import { blankProject, footageProject, motionWorld, projectFile } from "./motion-world";
import { live } from "./world";

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

/** The sentence the person and the bot are told, word for word. */
const SENTENCE = "This project records footage, and Motion can't relink footage, so it is never saved over its own file; use Save as to write a copy at another path.";
const settled = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};

describe("a project that records footage is never saved in place", () => {
  const files = () => ({ "home/S/work/Foot.ecproj": footageProject(), "home/S/work/Plain.ecproj": blankProject(1), "home/S/Clip.png": new Uint8Array([137, 80, 78, 71]) });

  test("MediaSave with no path, and to its own path, is refused with the sentence; the file on disk is byte-identical", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    const before = new Uint8Array(w.fs.store.get("home/S/work/Foot.ecproj")!);
    for (const args of [{}, { path: "home/S/work/Foot.ecproj" }, { path: "home/S/./work/FOOT.ecproj" }]) {
      const r = await w.tool("MediaSave", args);
      expect(r.error).toBe(true);
      expect(r.text).toBe(`Not saved: ${SENTENCE}`);
    }
    expect(w.fs.store.get("home/S/work/Foot.ecproj")).toEqual(before);
  });

  test("a Save as to another path is written, and the file it replaced nothing of is still as it was", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    const before = new Uint8Array(w.fs.store.get("home/S/work/Foot.ecproj")!);
    const r = await w.tool("MediaSave", { path: "home/S/work/Copy.ecproj" });
    expect(r.error).toBe(false);
    expect(r.text).toContain("Saved Copy.ecproj");
    expect(new TextDecoder().decode(w.fs.store.get("home/S/work/Copy.ecproj"))).toContain('"type": "Footage"');
    expect(w.fs.store.get("home/S/work/Foot.ecproj")).toEqual(before);
  });

  test("the footage is judged from the project's item list, not from the flag: an item the editor reports online is still footage", async () => {
    const w = await motionWorld({ ...files(), "home/S/work/Online.ecproj": projectFile([{ id: 1, name: "Comp 1", type: "Comp" }, { id: 2, name: "Clip.png", type: "Footage", path: "Clip.png", missing: false }]) });
    await w.tool("MediaOpen", { path: "home/S/work/Online.ecproj" });
    w.fake.items.find((i) => i.type === "Footage")!.missing = false;
    const r = await w.tool("MediaSave", {});
    expect(r.error).toBe(true);
    expect(r.text).toContain(SENTENCE);
  });

  test("footage brought into an open project by a bot's import makes the save refused too", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Plain.ecproj" });
    expect((await w.tool("MediaSave", {})).error).toBe(false);
    await w.tool("MediaOpen", { path: "home/S/Clip.png", app: "motion" });
    const before = new Uint8Array(w.fs.store.get("home/S/work/Plain.ecproj")!);
    const r = await w.tool("MediaSave", {});
    expect(r.error).toBe(true);
    expect(r.text).toContain(SENTENCE);
    expect(w.fs.store.get("home/S/work/Plain.ecproj")).toEqual(before);
  });

  test("a project with no footage is still saved in place", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Plain.ecproj" });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Second" } });
    const r = await w.tool("MediaSave", {});
    expect(r.error).toBe(false);
    expect(r.text).toBe("Saved Plain.ecproj to home/S/work/Plain.ecproj (Motion).");
    expect(new TextDecoder().decode(w.fs.store.get("home/S/work/Plain.ecproj"))).toContain("Second");
  });

  test("a refused save leaves unsaved work unsaved: the editor's own save to the browser doesn't make it look clean", async () => {
    const w = await motionWorld(files(), { clearsDirty: true });
    await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Second" } });
    await settled(() => w.ctl.view.dirty);
    expect(w.ctl.view.dirty).toBe(true);
    expect((await w.tool("MediaSave", {})).error).toBe(true);
    expect(w.fake.dirty).toBe(false);
    expect(w.ctl.view.dirty).toBe(true);
  });

  test("the person's Save press says the sentence in the panel and goes to Save as…, which writes the copy; no write over the original", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    const before = new Uint8Array(w.fs.store.get("home/S/work/Foot.ecproj")!);
    w.picks.save = { grants: [{ token: "grant-1", name: "Mine.ecproj", size: 0, writable: true }] } as never;
    const r = await w.ctl.save(true);
    expect(r).toMatchObject({ saved: true, name: "Mine.ecproj" });
    expect(w.fs.store.get("home/S/work/Foot.ecproj")).toEqual(before);
    expect(new TextDecoder().decode(w.fs.store.get("grant-1"))).toContain('"type": "Footage"');
    expect(w.ctl.view.note?.text).toBe("Saved as Mine.ecproj.");
  });

  test("a press the person cancels at the picker leaves the sentence in the panel and writes nothing", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    const before = new Uint8Array(w.fs.store.get("home/S/work/Foot.ecproj")!);
    const r = await w.ctl.save(true);
    expect(r.saved).toBe(false);
    expect(w.fs.store.get("home/S/work/Foot.ecproj")).toEqual(before);
    expect(w.ctl.view.note).toEqual({ text: SENTENCE, error: true });
  });
});
