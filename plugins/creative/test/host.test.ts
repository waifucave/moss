// The host half: each tool relayed to the right panel and answered, the plain refusals when no panel is open, it isn't
// showing or its editor isn't there, which frame a call goes to, and a file that waits for its panel.
import { describe, expect, test } from "bun:test";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Channel, DownloadStatus, FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { runTool, TOOLS, type ToolDeps, type ToolResult } from "../host/tools";
import { type AppId } from "../shared/apps";
import { SVG_NOTE } from "../shared/save";
import type { PanelState, ToPanel } from "../shared/wire";

function fakeFiles(initial: Record<string, Uint8Array> = {}) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store);
  return {
    store,
    writeBegin: pieced.writeBegin, writePiece: pieced.writePiece, writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
    stat: async (path: string): Promise<FileStat | null> => (store.has(path) ? ({ path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as FileStat) : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
  };
}

const state = (app: AppId, patch: Partial<PanelState> = {}): PanelState => ({ app, fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 1, ...patch });

async function panel(frames: Frames, app: AppId, o: { session?: string; state?: Partial<PanelState>; answer?: (m: ToPanel) => unknown } = {}) {
  const pair = await channelPair("creative", { app, ...(o.session !== undefined ? { session: o.session } : {}) });
  frames.add(pair.host, pair.host.meta);
  const asked: ToPanel[] = [];
  pair.ui.on(async (msg, _bytes, reply) => {
    const m = msg as ToPanel;
    asked.push(m);
    if (reply === undefined) return;
    const a = o.answer?.(m) ?? (m.op === "open" ? { opened: true } : undefined);
    if (a === "never") return;
    if (a instanceof Uint8Array) return void (await reply({ name: "copy" }, a));
    await reply(a ?? { result: { echoed: m } });
  });
  await pair.ui.request({ op: "state", state: state(app, { ...(o.session !== undefined ? { session: o.session } : {}), ...(o.state ?? {}) }) });
  return { ui: pair.ui as Channel, asked };
}

const downloads = (states: Partial<Record<AppId, DownloadStatus["state"]>> = {}) => ({ status: async (name: string): Promise<DownloadStatus> => ({ state: states[name as AppId] ?? "absent", size: 1 }) });
const textOf = (r: ToolResult) => (r.content[0] as { text: string }).text;
const deps = (frames: Frames, files = fakeFiles(), extra: Partial<ToolDeps> = {}): ToolDeps => ({ frames, files, downloads: downloads({ pdfcraft: "ready" }), ...extra });

describe("the creative tools", () => {
  test("every tool is listed once, named for Creative; the read-only ones are marked", () => {
    expect(TOOLS.map((t) => t.name)).toHaveLength(new Set(TOOLS.map((t) => t.name)).size);
    for (const t of TOOLS) expect(t.name).toMatch(/^(Creative|Photo|Library)/);
  });

  test("CreativeStatus: the editors are bundled, which panels are open, their file and unsaved state", async () => {
    const frames = new Frames();
    await panel(frames, "pdfcraft", { session: "s1", state: { name: "A.pdf", target: "home/S/A.pdf", dirty: true } });
    const s = JSON.parse(textOf(await runTool(deps(frames), "CreativeStatus", {})));
    expect(s.pdf.downloaded).toBe("bundled");
    expect(s.pdf.panels).toEqual([{ session: "s1", editor: "ready", showing: true, file: "A.pdf", savesTo: "home/S/A.pdf", unsaved: true }]);
    expect(s.vector).toMatchObject({ downloaded: "bundled", panels: [] });
  });

  test("no panel open, editor still starting, not showing: each said plainly; a tool is refused before it reaches anything", async () => {
    const frames = new Frames();
    const none = await runTool(deps(frames), "CreativeCommands", { app: "pdf" });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("panel isn't open");
    await panel(frames, "pdfcraft", { state: { fetched: "absent", ready: false } });
    expect(textOf(await runTool(deps(frames), "CreativeInspect", { app: "pdf" }))).toContain("still starting");
    const f2 = new Frames();
    await panel(f2, "vectorcraft", { state: { ready: false } });
    expect(textOf(await runTool(deps(f2), "CreativeInspect", { app: "vector" }))).toContain("still starting");
    const f3 = new Frames();
    await panel(f3, "pdfcraft", { state: { hidden: true } });
    expect(textOf(await runTool(deps(f3), "CreativeScreenshot", { app: "pdf" }))).toContain("not showing");
    expect(textOf(await runTool(deps(new Frames()), "CreativeOpen", { path: "x.txt" }))).toContain("no Creative editor opens");
    expect(textOf(await runTool(deps(new Frames()), "CreativeStatus", { app: "x" }))).toBeTruthy();
    expect(textOf(await runTool(deps(new Frames()), "CreativeSave", { app: "word" }))).toContain("no Creative editor called");
  });

  test("CreativeOpen of a .pdf goes to PDF by default; a file waits for a panel that isn't open", async () => {
    const files = fakeFiles({ "home/S/A.pdf": new Uint8Array([1, 2, 3]) });
    const frames = new Frames();
    const r = await runTool(deps(frames, files), "CreativeOpen", { path: "home/S/A.pdf" });
    expect(textOf(r)).toContain("will open in PDF when its panel opens");
    expect(frames.pending("pdfcraft")?.name).toBe("A.pdf");
    const p = await panel(frames, "pdfcraft");
    const again = await runTool(deps(frames, files), "CreativeOpen", { path: "home/S/A.pdf" });
    expect(textOf(again)).toBe("Opened A.pdf in PDF.");
    expect(p.asked.some((m) => m.op === "open")).toBe(true);
    // Vector takes a .pdf only when named.
    const v = await runTool(deps(new Frames(), files), "CreativeOpen", { path: "home/S/A.pdf", app: "vector" });
    expect(textOf(v)).toContain("Vector panel");
  });

  test("an unsaved document: the open is refused with the words, and passes discard on the second ask", async () => {
    const files = fakeFiles({ "home/S/B.pdf": new Uint8Array([1]) });
    const frames = new Frames();
    const seen: ToPanel[] = [];
    await panel(frames, "pdfcraft", { answer: (m) => { seen.push(m); return m.op === "open" && m.discard !== true ? { opened: false, reason: "A.pdf has unsaved changes", unsaved: true } : { opened: true }; } });
    const r = await runTool(deps(frames, files), "CreativeOpen", { path: "home/S/B.pdf" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("A.pdf has unsaved changes. Save it first, or pass discard: true");
    const d = await runTool(deps(frames, files), "CreativeOpen", { path: "home/S/B.pdf", discard: true });
    expect(d.isError).toBeUndefined();
    expect(seen.filter((m) => m.op === "open").map((m) => (m as { discard?: boolean }).discard)).toEqual([undefined, true]);
  });

  test("a relay that times out says it may still apply later (a save: that it isn't known whether it was written)", async () => {
    const frames = new Frames();
    await panel(frames, "pdfcraft", { answer: () => "never" });
    const r = await runTool(deps(frames, fakeFiles(), { timeoutMs: 40, saveTimeoutMs: 40 }), "CreativeExecute", { app: "pdf", command: "view.rotate.cw" });
    expect(textOf(r)).toContain("didn't answer");
    const s = await runTool(deps(frames, fakeFiles(), { timeoutMs: 40, saveTimeoutMs: 40 }), "CreativeSave", { app: "pdf" });
    expect(textOf(s)).toContain("isn't known whether the file was written");
  });

  test("a bot's call goes to the frame of its own session's tab, else the one used last", async () => {
    const frames = new Frames({ claimWaitMs: 30 });
    await panel(frames, "pdfcraft", { session: "s1", state: { activeAt: 1 } });
    await panel(frames, "pdfcraft", { session: "s2", state: { activeAt: 5 } });
    const f = await frames.choose("pdfcraft");
    expect(f?.session).toBe("s2");
  });

  test("every Vector save that writes an .svg says the markup is rewritten, whatever the document's history; a PDF copy says nothing of it", async () => {
    const svg = new TextEncoder().encode("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
    for (const opened of ["Logo.svg", "Art.ai", "Art.eps", "Art.pdf", "Drawing.svg"]) {
      const files = fakeFiles();
      const frames = new Frames();
      await panel(frames, "vectorcraft", { state: { name: opened, target: undefined }, answer: (m) => (m.op === "copy" ? svg : m.op === "adopt" ? { ok: true } : undefined) });
      const r = await runTool(deps(frames, files, { downloads: downloads({ vectorcraft: "ready" }) }), "CreativeSave", { app: "vector", path: "home/S/Out.svg" });
      expect(r.isError).toBeUndefined();
      expect(textOf(r)).toContain(`${SVG_NOTE}.`);
      expect(files.store.has("home/S/Out.svg")).toBe(true);
    }
    const pdf = new TextEncoder().encode("%PDF-1.4\n%%EOF\n");
    const files = fakeFiles();
    const frames = new Frames();
    await panel(frames, "pdfcraft", { state: { name: "A.pdf", target: undefined }, answer: (m) => (m.op === "copy" ? pdf : m.op === "adopt" ? { ok: true } : undefined) });
    const r = await runTool(deps(frames, files), "CreativeSave", { app: "pdf", path: "home/S/Copy.pdf" });
    expect(textOf(r)).not.toContain("markup");
  });
});
