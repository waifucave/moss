// The Motion panel and the host half together, with a fake EffectCraft: the start with no ready event, a project opened and saved in place,
// the unsaved-work refusal and the discard, the renders written through MOSS's files (GIF and WebM; MP4 refused in words; a render that
// fails says the editor's own reason), footage that opens missing, and the page hooks that keep a render from ever being downloaded.
import { afterEach, describe, expect, test } from "bun:test";
import { commandKey, editorTheme } from "../../../vendor/craft/host-theme";
import { PanelController } from "../client/controller";
import { EffectEditor } from "../client/effect-editor";
import { pageHooks } from "../client/page-hooks";
import { appById } from "../shared/apps";
import { blankProject, footageProject, GIF, motionWorld, WEBM } from "./motion-world";
import { live } from "./world";

/** What MediaInspect answers after its first line, which names the project. */
const told = (text: string) => JSON.parse(text.replace(/^In [^\n]* \(the (?:Video|Motion) panel\):\n/, ""));

afterEach(() => {
  for (const c of live.splice(0)) c.dispose();
});

const dec = (b: Uint8Array | undefined) => (b === undefined ? "" : new TextDecoder().decode(b));
const settled = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};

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

describe("the panel's first state and the start", () => {
  test("a panel starts by looking for its editor; a copy of MOSS without one says so, and downloads nothing", async () => {
    const app = appById("effectcraft")!;
    const ctl = new PanelController({ api: { downloads: {}, host: { on: () => () => undefined }, streams: {} } as never, app, editor: new EffectEditor(app) });
    expect(ctl.view.fetched).toBe("checking");
    ctl.dispose();
    const none = new PanelController({ api: { downloads: { status: () => { throw new Error("no download is asked for"); } }, host: { call: async () => { throw new Error("no host"); }, on: () => () => undefined }, streams: {} } as never, app, editor: new EffectEditor(app), bundle: async () => undefined });
    await none.init();
    expect([none.view.fetched, none.state().fetched]).toEqual(["unbundled", "failed"]);
    none.dispose();
  });

  test("the editor has no ready event: it is ready once start() settles and an inspect is answered; the blank-project flag is on the document", async () => {
    const w = await motionWorld({});
    expect(w.editor.status).toBe("ready");
    expect(w.fake.starts).toBe(1);
    expect(w.editor.restored).toBe(false);
    expect(w.frames.list("effectcraft")[0]!.state!.ready).toBe(true);
  });

  test("the editor's own blank-project flag (?empty) is added to the document's query before it starts, so no earlier session is restored", async () => {
    const app = appById("effectcraft")!;
    const fake = new (await import("./motion-world")).FakeEffect();
    const urls: string[] = [];
    const win: Record<string, unknown> = { location: { href: "moss-plugin://media/index.html?x=1#h" }, history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => void urls.push(url) } };
    const ed = new EffectEditor(app, document, { startMs: 1000, pollMs: 5, compile: async () => ({}), win });
    await ed.start("http://localhost/x/", async () => fake.glue() as never);
    expect(ed.status).toBe("ready");
    expect(urls).toEqual(["/index.html?x=1&empty=#h"]);
  });

  test("an editor that starts but never answers an inspect is failed, with the reason, not ready", async () => {
    const app = appById("effectcraft")!;
    const fake = new (await import("./motion-world")).FakeEffect();
    fake.inspectAfter = 1000;
    const ed = new EffectEditor(app, document, { startMs: 300, pollMs: 5, compile: async () => ({}) });
    await ed.start("http://localhost/x/", async () => fake.glue() as never);
    expect(ed.status).toBe("failed");
    expect(ed.error).toContain("didn't start in");
  });
});

