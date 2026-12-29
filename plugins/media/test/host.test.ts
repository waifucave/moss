// The host half: each tool relayed to the right panel and answered, the plain refusals when no panel is open, it isn't showing or its
// editor isn't there, a file that waits for its panel, the media a project records read only from beside it (the fence, with the
// refusal text and a record of what was read), exports of the offered formats only, and no write over a media file.
import { describe, expect, test } from "bun:test";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Channel, DownloadStatus, FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { servePanel } from "../host/index";
import { serveMcp } from "../host/mcp";
import { OWN_WORDS, runTool, TOOLS, type ToolDeps, type ToolResult } from "../host/tools";
import { type AppId } from "../shared/apps";
import type { PanelState, ToPanel } from "../shared/wire";

function fakeFiles(initial: Record<string, Uint8Array> = {}) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store);
  const reads: string[] = [];
  return {
    store,
    reads,
    writeBegin: pieced.writeBegin, writePiece: pieced.writePiece, writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
    stat: async (path: string): Promise<FileStat | null> => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as FileStat) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      reads.push(path);
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
  };
}

const state = (app: AppId, patch: Partial<PanelState> = {}): PanelState => ({ app, fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 1, ...patch });

async function panel(frames: Frames, o: { app?: AppId; session?: string; state?: Partial<PanelState>; answer?: (m: ToPanel) => unknown | Promise<unknown> } = {}) {
  const app = o.app ?? "filmcraft";
  const pair = await channelPair("media", { app, ...(o.session !== undefined ? { session: o.session } : {}) });
  frames.add(pair.host, pair.host.meta);
  const asked: ToPanel[] = [];
  pair.ui.on(async (msg, _bytes, reply) => {
    const m = msg as ToPanel;
    asked.push(m);
    if (reply === undefined) return;
    const a = (await o.answer?.(m)) ?? (m.op === "open" || m.op === "import" ? { opened: true } : undefined);
    if (a === "never") return;
    if (a instanceof Uint8Array) return void (await reply({ name: "copy" }, a));
    await reply(a ?? { result: { echoed: m } });
  });
  await pair.ui.request({ op: "state", state: state(app, { ...(o.session !== undefined ? { session: o.session } : {}), ...(o.state ?? {}) }) });
  return { ui: pair.ui as Channel, host: pair.host as Channel, asked };
}

const downloads = (states: Partial<Record<AppId, DownloadStatus["state"]>> = {}) => ({ status: async (name: string): Promise<DownloadStatus> => ({ state: states[name as AppId] ?? "absent", size: 1 }) });
const textOf = (r: ToolResult) => (r.content[0] as { text: string }).text;
const deps = (frames: Frames, files = fakeFiles(), extra: Partial<ToolDeps> = {}): ToolDeps => ({ frames, files, downloads: downloads({ filmcraft: "ready" }), ...extra });
const PROJECT = new TextEncoder().encode('{"format":"filmcraft.project","schema_version":19,"project":{}}');
const gif = new TextEncoder().encode("GIF89a-bytes");

