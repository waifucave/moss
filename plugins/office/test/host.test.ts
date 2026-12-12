// The host half over fake channels (the SDK's `channelPair`): each tool relayed to the right panel frame and answered,
// the plain answers when no panel is open, it isn't showing or its editor isn't there, a relay that times out, which
// frame a call goes to, a file that waits for its panel, and a file over 3 MB carried whole both ways.
import { describe, expect, test } from "bun:test";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Channel, DownloadStatus, FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { lastWrite } from "../host/files";
import { servePanel } from "../host/index";
import { runTool, type ToolDeps, type ToolResult } from "../host/tools";
import { appById, WRITE_ONE_MAX, type AppId } from "../shared/apps";
import { WHO_EVENT, type PanelState, type ToPanel } from "../shared/wire";

const zipBytes = (n: number) => { const b = new Uint8Array(n); b.set([0x50, 0x4b, 0x03, 0x04]); return b; };

function fakeFiles(initial: Record<string, Uint8Array> = {}, o: { failBegin?: Error; failPiece?: number; failWrite?: Error } = {}) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store, (call, n) => call === "writePiece" && n === o.failPiece);
  const reads: { path: string; offset?: number; length?: number }[] = [];
  const writes: { path: string; bytes: number }[] = [];
  const files = {
    store, reads, pieced, writes,
    // One `files.write` call: the file is the old one or the whole new one.
    write: async (path: string, data: string | Uint8Array) => {
      if (o.failWrite !== undefined) throw o.failWrite;
      const b = typeof data === "string" ? new TextEncoder().encode(data) : data;
      writes.push({ path, bytes: b.length });
      store.set(path, b.slice());
    },
    writeBegin: async (path: string) => { if (o.failBegin !== undefined) throw o.failBegin; return pieced.writeBegin(path); },
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
    stat: async (path: string): Promise<FileStat | null> => (store.has(path) ? { path, type: "file", size: store.get(path)!.length, modifiedAt: 0, executable: false } as FileStat : null),
    readBytes: async (path: string, o?: { offset?: number; length?: number }) => {
      reads.push({ path, ...o });
      const b = store.get(path);
      if (b === undefined) throw new Error(`${path}: not found`);
      const from = o?.offset ?? 0;
      return b.slice(from, o?.length === undefined ? undefined : from + o.length);
    },
  };
  return files;
}

const state = (app: AppId, patch: Partial<PanelState> = {}): PanelState => ({ app, fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 1, ...patch });

/** A panel frame: its channel's far end, what it was asked, and how it answers. */
async function panel(frames: Frames, app: AppId, o: { session?: string; state?: Partial<PanelState>; answer?: (m: ToPanel, bytes?: Uint8Array) => unknown } = {}) {
  const pair = await channelPair("office", { app, ...(o.session !== undefined ? { session: o.session } : {}) });
  frames.add(pair.host, pair.host.meta);
  const asked: { m: ToPanel; bytes?: Uint8Array }[] = [];
  pair.ui.on(async (msg, bytes, reply) => {
    const m = msg as ToPanel;
    asked.push({ m, ...(bytes !== undefined ? { bytes } : {}) });
    if (reply === undefined) return;
    const a = o.answer?.(m, bytes) ?? (m.op === "open" ? { opened: true } : undefined);
    if (a === "never") return;
    if (a instanceof Uint8Array) return reply({ name: "copy" }, a);
    await reply(a ?? { result: { echoed: m } });
  });
  const tell = (s: Partial<PanelState>) => pair.ui.request({ op: "state", state: state(app, { ...(o.session !== undefined ? { session: o.session } : {}), ...s }) });
  await tell(o.state ?? {});
  return { ui: pair.ui as Channel, host: pair.host, asked, tell };
}

const downloads = (states: Partial<Record<AppId, DownloadStatus["state"]>> = {}) => ({ status: async (name: string): Promise<DownloadStatus> => ({ state: states[name as AppId] ?? "absent", size: 1 }) });
const textOf = (r: ToolResult) => (r.content[0] as { text: string }).text;
const deps = (frames: Frames, files = fakeFiles(), extra: Partial<ToolDeps> = {}): ToolDeps => ({ frames, files, downloads: downloads({ gridcraft: "ready" }), ...extra });