describe("a project with no footage", () => {
  const files = () => ({ "home/S/work/Intro.ecproj": blankProject(1), "home/S/work/Other.ecproj": blankProject(2) });

  test("opens from a path, is not unsaved, and MediaInspect says what it holds in a short answer", async () => {
    const w = await motionWorld(files());
    const r = await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    expect(r.text).toBe("Opened Intro.ecproj in Motion.");
    expect(w.ctl.view.dirty).toBe(false);
    expect(w.ctl.view.name).toBe("Intro.ecproj");
    const info = told((await w.tool("MediaInspect", {})).text);
    expect(info.project).toMatchObject({ path: "/Intro.ecproj", dirty: false, items: 1, byType: { Composition: 1 } });
    expect(JSON.stringify(info).length).toBeLessThan(600);
  });

  test("saved with no change in place: the file is written, still the same project (its items), and says Motion", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    const s = await w.tool("MediaSave", {});
    expect(s.text).toBe("Saved Intro.ecproj to home/S/work/Intro.ecproj (Motion).");
    const before = JSON.parse(dec(files()["home/S/work/Intro.ecproj"])) as { items: unknown };
    const after = JSON.parse(dec(w.fs.store.get("home/S/work/Intro.ecproj"))) as { items: unknown };
    expect(after.items).toEqual(before.items);
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("a bot's edit marks the project unsaved; MediaSave in place changes the file and clears it", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    const before = w.fs.store.get("home/S/work/Intro.ecproj")!;
    expect((await w.tool("MediaExecute", { command: "comp.new", params: { name: "Second" } })).error).toBe(false);
    await settled(() => w.ctl.view.dirty);
    expect(w.ctl.view.dirty).toBe(true);
    expect((await w.tool("MediaSave", {})).text).toContain("Saved Intro.ecproj");
    const saved = w.fs.store.get("home/S/work/Intro.ecproj")!;
    expect(dec(saved)).not.toBe(dec(before));
    expect(dec(saved)).toContain("Second");
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("the person's save key is the panel's Save; a project that only the editor saved stays unsaved", async () => {
    const path = "home/S/work/Intro.ecproj";
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Keyed" } });
    await settled(() => w.ctl.view.dirty);
    expect(pressSave(w.editor.canvas).reached).toBe(false);
    await settled(() => !w.ctl.view.dirty && w.ctl.view.busy === undefined);
    expect(w.ctl.view.dirty).toBe(false);
    expect(dec(w.fs.store.get(path))).toContain("Keyed");
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Third" } });
    await settled(() => w.ctl.view.dirty);
    await w.tool("MediaExecute", { command: "file.save", params: {} });
    await w.editor.refresh();
    expect(w.ctl.view.dirty).toBe(true);
    expect(dec(w.fs.store.get(path))).not.toContain("Third");
  });

  test("what is changed while a save is being written is in no file, and stays unsaved; the next save has it", async () => {
    const path = "home/S/work/Intro.ecproj";
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path });
    const add = (name: string) => w.editor.execute("comp.new", { name });
    await add("Keyed");
    await w.editor.refresh();
    const end = w.fs.writeEnd;
    w.fs.writeEnd = async (...a: Parameters<typeof end>) => { w.fs.writeEnd = end; await add("Third"); return end(...a); };
    expect((await w.ctl.save(true)).saved).toBe(true);
    expect([dec(w.fs.store.get(path)).includes("Keyed"), dec(w.fs.store.get(path)).includes("Third"), w.ctl.view.dirty]).toEqual([true, false, true]);
    expect((await w.ctl.save(true)).saved).toBe(true);
    expect([dec(w.fs.store.get(path)).includes("Third"), w.ctl.view.dirty]).toEqual([true, false]);
  });

  test("the project's file changed on disk since it was opened or last saved: neither the bot's save nor the person's writes over it; the same content again refuses nothing", async () => {
    const path = "home/S/work/Intro.ecproj";
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "First" } });
    w.fs.store.set(path, w.fs.store.get(path)!.slice());
    expect((await w.tool("MediaSave", {})).text).toStartWith("Saved Intro.ecproj");
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Second" } });
    await settled(() => w.ctl.view.dirty);
    const theirs = new TextEncoder().encode(`${dec(w.fs.store.get(path))} `);
    w.fs.store.set(path, theirs);
    expect((await w.tool("MediaSave", {})).text).toBe("Not saved: Intro.ecproj was changed on disk by something other than Media after it was opened or last saved here, and this save would undo that. MediaOpen it with discard: true to start from the file as it is now, save at a path of its own, or pass replace: true to write over it.");
    expect((await w.ctl.save(true)).saved).toBe(false);
    expect(w.ctl.view.dirty).toBe(true);
    expect(w.ctl.view.note?.text).toContain("the file was changed since it was opened or last saved here");
    expect(w.fs.store.get(path)).toEqual(theirs);
    expect((await w.tool("MediaSave", { replace: true })).text).toStartWith("Saved Intro.ecproj");
    expect(dec(w.fs.store.get(path))).toContain("Second");
    // Deleted or moved away: said as that, the work stays, and it isn't written back unasked.
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Third" } });
    await settled(() => w.ctl.view.dirty);
    w.fs.store.delete(path);
    expect(await w.tool("MediaSave", {})).toMatchObject({ error: true, text: expect.stringContaining("The file isn't there any more") });
    expect((await w.ctl.save(true)).saved).toBe(false);
    expect([w.ctl.view.note!.text.includes("Use Save as"), w.ctl.view.dirty, w.fs.store.has(path)]).toEqual([true, true, false]);
  });

  test("the editor's own save, which no event tells of, becomes the panel's: the file is written; a copy a bot had made does not", async () => {
    const path = "home/S/work/Intro.ecproj";
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Own" } });
    await settled(() => w.ctl.view.dirty);
    await w.tool("MediaSave", { path: "home/S/work/Copy.ecproj" });
    await w.editor.refresh();
    await w.editor.refresh();
    await new Promise((r) => setTimeout(r, 60));
    expect(dec(w.fs.store.get(path))).not.toContain("Own");
    expect(w.ctl.view.dirty).toBe(true);
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Mine" } });
    await settled(() => w.editor.dirty);
    await w.editor.refresh();
    w.fake.dirty = false;
    await w.editor.refresh();
    await settled(() => !w.ctl.view.dirty);
    expect(dec(w.fs.store.get(path))).toContain("Mine");
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("a copy elsewhere doesn't make the project's own file current: it stays unsaved, though the editor's own save cleared its flag", async () => {
    const w = await motionWorld(files(), { clearsDirty: true });
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Second" } });
    await settled(() => w.ctl.view.dirty);
    const copy = await w.tool("MediaSave", { path: "home/S/work/Copy.ecproj" });
    expect(copy.text).toContain("Saved Copy.ecproj");
    expect(w.fake.dirty).toBe(false);
    expect(w.ctl.view.dirty).toBe(true);
    // The project's own save then writes its file and clears it.
    expect((await w.tool("MediaSave", {})).text).toContain("Saved Intro.ecproj");
    expect(w.ctl.view.dirty).toBe(false);
  });

  test("opening B over an edited A is refused in words; with discard the editor starts again and B opens in the new frame", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    await w.tool("MediaExecute", { command: "comp.new", params: { name: "Second" } });
    await settled(() => w.ctl.view.dirty);
    const refused = await w.tool("MediaOpen", { path: "home/S/work/Other.ecproj" });
    expect(refused.error).toBe(true);
    expect(refused.text).toBe("Intro.ecproj has unsaved changes. Save it first, or pass discard: true");
    expect(w.ctl.view.name).toBe("Intro.ecproj");
    const dropped = await w.tool("MediaOpen", { path: "home/S/work/Other.ecproj", discard: true });
    // The frame is replaced by the shell; here the answer comes back as the restart wait runs out (no new frame in this world).
    expect(dropped.text).toMatch(/restart|wasn't opened/i);
    expect(w.fs.store.get("home/S/work/Intro.ecproj")).toEqual(files()["home/S/work/Intro.ecproj"]);
  });
});