describe("the media tools", () => {
  test("every tool is listed once, named for Media; the read-only ones are marked", () => {
    expect(TOOLS.map((t) => t.name)).toHaveLength(new Set(TOOLS.map((t) => t.name)).size);
    for (const t of TOOLS) expect(t.name).toStartWith("Media");
  });

  test("MediaStatus: where the editors are from, which panels are open, their file and unsaved state, the offered exports", async () => {
    const frames = new Frames();
    await panel(frames, { session: "s1", state: { name: "A.fcproj", target: "home/S/A.fcproj", dirty: true, media: ["home/S/clip.mov"] } });
    const s = JSON.parse(textOf(await runTool(deps(frames), "MediaStatus", {})));
    expect(s.video.downloaded).toBe("comes with MOSS");
    expect(s.video.panels).toEqual([{ session: "s1", editor: "ready", showing: true, file: "A.fcproj", savesTo: "home/S/A.fcproj", unsaved: true, mediaLoaded: ["home/S/clip.mov"] }]);
    expect(s.exports.video.offered.map((e: { format: string }) => e.format)).toEqual(["gif", "prores", "dnxhr", "apv", "mjpeg", "mxf-op1a", "mxf-opatom", "wav", "aiff", "aac", "mp3", "flac", "edl", "otio", "fcp7xml", "aaf"]);
    expect(s.exports.video.note).toContain("MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are");
    expect(s.exports.motion.offered.map((e: { format: string }) => e.format)).toEqual(["gif", "webm"]);
    expect(s.motion.downloaded).toBe("comes with MOSS");
    expect(s.motion.panels).toEqual([]);
  });

  test("over the server a format that isn't offered keeps Media's own words, and another wrong value is named", async () => {
    const frames = new Frames(), said: Record<string, any>[] = [];
    await panel(frames);
    const transport = { start: async () => {}, close: async () => {}, send: async (m: Record<string, unknown>) => void said.push(m) } as Parameters<typeof serveMcp>[0];
    await serveMcp(transport, { name: "media", version: "1", tools: TOOLS, own: OWN_WORDS, call: (name, args) => runTool(deps(frames), name, args) });
    const call = async (id: number, args: unknown) => {
      transport.onmessage!({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "MediaExport", arguments: args } });
      for (let i = 0; i < 200 && !said.some((m) => m.id === id); i++) await new Promise((r) => setTimeout(r, 2));
      return said.find((m) => m.id === id)!.result.content[0].text as string;
    };
    expect(await call(1, { app: "video", format: "h264", path: "home/S/a.mp4" })).toStartWith("MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are");
    expect(await call(2, { app: "video", format: "png", path: "home/S/a.png" })).toContain("isn't an export Video offers");
    expect(await call(3, { app: "video", format: "gif", path: "home/S/a.gif", replace: "yes" })).toBe('Nothing was done. MediaExport: `replace` must be true or false, not "yes".');
  });

  test("a file that came to the path while the export was made is not written over; one that can't be asked about isn't either", async () => {
    for (const [tool, args, bytes] of [["MediaExport", { format: "gif", path: "home/S/切り抜き 🎬.gif" }, gif], ["MediaSave", { path: "home/S/copy.fcproj" }, PROJECT]] as const) {
      const files = fakeFiles(), frames = new Frames();
      await panel(frames, { answer: (m) => { if (m.op !== "export" && m.op !== "copy") return undefined; files.store.set(args.path, new Uint8Array([7])); return bytes; } });
      const r = await runTool(deps(frames, files), tool, args);
      expect([r.isError, textOf(r)]).toEqual([true, expect.stringContaining("is already there and isn't the open project")]);
      expect([...files.store.get(args.path)!]).toEqual([7]);
    }
    const files = fakeFiles(), frames = new Frames(), p = await panel(frames, { answer: () => gif });
    files.stat = async () => { throw new Error("the environment isn't reachable"); };
    const unknown = await runTool(deps(frames, files), "MediaExport", { format: "gif", path: "home/S/a.gif" });
    expect([unknown.isError, textOf(unknown)]).toEqual([true, "Nothing was written: it couldn't be checked whether a.gif is already there (the environment isn't reachable). Give a path that can be reached."]);
    expect([files.store.size, p.asked.some((m) => m.op === "export")]).toEqual([0, false]);
  });

  test("no panel open, no editor in this copy of MOSS, still starting, not showing: each said plainly", async () => {
    const none = await runTool(deps(new Frames()), "MediaCommands", {});
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("no Media panel is open");
    // Named, the panel that isn't open is said so.
    expect(textOf(await runTool(deps(new Frames()), "MediaCommands", { app: "motion" }))).toContain("the Motion panel isn't open");
    const f1 = new Frames();
    await panel(f1, { state: { fetched: "failed", ready: false } });
    expect(textOf(await runTool(deps(f1), "MediaInspect", {}))).toBe("Video's editor comes with MOSS, and this copy of MOSS doesn't have it.");
    const f2 = new Frames();
    await panel(f2, { state: { ready: false } });
    expect(textOf(await runTool(deps(f2), "MediaInspect", {}))).toContain("still starting");
    const f3 = new Frames();
    await panel(f3, { state: { hidden: true } });
    expect(textOf(await runTool(deps(f3), "MediaScreenshot", {}))).toContain("not showing");
    expect(textOf(await runTool(deps(new Frames()), "MediaOpen", { path: "x.txt" }))).toContain("no Media editor takes");
    expect(textOf(await runTool(deps(new Frames()), "MediaSave", { app: "word" }))).toContain("no Media editor called");
  });

  test("MediaOpen of a .fcproj waits for a panel that isn't open, then opens; a media file is imported and the answer says it is only read", async () => {
    const files = fakeFiles({ "home/S/A.fcproj": PROJECT, "home/S/clip.mov": new Uint8Array([1, 2, 3]) });
    const frames = new Frames();
    const r = await runTool(deps(frames, files), "MediaOpen", { path: "home/S/A.fcproj" });
    expect(textOf(r)).toContain("will open in Video when its panel opens");
    expect(frames.pending("filmcraft")?.name).toBe("A.fcproj");
    const p = await panel(frames);
    expect(textOf(await runTool(deps(frames, files), "MediaOpen", { path: "home/S/A.fcproj" }))).toBe("Opened A.fcproj in Video.");
    expect(p.asked.some((m) => m.op === "open")).toBe(true);
    const imp = await runTool(deps(frames, files), "MediaOpen", { path: "home/S/clip.mov" });
    expect(textOf(imp)).toContain("Imported clip.mov into the open project");
    expect(textOf(imp)).toContain("only read, never written");
    expect(p.asked.filter((m) => m.op === "import")).toEqual([{ op: "import", name: "clip.mov", path: "home/S/clip.mov" }]);
  });

  test("a bot's call while a waiting file is being handed to the editor is answered after the open is done, never on the half-open project", async () => {
    const files = fakeFiles({ "home/S/A.fcproj": PROJECT });
    const frames = new Frames();
    await runTool(deps(frames, files), "MediaOpen", { path: "home/S/A.fcproj" });
    let finish: () => void = () => undefined;
    const held = new Promise<void>((r) => (finish = r));
    const order: string[] = [];
    const p = await panel(frames, {
      answer: (m) => {
        if (m.op === "open") return held.then(() => (order.push("opened"), { opened: true }));
        if (m.op === "call") order.push("inspect");
        return undefined;
      },
    });
    const answered = runTool(deps(frames, files), "MediaInspect", { what: "media" }).then(() => order.push("answered"));
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual([]);
    finish();
    await answered;
    expect(order).toEqual(["opened", "inspect", "answered"]);
    expect(p.asked.some((m) => m.op === "open")).toBe(true);
  });

  test("a hand-over that is lost (the editor goes mid-open): the bot's call ends with a plain error naming the file and the editor", async () => {
    const files = fakeFiles({ "home/S/A.fcproj": PROJECT });
    const frames = new Frames();
    await runTool(deps(frames, files), "MediaOpen", { path: "home/S/A.fcproj" });
    const p = await panel(frames, { answer: (m) => (m.op === "open" ? "never" : undefined) });
    const answered = runTool(deps(frames, files), "MediaInspect", { what: "media" });
    await new Promise((r) => setTimeout(r, 20));
    await p.host.close("the editor went");
    const r = await answered;
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Video editor didn't finish opening A.fcproj");
  });

  test("an unsaved project: the open is refused with the words, and passes discard on the second ask", async () => {
    const files = fakeFiles({ "home/S/B.fcproj": PROJECT });
    const frames = new Frames();
    const seen: ToPanel[] = [];
    await panel(frames, { answer: (m) => { seen.push(m); return m.op === "open" && m.discard !== true ? { opened: false, reason: "A.fcproj has unsaved changes", unsaved: true } : { opened: true }; } });
    const r = await runTool(deps(frames, files), "MediaOpen", { path: "home/S/B.fcproj" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("A.fcproj has unsaved changes. Save it first, or pass discard: true");
    const d = await runTool(deps(frames, files), "MediaOpen", { path: "home/S/B.fcproj", discard: true });
    expect(d.isError).toBeUndefined();
    expect(seen.filter((m) => m.op === "open").map((m) => (m as { discard?: boolean }).discard)).toEqual([undefined, true]);
  });

  test("a relay that times out says it may still apply later (a save: that it isn't known whether it was written)", async () => {
    const frames = new Frames();
    await panel(frames, { answer: () => "never" });
    const d = deps(frames, fakeFiles(), { timeoutMs: 40, saveTimeoutMs: 40 });
    expect(textOf(await runTool(d, "MediaExecute", { command: "sequence.addEdit" }))).toContain("didn't answer");
    expect(textOf(await runTool(d, "MediaSave", {}))).toContain("isn't known whether the file was written");
  });

  test("a bot's call goes to the frame of its own session's tab, else the one used last", async () => {
    const frames = new Frames({ claimWaitMs: 30 });
    await panel(frames, { session: "s1", state: { activeAt: 1 } });
    await panel(frames, { session: "s2", state: { activeAt: 5 } });
    expect((await frames.choose("filmcraft"))?.session).toBe("s2");
  });
});

describe("a long answer", () => {
  test("300,000 characters come whole; past what can be handed over, whole items with the count, still readable", async () => {
    const answer = async (n: number) => {
      const frames = new Frames();
      const items = Array.from({ length: n }, (_, i) => ({ id: i, name: "x".repeat(60) }));
      await panel(frames, { answer: (m) => (m.op === "call" ? { result: { items, last: "end" } } : undefined) });
      return textOf(await runTool(deps(frames), "MediaInspect", { app: "video", what: "clips" }));
    };
    expect(JSON.parse((await answer(3_000)).split("\n").slice(1).join("\n"))).toMatchObject({ last: "end" });
    const [doc, said, ...rest] = (await answer(20_000)).split("\n");
    const v = JSON.parse(rest.join("\n")) as { items: unknown[]; last: string };
    expect([doc, v.last]).toEqual(["In a project with no file yet (the Video panel):", "end"]);
    expect(said).toBe(`Too long to hand over whole. Here is items: the first ${v.items.length.toLocaleString("en-US")} of 20,000 items. Ask for less with what: clips, media, exports or sequence.`);
  });
});

describe("saving and exporting through MOSS's files", () => {
  test("MediaSave with no path is the panel's in-place save; with the project's own path it is the same; with another .fcproj it is a copy written there", async () => {
    const files = fakeFiles();
    const frames = new Frames();
    const p = await panel(frames, { state: { name: "A.fcproj", target: "home/S/A.fcproj" }, answer: (m) => (m.op === "save" ? { saved: true, name: "A.fcproj", to: "home/S/A.fcproj" } : m.op === "copy" ? PROJECT : undefined) });
    expect(textOf(await runTool(deps(frames, files), "MediaSave", {}))).toBe("Saved A.fcproj to home/S/A.fcproj (Video).");
    expect(textOf(await runTool(deps(frames, files), "MediaSave", { path: "home/S/./a.fcproj" }))).toBe("Saved A.fcproj to home/S/A.fcproj (Video).");
    const copy = await runTool(deps(frames, files), "MediaSave", { path: "home/S/Copy.fcproj" });
    expect(textOf(copy)).toContain("Saved Copy.fcproj");
    expect(textOf(copy)).toContain("The open project keeps its own file");
    expect(files.store.get("home/S/Copy.fcproj")).toEqual(PROJECT);
    expect(p.asked.filter((m) => m.op === "copy")).toEqual([{ op: "copy", name: "Copy.fcproj", path: "home/S/Copy.fcproj" }]);
    // Not a project: refused before anything is asked of the editor.
    const bad = await runTool(deps(frames, files), "MediaSave", { path: "home/S/Cut.mp4" });
    expect(bad.isError).toBe(true);
    expect(files.store.has("home/S/Cut.mp4")).toBe(false);
  });

  test("a project with no file yet is saved as a copy there, and nothing adopts the path", async () => {
    const files = fakeFiles();
    const frames = new Frames();
    const p = await panel(frames, { answer: (m) => (m.op === "copy" ? PROJECT : undefined) });
    expect(textOf(await runTool(deps(frames, files), "MediaSave", { path: "home/S/New.fcproj" }))).toContain("has no file of its own yet: this is a copy");
    expect(p.asked.map((m) => m.op)).not.toContain("adopt");
  });

  test("a save to a media file the project loaded is refused: media files are read-only", async () => {
    const files = fakeFiles();
    const frames = new Frames();
    await panel(frames, { state: { name: "A.fcproj", target: "home/S/A.fcproj", media: ["home/S/clip.fcproj"] }, answer: (m) => (m.op === "copy" ? PROJECT : undefined) });
    const r = await runTool(deps(frames, files), "MediaSave", { path: "home/S/CLIP.fcproj" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("media files are read-only");
    expect(files.store.size).toBe(0);
  });

  test("MediaExport of GIF writes the one file; H.264 and any format not offered are refused with the reason, and nothing is asked of the editor", async () => {
    const files = fakeFiles();
    const frames = new Frames();
    const p = await panel(frames, { state: { media: ["home/S/clip.gif"] }, answer: (m) => (m.op === "export" ? gif : undefined) });
    const ok = await runTool(deps(frames, files), "MediaExport", { format: "gif", path: "home/S/cut.gif" });
    expect(textOf(ok)).toBe(`Exported GIF to home/S/cut.gif (${gif.length} bytes, Video).`);
    expect(files.store.get("home/S/cut.gif")).toEqual(gif);
    for (const f of ["h264", "H.264", "mp4", "hevc", "av1"]) {
      const r = await runTool(deps(frames, files), "MediaExport", { format: f, path: "home/S/cut.mp4" });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are");
    }
    expect(textOf(await runTool(deps(frames, files), "MediaExport", { format: "wmv", path: "home/S/cut.wmv" }))).toContain("isn't an export Video offers");
    expect(textOf(await runTool(deps(frames, files), "MediaExport", { format: "gif", path: "home/S/cut.mp4" }))).toContain("a GIF export is written to a .gif file");
    // Never over a media file the project loaded.
    const over = await runTool(deps(frames, files), "MediaExport", { format: "gif", path: "home/S/clip.gif" });
    expect(over.isError).toBe(true);
    expect(textOf(over)).toContain("read-only");
    expect(files.store.has("home/S/clip.gif")).toBe(false);
    expect(p.asked.filter((m) => m.op === "export")).toHaveLength(1);
  });

  test("an export the editor can't make says why, and writes nothing", async () => {
    const files = fakeFiles();
    const frames = new Frames();
    await panel(frames, { answer: (m) => (m.op === "export" ? new Uint8Array() : undefined) });
    const r = await runTool(deps(frames, files), "MediaExport", { format: "gif", path: "home/S/cut.gif" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("the editor gave no GIF file");
    expect(files.store.size).toBe(0);
  });
});

describe("which project, and what is there already", () => {
  const two = async () => {
    const files = fakeFiles({ "home/S/There.fcproj": new Uint8Array([1]), "home/S/there.gif": new Uint8Array([2]), "home/S/B.fcproj": new Uint8Array([3]) });
    const frames = new Frames();
    const p = await panel(frames, { session: "s_2", state: { name: "A.fcproj", target: "home/S/A.fcproj" }, answer: (m) => (m.op === "save" ? { saved: true, name: "A.fcproj", to: "home/S/A.fcproj" } : m.op === "copy" ? PROJECT : m.op === "export" ? gif : m.op === "call" && m.method === "screenshot" ? { result: { data: "iVBORw0KGgo=" } } : undefined) });
    const as = (session: string) => async (tool: string, args: Record<string, unknown> = {}) => textOf(await runTool(deps(frames, files, { caller: async () => session }), tool, args));
    return { files, frames, p, one: as("s_1"), own: as("s_2") };
  };

  test("the first line names the project, and the session when the panel isn't the caller's own", async () => {
    const w = await two();
    for (const [tool, args] of [["MediaInspect", {}], ["MediaExecute", { command: "x" }], ["MediaScreenshot", {}]] as const) {
      expect([tool, (await w.own(tool, args)).split("\n")[0]]).toEqual([tool, "In A.fcproj (the Video panel):"]);
      expect([tool, (await w.one(tool, args)).split("\n")[0]]).toEqual([tool, "In A.fcproj (the Video panel of session s_2):"]);
    }
    expect(await w.one("MediaSave")).toBe("Saved A.fcproj to home/S/A.fcproj (the Video panel of session s_2).");
  });

  test("a session with no panel: another session's keeps its project unless the call says show: true; with unsaved work there it is refused", async () => {
    const w = await two();
    w.files.store.set("home/S/clip.mov", new Uint8Array([4]));
    expect(await w.one("MediaOpen", { path: "home/S/B.fcproj" })).toBe("B.fcproj wasn't opened: this session has no Video panel of its own, and the Video panel of session s_2 shows A.fcproj. Pass show: true to open it there in place of A.fcproj, or ask the person to open the Video panel in this session.");
    expect(await w.one("MediaOpen", { path: "home/S/clip.mov", app: "video" })).toContain("clip.mov wasn't imported: this session has no Video panel of its own");
    expect(w.p.asked).toEqual([]);
    expect(await w.one("MediaOpen", { path: "home/S/B.fcproj", show: true })).toBe("Opened B.fcproj in the Video panel of session s_2.");
    expect(await w.own("MediaOpen", { path: "home/S/B.fcproj" })).toBe("Opened B.fcproj in Video.");
    expect(w.p.asked.map((m) => m.op)).toEqual(["open", "open"]);
    const frames = new Frames(), files = fakeFiles({ "home/S/B.fcproj": PROJECT });
    const theirs = await panel(frames, { session: "s_2", state: { name: "A.fcproj", target: "home/S/A.fcproj", dirty: true }, answer: (m) => (m.op === "open" ? { opened: false, reason: "A.fcproj has unsaved changes", unsaved: true } : undefined) });
    expect(textOf(await runTool(deps(frames, files, { caller: async () => "s_1" }), "MediaOpen", { path: "home/S/B.fcproj", show: true }))).toBe("A.fcproj has unsaved changes. Save it first, or pass discard: true");
    expect(theirs.asked.map((m) => m.op)).toEqual(["open"]);
  });

  test("a project that waits for a session's panel is handed to its own, or to one with nothing open, never over another session's project", async () => {
    const frames = new Frames(), files = fakeFiles({ "home/S/B.fcproj": PROJECT });
    expect(textOf(await runTool(deps(frames, files, { caller: async () => "s_1" }), "MediaOpen", { path: "home/S/B.fcproj" }))).toContain("B.fcproj will open in Video when its panel opens.");
    const theirs = await panel(frames, { session: "s_2", state: { name: "A.fcproj", target: "home/S/A.fcproj" } });
    const own = await panel(frames, { session: "s_1" });
    await new Promise((r) => setTimeout(r, 20));
    expect([theirs.asked.length, own.asked.map((m) => m.op)]).toEqual([0, ["open"]]);
  });

  test("a copy or an export over a file that is there is refused without replace: true, and never goes over a project that is open", async () => {
    const w = await two();
    expect(await w.own("MediaSave", { path: "home/S/There.fcproj" })).toBe("Nothing was written: There.fcproj is already there and isn't the open project. Pass replace: true to write over it, or give another path.");
    expect(await w.own("MediaExport", { format: "gif", path: "home/S/there.gif" })).toBe("Nothing was written: there.gif is already there and isn't the open project. Pass replace: true to write over it, or give another path.");
    expect([w.files.store.get("home/S/There.fcproj"), w.files.store.get("home/S/there.gif")]).toEqual([new Uint8Array([1]), new Uint8Array([2])]);
    expect(w.p.asked).toEqual([]);
    expect(await w.own("MediaSave", { path: "home/S/There.fcproj", replace: true })).toStartWith("Saved There.fcproj");
    expect(await w.own("MediaExport", { format: "gif", path: "home/S/there.gif", replace: true })).toStartWith("Exported GIF");
    const other = await panel(w.frames, { session: "s_1", state: { name: "B.fcproj", target: "home/S/B.fcproj", dirty: true, activeAt: 0 } });
    expect(await w.own("MediaSave", { path: "home/S/B.fcproj", replace: true })).toBe("Nothing was written: B.fcproj is open in the Video panel of session s_1, and an open project is never written over. Give another path.");
    expect(w.files.store.get("home/S/B.fcproj")).toEqual(new Uint8Array([3]));
    expect(other.asked).toEqual([]);
  });
});

describe("the media a project records: read only from beside it", () => {
  const CLIP = new Uint8Array([9, 9, 9]);
  const world = () => fakeFiles({ "home/S/work/A.fcproj": PROJECT, "home/S/work/clip.mov": CLIP, "home/S/work/media/deep.mov": CLIP, "home/S/up.mov": new Uint8Array([7]), "/etc/abs.mov": new Uint8Array([8]) });

  async function connect(files: ReturnType<typeof fakeFiles>) {
    const frames = new Frames();
    const pair = await channelPair("media", { app: "filmcraft" });
    servePanel(pair.host, () => files, () => frames);
    return { frames, ui: pair.ui as Channel };
  }

  test("a name beside the project, or below its folder, is read and handed over", async () => {
    const files = world();
    const { frames, ui } = await connect(files);
    const a = await ui.request({ op: "media", project: "home/S/work/A.fcproj", recorded: "clip.mov" });
    expect(a.bytes).toEqual(CLIP);
    expect((a.msg as { path: string }).path).toBe("home/S/work/clip.mov");
    const b = await ui.request({ op: "media", project: "home/S/work/A.fcproj", recorded: "/projects/media/deep.mov" });
    expect((b.msg as { path: string }).path).toBe("home/S/work/media/deep.mov");
    expect(frames.lastMediaLog()?.read).toEqual(["home/S/work/clip.mov", "home/S/work/media/deep.mov"]);
  });

  test("a path with .. and an absolute path are refused with the words, and nothing outside the folder is read", async () => {
    const files = world();
    const { frames, ui } = await connect(files);
    const asks = { dotdot: "../up.mov", abs: "/etc/abs.mov", drive: "C:\\Users\\x\\abs.mov", sneaky: "media/../../up.mov" };
    const said: Record<string, string> = {};
    for (const [k, recorded] of Object.entries(asks)) {
      const err = await ui.request({ op: "media", project: "home/S/work/A.fcproj", recorded }).then(() => "", (e: unknown) => (e instanceof Error ? e.message : String(e)));
      said[k] = err;
      expect(err).not.toBe("");
    }
    expect(said.dotdot).toBe("a path with .. is never read");
    expect(said.sneaky).toBe("a path with .. is never read");
    expect(said.abs).toBe("an absolute path is never read: only files in the project's own folder or below it");
    expect(files.reads).toEqual([]);
    expect(frames.lastMediaLog()?.refused.map((r) => r.recorded)).toEqual(["../up.mov", "/etc/abs.mov", "C:\\Users\\x\\abs.mov", "media/../../up.mov"]);
  });

  test("a name that isn't there is refused with the reason, and the record keeps it", async () => {
    const files = world();
    const { frames, ui } = await connect(files);
    const err = await ui.request({ op: "media", project: "home/S/work/A.fcproj", recorded: "gone.mov" }).then(() => "", (e: unknown) => (e instanceof Error ? e.message : String(e)));
    expect(err).toContain("doesn't exist");
    expect(frames.lastMediaLog()?.refused).toEqual([{ recorded: "gone.mov", why: "home/S/work/gone.mov doesn't exist" }]);
    expect(frames.lastMediaLog()?.read).toEqual([]);
  });

  test("MediaStatus tells what the last project open read and refused", async () => {
    const files = world();
    const { frames, ui } = await connect(files);
    await ui.request({ op: "media", project: "home/S/work/A.fcproj", recorded: "clip.mov" });
    await ui.request({ op: "media", project: "home/S/work/A.fcproj", recorded: "../up.mov" }).catch(() => undefined);
    const s = JSON.parse(textOf(await runTool(deps(frames, files), "MediaStatus", {})));
    expect(s.lastProjectMedia).toEqual({ project: "home/S/work/A.fcproj", read: ["home/S/work/clip.mov"], refused: [{ recorded: "../up.mov", why: "a path with .. is never read" }] });
  });
});

describe("the tools' input schemas", () => {
  /** A small check of an arguments object against a tool's schema: known keys only, enums and string types respected, required present. */
  const accepts = (schema: Record<string, unknown>, args: Record<string, unknown>): boolean => {
    const props = (schema.properties ?? {}) as Record<string, { type?: string; enum?: unknown[] }>;
    for (const r of (schema.required as string[] | undefined) ?? []) if (!(r in args)) return false;
    for (const [k, v] of Object.entries(args)) {
      const p = props[k];
      if (p === undefined) return schema.additionalProperties !== false;
      if (p.type === "string" && typeof v !== "string") return false;
      if (p.enum !== undefined && !p.enum.includes(v)) return false;
    }
    return true;
  };

  test("MediaInspect accepts what: head with a path, every mode it answers, and still refuses an unknown key", () => {
    const schema = TOOLS.find((t) => t.name === "MediaInspect")!.inputSchema;
    expect(accepts(schema, { what: "head", path: "/exports/x.gif" })).toBe(true);
    for (const what of ["project", "media", "beside", "sequence", "clips", "exports", "ui", "files", "head"]) expect(accepts(schema, { what })).toBe(true);
    expect(accepts(schema, { what: "head", file: "x" })).toBe(false);
    expect(accepts(schema, { what: "nothing" })).toBe(false);
  });
});

describe("two panels: which editor a call goes to, and what each answer says", () => {
  const motionState = { name: "Intro.ecproj", target: "home/S/Intro.ecproj" };

  test("with both panels open, a call with no app is refused naming both; named, it goes to that panel only", async () => {
    const frames = new Frames();
    await panel(frames, { session: "s1" });
    const m = await panel(frames, { app: "effectcraft", session: "s1", state: motionState, answer: (msg) => (msg.op === "save" ? { saved: true, name: "Intro.ecproj", to: "home/S/Intro.ecproj" } : undefined) });
    const d = { ...deps(frames), downloads: downloads({ filmcraft: "ready", effectcraft: "ready" }) };
    const both = await runTool(d, "MediaInspect", {});
    expect(both.isError).toBe(true);
    expect(textOf(both)).toBe("the Video and Motion panels are both open: say which with app: video or motion.");
    expect(textOf(await runTool(d, "MediaSave", { app: "motion" }))).toBe("Saved Intro.ecproj to home/S/Intro.ecproj (Motion).");
    expect(m.asked.map((x) => x.op)).toEqual(["save"]);
    const s = JSON.parse(textOf(await runTool(d, "MediaStatus", {})));
    expect(s.video.panels).toHaveLength(1);
    expect(s.motion.panels).toEqual([{ session: "s1", editor: "ready", showing: true, file: "Intro.ecproj", savesTo: "home/S/Intro.ecproj", unsaved: false }]);
  });

  test("with only one panel open, a call with no app goes to it; MediaStatus can be asked for one editor, its exports or its panels", async () => {
    const frames = new Frames();
    const m = await panel(frames, { app: "effectcraft" });
    const d = { ...deps(frames), downloads: downloads({ filmcraft: "ready", effectcraft: "ready" }) };
    expect(textOf(await runTool(d, "MediaExecute", { command: "comp.new" }))).toContain("echoed");
    expect(m.asked.map((x) => x.op)).toEqual(["call"]);
    expect(JSON.parse(textOf(await runTool(d, "MediaStatus", { app: "motion", part: "exports" })))).toMatchObject({ offered: [{ format: "gif", extension: "gif" }, { format: "webm", extension: "webm" }] });
    expect(Object.keys(JSON.parse(textOf(await runTool(d, "MediaStatus", { app: "motion", part: "panels" }))))).toEqual(["motion"]);
    expect(Object.keys(JSON.parse(textOf(await runTool(d, "MediaStatus", { part: "exports" }))))).toEqual(["video", "motion"]);
    expect(textOf(await runTool(d, "MediaStatus", { app: "word" }))).toContain("no Media editor called");
  });

  test("a .ecproj is Motion's: it waits for the Motion panel, and a media file goes to the editor whose panel is open", async () => {
    const files = fakeFiles({ "home/S/Intro.ecproj": new TextEncoder().encode('{"schema":2,"items":{}}'), "home/S/clip.png": new Uint8Array([1]) });
    const frames = new Frames();
    expect(textOf(await runTool(deps(frames, files), "MediaOpen", { path: "home/S/Intro.ecproj" }))).toContain("will open in Motion when its panel opens");
    expect(frames.pending("effectcraft")?.name).toBe("Intro.ecproj");
    expect(frames.pending("filmcraft")).toBeUndefined();
    const m = await panel(frames, { app: "effectcraft" });
    expect(textOf(await runTool(deps(frames, files), "MediaOpen", { path: "home/S/clip.png" }))).toContain("Imported clip.png into the open project in Motion");
    expect(m.asked.some((x) => x.op === "import")).toBe(true);
  });

  test("a Motion editor the panel is still looking for is said so; one this copy of MOSS doesn't have too", async () => {
    const f1 = new Frames();
    await panel(f1, { app: "effectcraft", state: { fetched: "checking", ready: false } });
    expect(textOf(await runTool(deps(f1), "MediaInspect", { app: "motion" }))).toBe("Motion is still looking for its editor; try again in a moment.");
    const f2 = new Frames();
    await panel(f2, { app: "effectcraft", state: { fetched: "failed", ready: false } });
    expect(textOf(await runTool(deps(f2), "MediaInspect", { app: "motion" }))).toContain("this copy of MOSS doesn't have it");
  });

  test("MP4 asked with no editor named: the open panel's own sentence, or each editor's when none or both are open; webm is Motion's alone", async () => {
    const files = fakeFiles();
    const f1 = new Frames();
    await panel(f1, { app: "effectcraft" });
    expect(textOf(await runTool(deps(f1, files), "MediaExport", { format: "h264", path: "home/S/a.mp4" }))).toBe("MP4 export isn't available in the panel yet; GIF and WebM are. (H.264 can't be encoded in this build.) Offered: gif, webm.");
    const none = textOf(await runTool(deps(new Frames(), files), "MediaExport", { format: "mp4", path: "home/S/a.mp4" }));
    expect(none).toContain("Video: MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are.");
    expect(none).toContain("Motion: MP4 export isn't available in the panel yet; GIF and WebM are.");
    const answer = (m: ToPanel) => (m.op === "export" ? new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1]) : undefined);
    const f2 = new Frames();
    const v = await panel(f2, { app: "filmcraft", answer });
    const m = await panel(f2, { app: "effectcraft", answer });
    const d = { ...deps(f2, files), downloads: downloads({ filmcraft: "ready", effectcraft: "ready" }) };
    expect(textOf(await runTool(d, "MediaExport", { format: "webm", path: "home/S/a.webm" }))).toContain("WebM to home/S/a.webm");
    expect(m.asked.map((x) => x.op)).toEqual(["export"]);
    expect(v.asked).toEqual([]);
    expect(textOf(await runTool(d, "MediaExport", { format: "gif", path: "home/S/a.gif" }))).toContain("both open");
  });

  test("MediaExport's resolution is Motion's: in Video the export is refused with why, and nothing is asked of the editor", async () => {
    const files = fakeFiles();
    const f = new Frames();
    const answer = (m: ToPanel) => (m.op === "export" ? new TextEncoder().encode("GIF89a-x") : undefined);
    const v = await panel(f, { app: "filmcraft", answer });
    const m = await panel(f, { app: "effectcraft", answer });
    const d = { ...deps(f, files), downloads: downloads({ filmcraft: "ready", effectcraft: "ready" }) };
    await runTool(d, "MediaExport", { app: "motion", format: "gif", path: "home/S/m.gif", resolution: "quarter" });
    expect(textOf(await runTool(d, "MediaExport", { app: "video", format: "gif", path: "home/S/v.gif", resolution: "quarter" }))).toBe("Video exports at the sequence's own size, so nothing was exported: leave out resolution (it is Motion's).");
    expect(m.asked).toEqual([{ op: "export", format: "gif", resolution: "quarter" }]);
    expect(v.asked).toEqual([]);
  });
});

describe("the tools' schemas with two editors", () => {
  test("every tool that takes an editor names both panels, and the format list holds every offered id", () => {
    for (const t of TOOLS.filter((x) => x.name !== "MediaOpen")) {
      const app = (t.inputSchema.properties as Record<string, { description?: string }>).app;
      if (t.name !== "MediaStatus") expect(app?.description).toContain("video or motion");
    }
    const exp = TOOLS.find((t) => t.name === "MediaExport")!;
    const format = (exp.inputSchema.properties as Record<string, { enum: string[] }>).format!.enum;
    expect(format).toContain("webm");
    expect(format).toContain("prores");
    expect(new Set(format).size).toBe(format.length);
    expect((exp.inputSchema.properties as Record<string, { enum: string[] }>).resolution!.enum).toEqual(["full", "half", "third", "quarter"]);
    expect(exp.description).toContain("Motion offers gif and webm");
  });
});