describe("the office tools", () => {
  test("OfficeStatus: what is downloaded, which panels are open, their file and unsaved state", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { session: "s1", state: { name: "Budget.xlsx", target: "home/S/Budget.xlsx", dirty: true } });
    const r = await runTool(deps(frames), "OfficeStatus", {});
    const s = JSON.parse(textOf(r));
    expect(s.sheets.downloaded).toBe("ready");
    expect(s.sheets.panels).toEqual([{ session: "s1", editor: "ready", showing: true, file: "Budget.xlsx", savesTo: "home/S/Budget.xlsx", unsaved: true }]);
    expect(s.documents).toMatchObject({ downloaded: "absent", panels: [] });
  });

  test("no panel open: the answer says so and names its button", async () => {
    const r = await runTool(deps(new Frames()), "OfficeInspect", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(`the Sheets panel isn't open. Ask the person to open it (its "Sheets" button in the session's bar).`);
  });

  test("the panel open but hidden: answers come while it shows", async () => {
    const frames = new Frames();
    const p = await panel(frames, "gridcraft", { state: { hidden: true } });
    const r = await runTool(deps(frames), "OfficeCommands", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("open but not showing");
    expect(p.asked).toEqual([]);
  });

  test("the editor not downloaded, or still starting", async () => {
    const frames = new Frames();
    await panel(frames, "deckcraft", { state: { fetched: "absent", ready: false } });
    expect(textOf(await runTool(deps(frames), "OfficeInspect", { app: "slides" }))).toContain(`press "Get the editor" in the Slides panel`);
    const f2 = new Frames();
    await panel(f2, "deckcraft", { state: { fetched: "ready", ready: false } });
    expect(textOf(await runTool(deps(f2), "OfficeInspect", { app: "slides" }))).toContain("still starting");
  });

  test("an unknown editor is refused by name", async () => {
    expect(textOf(await runTool(deps(new Frames()), "OfficeInspect", { app: "paint" }))).toContain(`no Office editor called "paint"`);
  });

  test("Commands, Inspect, Execute, Request reach the panel's editor and answer its result", async () => {
    const frames = new Frames();
    const p = await panel(frames, "gridcraft", {
      answer: (m) => (m.op === "call" && m.method === "commands" ? { result: [{ id: "cell.set", params: "{cell, input}" }, { id: "file.saveBytes" }, "sheet.add"] } : { result: { ok: m.op === "call" ? m.method : m.op } }),
    });
    const cmds = textOf(await runTool(deps(frames), "OfficeCommands", { app: "sheets", search: "cell" }));
    expect(cmds).toStartWith(`1 of 3 commands matching "cell":`);
    expect(cmds).toContain("cell.set");
    expect(JSON.parse(textOf(await runTool(deps(frames), "OfficeInspect", { app: "sheets" })))).toEqual({ ok: "docInspect" });
    expect(JSON.parse(textOf(await runTool(deps(frames), "OfficeInspect", { app: "sheets", what: "ui" })))).toEqual({ ok: "uiInspect" });
    await runTool(deps(frames), "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A1", input: "42" } });
    await runTool(deps(frames), "OfficeRequest", { app: "gridcraft", method: "cell.get", params: { cell: "A1" } });
    expect(p.asked.map((a) => a.m)).toEqual([
      { op: "call", method: "commands", args: [] },
      { op: "call", method: "docInspect", args: [] },
      { op: "call", method: "uiInspect", args: [] },
      { op: "call", method: "execute", args: ["cell.set", { cell: "A1", input: "42" }] },
      { op: "call", method: "request", args: ["cell.get", { cell: "A1" }] },
    ]);
  });

  test("Screenshot answers an image", async () => {
    const frames = new Frames();
    await panel(frames, "wordcraft", { answer: () => ({ result: { data: "iVBORw0KGgo=" } }) });
    const r = await runTool(deps(frames), "OfficeScreenshot", { app: "documents" });
    expect(r.content).toEqual([{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);
  });

  test("Screenshot falls back to the editor's ui.render when no frame was presented", async () => {
    const frames = new Frames();
    const pair = await channelPair("office", { app: "deckcraft" });
    frames.add(pair.host, pair.host.meta);
    const asked: unknown[] = [];
    pair.ui.on((msg, _b, reply) => {
      const m = msg as ToPanel;
      if (m.op !== "call") return void reply?.({ ok: true });
      asked.push(m.args[0] ?? m.method);
      if (m.method === "screenshot") return void reply?.fail("no frame was presented (screen locked or window hidden); use ui.render");
      return void reply?.({ result: { data: "UkVOREVS" } });
    });
    await pair.ui.request({ op: "state", state: state("deckcraft") });
    const r = await runTool(deps(frames), "OfficeScreenshot", { app: "slides" });
    expect(r.content).toEqual([{ type: "image", data: "UkVOREVS", mimeType: "image/png" }]);
    expect(asked).toEqual([{}, "ui.render"]);
  });

  test("a relay the editor doesn't answer in time says so, and that it may still apply", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { answer: () => "never" });
    const r = await runTool(deps(frames, fakeFiles(), { timeoutMs: 60 }), "OfficeExecute", { app: "sheets", command: "cell.set" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("didn't answer in 0 s");
    expect(textOf(r)).toContain("may still apply later");
  });

  test("a frame's own failure comes back as the answer", async () => {
    const frames = new Frames();
    const pair = await channelPair("office", { app: "gridcraft" });
    frames.add(pair.host, pair.host.meta);
    pair.ui.on((msg, _b, reply) => {
      if ((msg as ToPanel).op === "call") void reply?.fail("Sheets: execute: unknown command x.y");
    });
    await pair.ui.request({ op: "state", state: state("gridcraft") });
    const r = await runTool(deps(frames), "OfficeExecute", { app: "sheets", command: "x.y" });
    expect(r).toEqual({ content: [{ type: "text", text: "Sheets: execute: unknown command x.y" }], isError: true });
  });
});