describe("footage", () => {
  const files = () => ({ "home/S/work/Foot.ecproj": footageProject(), "home/S/Clip.png": new Uint8Array([137, 80, 78, 71]) });

  test("a project that records footage opens with it missing, said once, never read from beside the project", async () => {
    const w = await motionWorld(files());
    const r = await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    expect(r.text).toContain("Opened Foot.ecproj in Motion.");
    expect(r.text).toContain("can't relink footage in the browser");
    expect(w.ctl.view.missing.map((m) => m.name)).toEqual(["Clip.png"]);
    expect(w.fs.reads).toEqual(["home/S/work/Foot.ecproj"]);
    const media = told((await w.tool("MediaInspect", { what: "media" })).text);
    expect(media.media).toEqual([{ item: 2, name: "Clip.png", path: "", status: "missing" }]);
  });

  test("a media file is imported into the open project (only read), and its tree path is recorded as loaded so no save writes over it", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Foot.ecproj" });
    const imp = await w.tool("MediaOpen", { path: "home/S/Clip.png", app: "motion" });
    expect(imp.text).toContain("Imported Clip.png into the open project in Motion");
    expect(w.frames.list("effectcraft")[0]!.state!.media).toEqual(["home/S/Clip.png"]);
    const over = await w.tool("MediaSave", { path: "home/S/Clip.png" });
    expect(over.error).toBe(true);
    expect(w.fs.store.get("home/S/Clip.png")).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect((await w.tool("MediaSave", { path: "home/S/Clip.ecproj" })).text).toContain("Saved Clip.ecproj");
  });
});

describe("renders through MOSS's files", () => {
  const files = () => ({ "home/S/work/Intro.ecproj": blankProject(1) });

  test("a GIF and a WebM each write one file with the right beginning; nothing is downloaded by the browser; the render queue is left as it was", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    const g = await w.tool("MediaExport", { format: "gif", path: "home/S/work/Out.gif", resolution: "quarter" });
    expect(g.text).toBe(`Exported GIF to home/S/work/Out.gif (${GIF.length} bytes, Motion).`);
    expect(w.fs.store.get("home/S/work/Out.gif")).toEqual(GIF);
    const v = await w.tool("MediaExport", { format: "webm", path: "home/S/work/Out.webm" });
    expect(v.text).toContain("Exported WebM to home/S/work/Out.webm");
    expect(w.fs.store.get("home/S/work/Out.webm")).toEqual(WEBM);
    expect(w.fake.queue).toEqual([]);
    expect(w.ctl.view.dirty).toBe(false);
    // Neither file stays in the editor's own table.
    expect([...w.fake.table.keys()].filter((k) => /\.(gif|webm)$/.test(k))).toEqual([]);
    expect(pageHooks.seen.some((s) => /\.gif$/.test(s.name))).toBe(true);
  });

  test("the resolution asked for is the one the queue item gets", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    const asked: unknown[] = [];
    const glue = w.fake.glue();
    const orig = glue.request;
    // A look at what the editor was asked, through the same editor object.
    (globalThis as Record<string, any>).effectcraft.request = async (m: string, p: unknown) => (asked.push([m, p]), orig(m, p as never)); // eslint-disable-line @typescript-eslint/no-explicit-any
    await w.tool("MediaExport", { format: "gif", path: "home/S/work/Q.gif", resolution: "quarter" });
    expect(JSON.stringify(asked)).toContain('"resolution":"quarter"');
  });

  test("an editor that takes no output path renders to its own default name and the file is still read", async () => {
    const w = await motionWorld(files(), { takesOutput: false });
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    const g = await w.tool("MediaExport", { format: "gif", path: "home/S/work/Plain.gif" });
    expect(g.text).toContain("Exported GIF");
    expect(w.fs.store.get("home/S/work/Plain.gif")).toEqual(GIF);
  });

  test("MP4 and the formats not offered are refused in words, and nothing is asked of the editor", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    const calls = w.fake.calls.length;
    for (const f of ["h264", "H.264", "mp4", "hevc", "av1"]) {
      const r = await w.tool("MediaExport", { format: f, path: "home/S/work/Out.mp4" });
      expect(r.error).toBe(true);
      expect(r.text).toContain("MP4 export isn't available in the panel yet; GIF and WebM are.");
      expect(r.text).toContain("Offered: gif, webm.");
    }
    expect((await w.tool("MediaExport", { format: "png", path: "home/S/work/Out.png" })).text).toContain("isn't an export Motion offers");
    expect((await w.tool("MediaExport", { format: "prores", path: "home/S/work/Out.mov" })).text).toContain("isn't an export Motion offers");
    expect((await w.tool("MediaExport", { format: "gif", path: "home/S/work/Out.webm" })).text).toContain("a GIF export is written to a .gif file");
    expect(w.fake.calls.length).toBe(calls);
    expect(w.fs.store.has("home/S/work/Out.mp4")).toBe(false);
  });

  test("a render the editor fails says why in the editor's own words, writes nothing and leaves no queue item", async () => {
    const w = await motionWorld(files());
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    await expect(w.editor.exportAs({ id: "h264", label: "H.264", ext: "mp4", via: "render", proven: true, sequence: false })).rejects.toThrow("cannot build the 1-thread pool");
    expect(w.fake.queue).toEqual([]);
  });

  test("a render that doesn't finish in time is stopped and said so", async () => {
    const w = await motionWorld(files(), { renderMs: 5_000 });
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    (w.editor as unknown as { o: { renderMs: number } }).o.renderMs = 150;
    const r = await w.tool("MediaExport", { format: "gif", path: "home/S/work/Slow.gif" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("didn't finish in");
    expect(w.fs.store.has("home/S/work/Slow.gif")).toBe(false);
  });

  test("a render over a media file the project loaded is refused", async () => {
    const w = await motionWorld({ ...files(), "home/S/clip.gif": new Uint8Array([71, 73, 70]) });
    await w.tool("MediaOpen", { path: "home/S/work/Intro.ecproj" });
    await w.tool("MediaOpen", { path: "home/S/clip.gif", app: "motion" });
    const r = await w.tool("MediaExport", { format: "gif", path: "home/S/clip.gif" });
    expect(r.error).toBe(true);
    expect(r.text).toContain("read-only");
    expect(w.fs.store.get("home/S/clip.gif")).toEqual(new Uint8Array([71, 73, 70]));
  });
});