describe("which frame a call goes to", () => {
  test("the frame of the calling session's tab claims it, over one used more recently", async () => {
    let frames!: Frames;
    const panels: Record<string, Awaited<ReturnType<typeof panel>>> = {};
    frames = new Frames({
      send: (event, data) => {
        expect(event).toBe(WHO_EVENT);
        // The app hands the event to every frame with the calling session; s1's frame says it's its own.
        void panels.s1!.ui.send({ op: "mine", nonce: (data as { nonce: string }).nonce });
      },
    });
    panels.s1 = await panel(frames, "gridcraft", { session: "s1", state: { activeAt: 10 } });
    panels.s2 = await panel(frames, "gridcraft", { session: "s2", state: { activeAt: 99 } });
    await runTool(deps(frames), "OfficeInspect", { app: "sheets" });
    expect(panels.s1.asked.length).toBe(1);
    expect(panels.s2.asked.length).toBe(0);
  });

  test("with no claim, the most recently used frame that shows", async () => {
    const frames = new Frames({ send: () => undefined, claimWaitMs: 20 });
    const a = await panel(frames, "gridcraft", { session: "s1", state: { activeAt: 10 } });
    const b = await panel(frames, "gridcraft", { session: "s2", state: { activeAt: 99 } });
    const c = await panel(frames, "gridcraft", { session: "s3", state: { activeAt: 500, hidden: true } });
    await runTool(deps(frames), "OfficeInspect", { app: "sheets" });
    expect([a.asked.length, b.asked.length, c.asked.length]).toEqual([0, 1, 0]);
  });

  test("a closed frame is forgotten", async () => {
    const frames = new Frames();
    const p = await panel(frames, "gridcraft");
    await p.ui.close("the panel closed");
    for (let i = 0; i < 20 && frames.list("gridcraft").length > 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(frames.list("gridcraft")).toEqual([]);
  });
});

describe("opening and saving", () => {
  const big = (n: number) => {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 0xff;
    b.set([0x50, 0x4b, 0x03, 0x04]);
    return b;
  };

  test("OfficeOpen with no panel keeps the file and asks for the panel; the panel takes it once its editor is up", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/p/Budget.xlsx": big(1000) });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/p/Budget.xlsx" });
    expect(textOf(r)).toBe(`Budget.xlsx will open in Sheets when its panel opens. Ask the person to open the Sheets panel (its "Sheets" button in the session's bar).`);
    expect(frames.pending("gridcraft")?.path).toBe("home/S/p/Budget.xlsx");
    const p = await panel(frames, "gridcraft", { state: { ready: false, fetched: "absent" } });
    expect(p.asked).toEqual([]);
    await p.tell({ ready: true, fetched: "ready" });
    for (let i = 0; i < 50 && p.asked.length === 0; i++) await new Promise((r2) => setTimeout(r2, 5));
    expect(p.asked[0]!.m).toMatchObject({ op: "open", name: "Budget.xlsx", path: "home/S/p/Budget.xlsx" });
    expect(typeof (p.asked[0]!.m as { at?: unknown }).at).toBe("number");
    expect(p.asked[0]!.bytes).toEqual(files.store.get("home/S/p/Budget.xlsx")!);
    expect(frames.pending("gridcraft")).toBeUndefined();
  });

  test("a file over 3 MB is read in pieces and reaches the panel whole", async () => {
    const frames = new Frames();
    const bytes = big(5 * 1024 * 1024 + 123);
    const files = fakeFiles({ "home/S/p/Big.pptx": bytes });
    const p = await panel(frames, "deckcraft");
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/p/Big.pptx" });
    expect(textOf(r)).toBe("Opened Big.pptx in Slides.");
    expect(files.reads.length).toBe(6);
    expect(files.reads.every((x) => (x.length ?? 0) <= 1024 * 1024)).toBe(true);
    expect(p.asked[0]!.bytes!.length).toBe(bytes.length);
    expect(Buffer.from(p.asked[0]!.bytes!).equals(Buffer.from(bytes))).toBe(true);
  });

  test("a format nobody opens is refused, and an import-only one says how to save it", async () => {
    const frames = new Frames();
    expect(textOf(await runTool(deps(frames), "OfficeOpen", { path: "home/S/a.txt" }))).toContain("no Office editor opens .txt files");
    await panel(frames, "wordcraft");
    const files = fakeFiles({ "home/S/Old.doc": big(10) });
    expect(textOf(await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/Old.doc" }))).toBe("Opened Old.doc in Documents. Documents can't write .doc: saving it needs OfficeSave with a path ending .docx.");
  });

  test("a panel's write of over 3 MB reaches the file whole (Save, Save as…)", async () => {
    const files = fakeFiles();
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    const bytes = big(4 * 1024 * 1024 + 7);
    const a = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/p/Budget.xlsx" } }, bytes);
    expect(a.msg).toEqual({ ok: true, bytes: bytes.length });
    expect(Buffer.from(files.store.get("home/S/p/Budget.xlsx")!).equals(Buffer.from(bytes))).toBe(true);
    await pair.ui.request({ op: "write", to: { kind: "grant", token: "grant:abc" } }, big(10));
    expect(files.store.has("grant:abc")).toBe(true);
  });

  test("a 40 MB write goes through the pieced write, in pieces, and lands whole", async () => {
    const files = fakeFiles();
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    const big = new Uint8Array(40 * 1024 * 1024).map((_, i) => (i * 31 + 7) & 0xff);
    const r = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/big.xlsx" } }, big);
    console.log(`40 MB save: ${files.pieced.calls.writePiece} pieces, ${files.store.get("home/S/big.xlsx")?.length} bytes on the fake disk`);
    expect(r.msg).toEqual({ ok: true, bytes: big.length });
    expect(files.pieced.calls).toEqual({ writeBegin: 1, writePiece: 42, writeEnd: 1 });
    expect(Buffer.from(files.store.get("home/S/big.xlsx")!).equals(Buffer.from(big))).toBe(true);
    expect(files.pieced.open.size).toBe(0);
  });

  test("a pieced write that fails part way leaves the original and says Not saved: with the reason", async () => {
    const old = new TextEncoder().encode("OLD");
    const files = fakeFiles({ "home/S/big.xlsx": old }, { failPiece: 3 });
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    const err = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/big.xlsx" } }, new Uint8Array(17 * 1024 * 1024)).then(() => "", (e: Error) => e.message);
    console.log(`failed save: ${JSON.stringify(err)}, disk ${new TextDecoder().decode(files.store.get("home/S/big.xlsx"))}, open ${files.pieced.open.size}`);
    expect(err).toBe("the fake disk failed writePiece #3");
    expect(files.store.get("home/S/big.xlsx")).toEqual(old);
    expect(files.pieced.open.size).toBe(0);
  });

  test("OfficeSave of a 40 MB copy writes it in pieces; a failure comes back as Not saved: and the old file stays", async () => {
    const frames = new Frames();
    const bytes = zipBytes(40 * 1024 * 1024);
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "copy" ? bytes : { ok: true }) });
    const files = fakeFiles();
    expect(textOf(await runTool(deps(frames, files), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.xlsx" }))).toContain(`Saved Out.xlsx (${bytes.length} bytes) at home/S/bot/Out.xlsx.`);
    expect(files.store.get("home/S/bot/Out.xlsx")!.length).toBe(bytes.length);
    const old = new TextEncoder().encode("OLD");
    const bad = fakeFiles({ "home/S/bot/Out.xlsx": old }, { failPiece: 2 });
    const r = await runTool(deps(frames, bad), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("Not saved: the fake disk failed writePiece #2");
    expect(bad.store.get("home/S/bot/Out.xlsx")).toEqual(old);
  });

  test("another computer that must ask the person first: the refusal is said plainly, nothing written (a small save at its one write, a big one at the pieced begin)", async () => {
    const said = "Saving to Studio needs MOSS to ask you first: save it on this computer or raise the level.";
    const refusal = (method: string) => Object.assign(new Error("the other computer refused this"), { code: "refused", detail: { needsAnswer: true, computer: "Studio", method } });
    for (const [size, o] of [[20, { failWrite: refusal("files.write") }], [17 * 1024 * 1024, { failBegin: refusal("files.writeBegin") }]] as const) {
      const files = fakeFiles({}, o);
      const pair = await channelPair("office", { app: "gridcraft" });
      servePanel(pair.host, () => files);
      const err = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/Studio/x.xlsx" } }, new Uint8Array(size)).then(() => "", (e: Error) => e.message);
      expect(err).toBe(said);
      expect(files.store.size).toBe(0);
    }
  });

  test("a save that fits one write takes the single files.write; one above that takes the pieced write (the panel's Save and a bot's OfficeSave alike)", async () => {
    const small = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7 + 1) & 0xff);
    const atCap = new Uint8Array(WRITE_ONE_MAX).fill(9);
    const over = new Uint8Array(WRITE_ONE_MAX + 1).fill(9);
    const files = fakeFiles({ "home/S/Small.xlsx": new Uint8Array(4) });
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    // The panel's own Save.
    expect((await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/Small.xlsx" } }, small)).msg).toEqual({ ok: true, bytes: small.length });
    expect(files.writes).toEqual([{ path: "home/S/Small.xlsx", bytes: small.length }]);
    expect(files.pieced.calls).toEqual({ writeBegin: 0, writePiece: 0, writeEnd: 0 });
    expect(Buffer.from(files.store.get("home/S/Small.xlsx")!).equals(Buffer.from(small))).toBe(true);
    expect(lastWrite()).toEqual({ via: "single", bytes: small.length });
    // The most one write carries is still the single write; one byte more is the pieced one.
    await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/Cap.xlsx" } }, atCap);
    expect(files.writes.map((w) => w.bytes)).toEqual([small.length, atCap.length]);
    expect(files.pieced.calls.writeBegin).toBe(0);
    await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/Over.xlsx" } }, over);
    expect(files.writes.length).toBe(2);
    expect(files.pieced.calls.writeBegin).toBe(1);
    expect(files.store.get("home/S/Over.xlsx")!.length).toBe(over.length);
    expect(lastWrite()).toEqual({ via: "pieced", bytes: over.length });
    // A bot's OfficeSave of a copy, and OfficeStatus says how the last one was written.
    const frames = new Frames();
    const copy = zipBytes(2 * 1024 * 1024);
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "copy" ? copy : { ok: true }) });
    const bot = fakeFiles();
    expect(textOf(await runTool(deps(frames, bot), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.xlsx" }))).toContain(`Saved Out.xlsx (${copy.length} bytes)`);
    expect(bot.writes).toEqual([{ path: "home/S/bot/Out.xlsx", bytes: copy.length }]);
    expect(bot.pieced.calls.writeBegin).toBe(0);
    const st = JSON.parse(textOf(await runTool(deps(frames, bot), "OfficeStatus", {}))) as { lastSave?: { wrote: string } };
    expect(st.lastSave?.wrote).toBe(`${copy.length} bytes by one write`);
  });

  test("a single write that fails leaves the original and says Not saved: with the reason", async () => {
    const old = new TextEncoder().encode("OLD");
    const files = fakeFiles({ "home/S/a.xlsx": old }, { failWrite: new Error("this computer refused home/S/a.xlsx") });
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    const err = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/a.xlsx" } }, new Uint8Array(1000)).then(() => "", (e: Error) => e.message);
    expect(err).toBe("this computer refused home/S/a.xlsx");
    expect(files.store.get("home/S/a.xlsx")).toEqual(old);
  });

  test("OfficeSave with no path: the panel's own Save, reported only when it saved", async () => {
    const frames = new Frames();
    let answer: unknown = { saved: true, name: "Budget.xlsx", to: "home/S/p/Budget.xlsx" };
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "save" ? answer : undefined) });
    expect(textOf(await runTool(deps(frames), "OfficeSave", { app: "sheets" }))).toBe("Saved Budget.xlsx to home/S/p/Budget.xlsx.");
    answer = { saved: false, reason: "a new document has no file yet; save it with a path ending .xlsx" };
    const r = await runTool(deps(frames), "OfficeSave", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("Not saved: a new document has no file yet; save it with a path ending .xlsx");
  });

  test("OfficeSave with a path: a copy in that format, written there; a new document's Save then writes there", async () => {
    const frames = new Frames();
    const files = fakeFiles();
    const copy = big(2000);
    const p = await panel(frames, "gridcraft", { answer: (m) => (m.op === "copy" ? copy : { ok: true }) });
    const r = await runTool(deps(frames, files), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.xlsx" });
    expect(textOf(r)).toBe("Saved Out.xlsx (2000 bytes) at home/S/bot/Out.xlsx. The document's Save now writes there.");
    expect(files.store.get("home/S/bot/Out.xlsx")).toEqual(copy);
    expect(p.asked.map((a) => a.m)).toEqual([{ op: "copy", format: "xlsx", name: "Out.xlsx" }, { op: "adopt", path: "home/S/bot/Out.xlsx" }]);
    const csv = await runTool(deps(frames, files), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.pdf" });
    expect(csv.isError).toBe(true);
    expect(textOf(csv)).toContain("can save a copy as .xlsx, .csv, .tsv, .json, .html");
  });

  test("OfficeSave with a path keeps a document that has a file on its own file", async () => {
    const frames = new Frames();
    const files = fakeFiles();
    const p = await panel(frames, "wordcraft", { state: { target: "home/S/Report.docx", name: "Report.docx" }, answer: (m) => (m.op === "copy" ? new TextEncoder().encode("%PDF-1.7") : { ok: true }) });
    const r = await runTool(deps(frames, files), "OfficeSave", { app: "documents", path: "home/S/bot/Report.pdf" });
    expect(textOf(r)).toBe("Saved Report.pdf (8 bytes) at home/S/bot/Report.pdf. The open document keeps its own file.");
    expect(p.asked.map((a) => a.m.op)).toEqual(["copy"]);
  });
});

test("the editors' ids are the downloads' names", () => {
  expect(appById("gridcraft")?.panel).toBe("sheets");
});

describe("the review's rules", () => {
  const zip = (n = 64) => { const b = new Uint8Array(n); b.set([0x50, 0x4b, 0x03, 0x04]); return b; };

  test("OfficeOpen over unsaved work is refused by the file's name; discard: true replaces it", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/New.xlsx": zip() });
    const p = await panel(frames, "gridcraft", { state: { name: "Budget.xlsx", dirty: true }, answer: (m) => (m.op === "open" ? (m.discard === true ? { opened: true } : { opened: false, reason: "Budget.xlsx has unsaved changes", unsaved: true }) : undefined) });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("New.xlsx wasn't opened: Budget.xlsx has unsaved changes. Save it first, or pass discard: true to replace it.");
    expect(textOf(await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx", discard: true }))).toBe("Opened New.xlsx in Sheets.");
    expect(p.asked.map((a) => (a.m as { discard?: boolean }).discard ?? false)).toEqual([false, true]);
  });

  test("an open the panel's editor didn't confirm is no open: opened: false says why, and nothing about the panel or the files changes", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/New.xlsx": zip(), "home/S/Budget.xlsx": zip(90) });
    const reason = "Sheets didn't show New.xlsx as a new open document within 18 s, so it wasn't opened; the open document is unchanged";
    const p = await panel(frames, "gridcraft", { state: { name: "Budget.xlsx", target: "home/S/Budget.xlsx" }, answer: (m) => (m.op === "open" ? { opened: false, reason } : undefined) });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx", discard: true });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(`New.xlsx wasn't opened: ${reason}. The panel's file name and where it saves are unchanged.`);
    expect(frames.list("gridcraft")[0]!.state).toMatchObject({ name: "Budget.xlsx", target: "home/S/Budget.xlsx" });
    expect(frames.pending("gridcraft")).toBeUndefined();
    expect(files.store.get("home/S/Budget.xlsx")).toEqual(zip(90));
    expect(p.asked.length).toBe(1);
  });

  test("only the panel's own word is an open: an answer without opened: true is not one", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/New.xlsx": zip() });
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "open" ? { ok: true } : undefined) });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("New.xlsx wasn't opened: the panel didn't confirm it");
  });

  test("a panel that isn't showing can't confirm an open: the file waits for it, and is handed over once it shows", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/New.xlsx": zip() });
    const p = await panel(frames, "gridcraft", { state: { hidden: true } });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx" });
    expect(textOf(r)).toBe(`New.xlsx will open in Sheets when its panel is showing. Ask the person to bring it into view (its "Sheets" button in the session's bar).`);
    expect(p.asked).toEqual([]);
    expect(frames.pending("gridcraft")?.name).toBe("New.xlsx");
    await p.tell({ hidden: false });
    for (let i = 0; i < 50 && p.asked.length === 0; i++) await new Promise((r2) => setTimeout(r2, 5));
    expect(p.asked[0]!.m).toMatchObject({ op: "open", name: "New.xlsx" });
  });

  test("a save the panel refuses because its editor shows another document writes nothing, and says so", async () => {
    const frames = new Frames();
    const target = zip(90);
    const files = fakeFiles({ "home/S/Budget.xlsx": target });
    const reason = "The editor is showing a different document than the one this would save over: nothing was written.";
    await panel(frames, "gridcraft", { state: { name: "Budget.xlsx", target: "home/S/Budget.xlsx", dirty: true }, answer: (m) => (m.op === "save" ? { saved: false, reason } : undefined) });
    const r = await runTool(deps(frames, files), "OfficeSave", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(`Not saved: ${reason}`);
    expect(files.store.get("home/S/Budget.xlsx")).toEqual(target);
    expect(files.pieced.calls.writeBegin).toBe(0);
  });

  test("a waiting open expires after 10 minutes, and is never handed over unsaved work", async () => {
    let now = 1_000_000;
    const frames = new Frames({ now: () => now });
    const files = fakeFiles({ "home/S/A.xlsx": zip() });
    await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/A.xlsx" });
    expect(frames.pending("gridcraft")?.at).toBe(1_000_000);
    const dirty = await panel(frames, "gridcraft", { state: { dirty: true } });
    await new Promise((r2) => setTimeout(r2, 20));
    expect(dirty.asked).toEqual([]);
    now += 10 * 60_000 + 1;
    expect(frames.pending("gridcraft")).toBeUndefined();
  });

  test("a waiting open carries when it was asked for, so the panel can refuse it over a document opened since", async () => {
    const frames = new Frames({ now: () => 5_000 });
    const files = fakeFiles({ "home/S/A.xlsx": zip() });
    await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/A.xlsx" });
    const p = await panel(frames, "gridcraft", { state: { ready: false } });
    await p.tell({ ready: true });
    for (let i = 0; i < 50 && p.asked.length === 0; i++) await new Promise((r2) => setTimeout(r2, 5));
    expect(p.asked[0]!.m).toMatchObject({ op: "open", name: "A.xlsx", at: 5_000 });
  });

  test("OfficeSave waits longer than a relay, and a save that doesn't finish says the outcome isn't known", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "save" ? "never" : undefined) });
    const r = await runTool(deps(frames, fakeFiles(), { timeoutMs: 10, saveTimeoutMs: 80 }), "OfficeSave", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("didn't finish saving in 0 s, so it isn't known whether the file was written");
  });

  test("a bot's copy is checked like the panel's Save: a .xlsx that isn't a zip is never written", async () => {
    const frames = new Frames();
    const files = fakeFiles();
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "copy" ? new TextEncoder().encode("not a zip") : undefined) });
    const r = await runTool(deps(frames, files), "OfficeSave", { app: "sheets", path: "home/S/bot/x.xlsx" });
    expect(textOf(r)).toBe("the editor's file isn't a .xlsx file, so nothing was written");
    expect(files.store.size).toBe(0);
  });

  test("a failed adopt says the document still has no file of its own", async () => {
    const frames = new Frames();
    const pair = await channelPair("office", { app: "gridcraft" });
    frames.add(pair.host, pair.host.meta);
    pair.ui.on((msg, _b, reply) => {
      const m = msg as ToPanel;
      if (m.op === "copy") return void reply?.({ name: "x" }, zip(10));
      if (m.op === "adopt") return void reply?.fail("gone");
      return void reply?.({ ok: true });
    });
    await pair.ui.request({ op: "state", state: state("gridcraft") });
    const r = await runTool(deps(frames, fakeFiles()), "OfficeSave", { app: "sheets", path: "home/S/bot/x.xlsx" });
    expect(textOf(r)).toBe("Saved x.xlsx (10 bytes) at home/S/bot/x.xlsx. The open document still has no file of its own (the panel didn't take the path).");
  });

  test("a file over 16 MB opens with no word about saving", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/Huge.xlsx": zipBytes(17 * 1024 * 1024) });
    await panel(frames, "gridcraft");
    expect(textOf(await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/Huge.xlsx" }))).toBe("Opened Huge.xlsx in Sheets.");
  });

  test("OfficeStatus asks the editor for a document's name the panel hasn't said", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "call" && m.method === "docInspect" ? { result: { path: "/x/y/Remounted.xlsx" } } : undefined) });
    const s2 = JSON.parse(textOf(await runTool(deps(frames), "OfficeStatus", {})));
    expect(s2.sheets.panels[0].file).toBe("Remounted.xlsx");
  });
});