describe("the page hooks: a download is never the browser's", () => {
  const download = async (name: string, bytes: Uint8Array) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes as BlobPart]));
    a.setAttribute("download", name);
    a.click();
    await new Promise((r) => setTimeout(r, 10));
  };

  test("the bytes go to the caller that asked for that name; any other download is written nowhere", async () => {
    pageHooks.install("http://localhost/_x/media/effectcraft/");
    const want = pageHooks.expect((n) => n.endsWith(".gif"));
    await download("Other.txt", new Uint8Array([1]));
    await download("Intro.gif", GIF);
    const got = await Promise.race([want.got, new Promise<undefined>((r) => setTimeout(() => r(undefined), 200))]);
    expect(got?.name).toBe("Intro.gif");
    expect(got?.bytes).toEqual(GIF);
    expect(pageHooks.seen.map((s) => s.name)).toEqual(expect.arrayContaining(["Other.txt", "Intro.gif"]));
    want.cancel();
  });

  test("what the person exports in the editor is kept for their Save as…; its log and a bot's late render are not", async () => {
    const w = await motionWorld({});
    await download("Opening title.webm", WEBM);
    await settled(() => w.ctl.view.held !== undefined);
    expect(w.ctl.view.held?.name).toBe("Opening title.webm");
    expect(w.ctl.view.held?.bytes).toEqual(WEBM);
    w.ctl.dismissHeld();
    await download("Opening title RenderLog.txt", new Uint8Array([1]));
    await download("render-1-m3x9.gif", GIF);
    await new Promise((r) => setTimeout(r, 60));
    expect(w.ctl.view.held).toBeUndefined();
  });

  test("the panel's look reaches the editor when it is ready and with every change", async () => {
    const w = await motionWorld({});
    const seen: unknown[] = [];
    w.editor.canvas.addEventListener("effectcraft:theme", (e) => seen.push((e as CustomEvent<{ appearance: string }>).detail.appearance));
    w.editor.setTheme(editorTheme({ appearance: "dark" } as never));
    w.editor.setTheme(editorTheme({ appearance: "light" } as never));
    expect(seen).toEqual(["dark", "light"]);
  });

  test("a download nobody asked for after a wait ends goes to nobody who waited", async () => {
    pageHooks.install("http://localhost/_x/media/effectcraft/");
    const want = pageHooks.expect((n) => n.endsWith(".webm"));
    want.cancel();
    await download("Late.webm", WEBM);
    const got = await Promise.race([want.got, new Promise<undefined>((r) => setTimeout(() => r(undefined), 60))]);
    expect(got).toBeUndefined();
  });

  test("an <input type=file> the editor clicks is refused: no picker", () => {
    pageHooks.install("http://localhost/_x/media/effectcraft/");
    const before = pageHooks.pickers;
    const input = document.createElement("input");
    input.type = "file";
    input.click();
    expect(pageHooks.pickers).toBe(before + 1);
  });
});
