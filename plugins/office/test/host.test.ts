// The host half over fake channels (the SDK's `channelPair`): each tool relayed to the right panel frame and answered,
// the plain answers when no panel is open, it isn't showing or its editor isn't there, a relay that times out, which
// frame a call goes to, a file that waits for its panel, and a file over 3 MB carried whole both ways.
import { describe, expect, test } from "bun:test";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Channel, DownloadStatus, FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { hashOf } from "../shared/last-saved";
import { keyOf, lastWrite, sameFile, SaveGuards } from "../host/files";
import { servePanel } from "../host/index";
import { FALLBACK_NOTE, refusalLine, refusalText, SAVE_REFUSED_LINE, UNCHECKED_LINE, UNREADABLE_NOTE } from "../shared/save-guard";
import { runTool, type ToolDeps, type ToolResult } from "../host/tools";
import { appById, type AppId } from "../shared/apps";
import { WHO_EVENT, type PanelState, type ToPanel } from "../shared/wire";
import { CT, makePackage, noise, type Part } from "./package";

/** A real package of a format, padded with a picture of zeros to about `size` bytes: what OfficeOpen reads without a word about its content. */
const pkg = (format: "docx" | "xlsx" | "pptx", size = 0): Promise<Uint8Array> => {
  const dir = { docx: "word", xlsx: "xl", pptx: "ppt" }[format];
  return makePackage({ format, parts: size > 0 ? [{ path: `${dir}/media/pad.png`, rel: "image", ct: CT.png, data: new Uint8Array(size) }] : [] });
};

const zipBytes = (n: number) => { const b = new Uint8Array(n); b.set([0x50, 0x4b, 0x03, 0x04]); return b; };

function fakeFiles(initial: Record<string, Uint8Array> = {}, o: { failBegin?: Error; failPiece?: number } = {}) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store, (call, n) => call === "writePiece" && n === o.failPiece);
  const reads: { path: string; offset?: number; length?: number }[] = [];
  const files = {
    store, reads, pieced,
    writeBegin: async (path: string) => { if (o.failBegin !== undefined) throw o.failBegin; return pieced.writeBegin(path); },
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
    move: async (from: string, to: string) => { store.set(to, store.get(from)!); store.delete(from); },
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
async function panel(frames: Frames, app: AppId, o: { documentId?: string; session?: string; state?: Partial<PanelState>; answer?: (m: ToPanel, bytes?: Uint8Array) => unknown } = {}) {
  const pair = await channelPair("office", { app, documentId: o.documentId, ...(o.session !== undefined ? { session: o.session } : {}) });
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
const deps = (frames: Frames, files = fakeFiles(), extra: Partial<ToolDeps> = {}): ToolDeps => ({ frames, files, guards: new SaveGuards(), checkWaitMs: 0, downloads: downloads({ gridcraft: "ready" }), ...extra });

describe("the office tools", () => {
  test("a renamed bot signs the next reply with its new name and leaves the first comment alone", async () => {
    const frames = new Frames();
    const view = await panel(frames, "wordcraft", { session: "s1" });
    let botName = "MOSS";
    const d = deps(frames, fakeFiles(), { caller: async () => ({ sessionId: "s1", sessionKind: "bot", bot: "alpha", botName }) });
    await runTool(d, "OfficeExecute", { app: "documents", command: "review.newComment", params: { text: "When?" } });
    botName = "Reviewer";
    await runTool(d, "OfficeRequest", { app: "documents", method: "engine.execute", params: { command: "review.reply", params: { id: 2, text: "Today" } } });
    expect(view.asked.map(a => a.m)).toEqual([
      { op: "call", method: "execute", args: ["review.newComment", { text: "When?", author: "MOSS" }] },
      { op: "call", method: "request", args: ["engine.execute", { command: "review.reply", params: { id: 2, text: "Today", author: "Reviewer" } }] },
    ]);
  });

  for (const [label, caller, expected] of [
    ["a named bot", { sessionId: "s1", sessionKind: "bot", bot: "alpha", botName: "MOSS" }, "MOSS"],
    ["a coding session", { sessionId: "s1", sessionKind: "coding" }, "MOSS Code"],
    ["a bot on an older core", { sessionId: "s1", sessionKind: "bot", bot: "alpha" }, "alpha"],
    ["a side thread with a blank name", { sessionId: "s1", sessionKind: "side-thread", bot: "alpha", botName: "  " }, "alpha"],
  ] as const) {
    test(`Documents signs a comment from ${label}`, async () => {
      const frames = new Frames();
      const view = await panel(frames, "wordcraft", { session: "s1" });
      const d = deps(frames, fakeFiles(), { caller: async () => caller });
      await runTool(d, "OfficeExecute", { app: "documents", command: "review.newComment", params: { text: "When?" } });
      expect(view.asked[0]?.m).toEqual({ op: "call", method: "execute", args: ["review.newComment", { text: "When?", author: expected }] });
    });
  }

  test("Sheets signs new comments, replies and notes through both tool paths", async () => {
    const frames = new Frames();
    const view = await panel(frames, "gridcraft", { session: "s1" });
    const d = deps(frames, fakeFiles(), { caller: async () => ({ sessionId: "s1", sessionKind: "bot", bot: "alpha", botName: "MOSS" }) });
    const input = { cell: "B2", text: "Confirm the total" };
    const marked = { ...input, author: "MOSS" };
    await runTool(d, "OfficeExecute", { app: "sheets", command: "review.newComment", params: input });
    await runTool(d, "OfficeRequest", { app: "sheets", method: "engine.execute", params: { command: "review.replyComment", params: input } });
    await runTool(d, "OfficeRequest", { app: "sheets", method: "review.newNote", params: input });
    await runTool(d, "OfficeExecute", { app: "sheets", command: "review.showComments", params: { on: true } });
    expect(view.asked.map(a => a.m)).toEqual([
      { op: "call", method: "execute", args: ["review.newComment", marked] },
      { op: "call", method: "request", args: ["engine.execute", { command: "review.replyComment", params: marked }] },
      { op: "call", method: "request", args: ["review.newNote", marked] },
      { op: "call", method: "execute", args: ["review.showComments", { on: true }] },
    ]);
  });

  test("OfficeStatus: what is downloaded, which panels are open, their file and unsaved state", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { session: "s1", state: { name: "Budget.xlsx", target: "home/S/Budget.xlsx", dirty: true } });
    const r = await runTool(deps(frames), "OfficeStatus", {});
    const s = JSON.parse(textOf(r));
    expect(s.sheets.downloaded).toBe("comes with MOSS");
    expect(s.sheets.panels).toEqual([{ session: "s1", editor: "ready", showing: true, file: "Budget.xlsx", savesTo: "home/S/Budget.xlsx", unsaved: true }]);
    expect(s.documents).toMatchObject({ downloaded: "comes with MOSS", panels: [] });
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

  test("an editor this copy of MOSS doesn't have, one the panel is still looking for, and one still starting", async () => {
    const frames = new Frames();
    await panel(frames, "deckcraft", { state: { fetched: "failed", ready: false } });
    expect(textOf(await runTool(deps(frames), "OfficeInspect", { app: "slides" }))).toBe("Slides's editor comes with MOSS, and this copy of MOSS doesn't have it.");
    const f1 = new Frames();
    await panel(f1, "deckcraft", { state: { fetched: "absent", ready: false } });
    expect(textOf(await runTool(deps(f1), "OfficeInspect", { app: "slides" }))).toContain("still starting");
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
    const said = async (args: Record<string, unknown>) => textOf(await runTool(deps(frames), "OfficeInspect", args)).split("\n");
    expect((await said({ app: "sheets" }))[0]).toBe("In a document with no file yet (the Sheets panel):");
    expect(JSON.parse((await said({ app: "sheets" })).slice(1).join("\n"))).toEqual({ ok: "docInspect" });
    p.asked.pop();
    expect(JSON.parse((await said({ app: "sheets", what: "ui" })).slice(1).join("\n"))).toEqual({ ok: "uiInspect" });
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
    expect(r.content).toEqual([{ type: "text", text: "In a document with no file yet (the Documents panel):" }, { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }]);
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
    expect(r.content.slice(1)).toEqual([{ type: "image", data: "UkVOREVS", mimeType: "image/png" }]);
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
    const files = fakeFiles({ "home/S/p/Budget.xlsx": await pkg("xlsx") });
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
    const bytes = await pkg("pptx", 5 * 1024 * 1024);
    const files = fakeFiles({ "home/S/p/Big.pptx": bytes });
    const p = await panel(frames, "deckcraft");
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/p/Big.pptx" });
    expect(textOf(r)).toStartWith("Opened Big.pptx in Slides.");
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
    expect(a.msg).toEqual({ ok: true, bytes: bytes.length, was: hashOf(bytes) });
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
    expect(r.msg).toEqual({ ok: true, bytes: big.length, was: hashOf(big) });
    expect(files.pieced.calls).toEqual({ writeBegin: 1, writePiece: 42, writeEnd: 1 });
    expect(Buffer.from(files.store.get("home/S/big.xlsx")!).equals(Buffer.from(big))).toBe(true);
    expect(files.pieced.open.size).toBe(0);
  });

  test("a pieced write that fails part way leaves the original and says Not saved: with the reason", async () => {
    const old = await pkg("xlsx");
    const files = fakeFiles({ "home/S/big.xlsx": old }, { failPiece: 3 });
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    const err = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/big.xlsx" } }, await pkg("xlsx", 17 * 1024 * 1024)).then(() => "", (e: Error) => e.message);
    console.log(`failed save: ${JSON.stringify(err)}, disk ${files.store.get("home/S/big.xlsx")!.length} bytes (the old file), open ${files.pieced.open.size}`);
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
    const r = await runTool(deps(frames, bad), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.xlsx", replace: true });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("Not saved: the fake disk failed writePiece #2");
    expect(bad.store.get("home/S/bot/Out.xlsx")).toEqual(old);
  });

  test("another computer that must ask the person first: the refusal is said plainly, nothing written (a small save and a big one alike, at the pieced begin)", async () => {
    const said = "Saving to Studio needs your OK first, and it can't be asked for here. Save it on this environment, or change the permission mode.";
    const refusal = (method: string) => Object.assign(new Error("the other computer refused this"), { code: "refused", detail: { needsAnswer: true, computer: "Studio", method } });
    for (const [size, o] of [[20, { failBegin: refusal("files.writeBegin") }], [17 * 1024 * 1024, { failBegin: refusal("files.writeBegin") }]] as const) {
      const files = fakeFiles({}, o);
      const pair = await channelPair("office", { app: "gridcraft" });
      servePanel(pair.host, () => files);
      const err = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/Studio/x.xlsx" } }, new Uint8Array(size)).then(() => "", (e: Error) => e.message);
      expect(err).toBe(said);
      expect(files.store.size).toBe(0);
    }
  });

  test("every save takes the pieced write, a small one too (the panel's Save and a bot's OfficeSave alike), and the old file stays when it fails", async () => {
    const small = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7 + 1) & 0xff);
    const files = fakeFiles();
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    // The panel's own Save.
    expect((await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/Small.xlsx" } }, small)).msg).toEqual({ ok: true, bytes: small.length, was: hashOf(small) });
    expect(files.pieced.calls).toEqual({ writeBegin: 1, writePiece: expect.any(Number), writeEnd: 1 });
    expect(files.pieced.calls.writePiece).toBeGreaterThan(0);
    expect(Buffer.from(files.store.get("home/S/Small.xlsx")!).equals(Buffer.from(small))).toBe(true);
    expect(lastWrite()).toEqual({ path: "home/S/Small.xlsx", bytes: small.length, by: "", at: expect.any(Number) });
    // A bot's OfficeSave of a copy, and OfficeStatus says which file was written last.
    const frames = new Frames();
    const copy = zipBytes(2 * 1024 * 1024);
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "copy" ? copy : { ok: true }) });
    const bot = fakeFiles();
    expect(textOf(await runTool(deps(frames, bot), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.xlsx" }))).toContain(`Saved Out.xlsx (${copy.length} bytes)`);
    expect(bot.pieced.calls.writeBegin).toBe(1);
    expect(bot.store.get("home/S/bot/Out.xlsx")!.length).toBe(copy.length);
    const st = JSON.parse(textOf(await runTool(deps(frames, bot), "OfficeStatus", {}))) as { lastSave?: unknown };
    expect(st.lastSave).toEqual({ file: "home/S/bot/Out.xlsx", bytes: copy.length, by: "a panel", ago: "0 s" });
  });

  test("a small save that fails leaves the original and says Not saved: with the engine's own reason", async () => {
    const old = await pkg("xlsx");
    const files = fakeFiles({ "home/S/a.xlsx": old }, { failBegin: new Error("this computer refused home/S/a.xlsx") });
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files);
    const err = await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/a.xlsx" } }, old).then(() => "", (e: Error) => e.message);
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
    expect(p.asked.map((a) => a.m)).toEqual([{ op: "copy", format: "xlsx", name: "Out.xlsx" }, { op: "adopt", path: "home/S/bot/Out.xlsx", was: hashOf(files.store.get("home/S/bot/Out.xlsx")!) }]);
    const csv = await runTool(deps(frames, files), "OfficeSave", { app: "sheets", path: "home/S/bot/Out.pdf" });
    expect(csv.isError).toBe(true);
    expect(textOf(csv)).toContain("can save a copy as .xlsx, .csv, .tsv, .json, .html");
  });

  test("OfficeSave with a path keeps a document that has a file on its own file", async () => {
    const frames = new Frames();
    const files = fakeFiles();
    const p = await panel(frames, "wordcraft", { state: { target: "home/S/Report.docx", name: "Report.docx" }, answer: (m) => (m.op === "copy" ? new TextEncoder().encode("%PDF-1.7") : { ok: true }) });
    const r = await runTool(deps(frames, files), "OfficeSave", { app: "documents", path: "home/S/bot/Report.pdf" });
    expect(textOf(r)).toBe("Saved Report.pdf (8 bytes) at home/S/bot/Report.pdf. Report.docx stays the open document.");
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
    const files = fakeFiles({ "home/S/New.xlsx": await pkg("xlsx") });
    const p = await panel(frames, "gridcraft", { state: { name: "Budget.xlsx", dirty: true }, answer: (m) => (m.op === "open" ? (m.discard === true ? { opened: true } : { opened: false, reason: "Budget.xlsx has unsaved changes", unsaved: true }) : undefined) });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe("New.xlsx wasn't opened: Budget.xlsx has unsaved changes. Save it first, or pass discard: true to replace it.");
    expect(textOf(await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx", discard: true }))).toStartWith("Opened New.xlsx in Sheets.");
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
    const files = fakeFiles({ "home/S/New.xlsx": await pkg("xlsx") });
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "open" ? { ok: true } : undefined) });
    const r = await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/New.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("New.xlsx wasn't opened: the panel didn't confirm it");
  });

  test("a panel that isn't showing can't confirm an open: the file waits for it, and is handed over once it shows", async () => {
    const frames = new Frames();
    const files = fakeFiles({ "home/S/New.xlsx": await pkg("xlsx") });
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
    const files = fakeFiles({ "home/S/A.xlsx": await pkg("xlsx") });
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
    const files = fakeFiles({ "home/S/A.xlsx": await pkg("xlsx") });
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
    const files = fakeFiles({ "home/S/Huge.xlsx": await pkg("xlsx", 17 * 1024 * 1024) });
    await panel(frames, "gridcraft");
    const said = textOf(await runTool(deps(frames, files), "OfficeOpen", { path: "home/S/Huge.xlsx" }));
    expect(said).toStartWith("Opened Huge.xlsx in Sheets.");
    expect(said).not.toContain("MB");
  });

  test("OfficeStatus asks the editor for a document's name the panel hasn't said", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { answer: (m) => (m.op === "call" && m.method === "docInspect" ? { result: { path: "/x/y/Remounted.xlsx" } } : undefined) });
    const s2 = JSON.parse(textOf(await runTool(deps(frames), "OfficeStatus", {})));
    expect(s2.sheets.panels[0].file).toBe("Remounted.xlsx");
  });
});

describe("the save guard on the host half", () => {
  const pic = (name: string, seed: number): Part => ({ path: `word/media/${name}`, rel: "image", ct: CT.png, data: noise(seed) });
  const comments: Part = { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" };
  const PATH = "home/S/p/Report.docx";

  /** A .docx on "disk" opened by a bot into a Documents panel, and the host half's end of a panel channel. */
  async function opened(original: Uint8Array, o: { target?: boolean } = {}) {
    const files = fakeFiles({ [PATH]: original });
    const guards = new SaveGuards();
    const frames = new Frames();
    const p = await panel(frames, "wordcraft", { state: o.target === false ? {} : { target: PATH, name: "Report.docx" }, answer: (m) => (m.op === "copy" ? new Uint8Array() : undefined) });
    const d = deps(frames, files, { guards });
    const r = await runTool(d, "OfficeOpen", { path: PATH });
    const pair = await channelPair("office", { app: "wordcraft" });
    servePanel(pair.host, () => files, guards);
    return { files, guards, frames, p, d, r, write: (bytes: Uint8Array) => pair.ui.request({ op: "write", to: { kind: "path", path: PATH } }, bytes).then((a) => a.msg), pair };
  }

  test("a save that lacks a picture the file had is refused, and the file on disk is byte-identical", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), pic("image2.png", 2), comments] });
    const w = await opened(original);
    expect(textOf(w.r)).toStartWith("Opened Report.docx in Documents.");
    const lossy = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await w.write(lossy)).toEqual({ ok: false, refused: { kinds: "comments, pictures", how: "removed" } });
    expect(w.files.store.get(PATH)).toBe(original);
    expect(Buffer.from(w.files.store.get(PATH)!).equals(Buffer.from(original))).toBe(true);
    console.log(`refused save: original ${original.length} bytes, the editor's file ${lossy.length} bytes, on disk after ${w.files.store.get(PATH)!.length} bytes, kinds "comments, pictures"`);
  });

  test("a save that keeps every picture and the comments, under new names, is written, and is the next save's original", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const w = await opened(original);
    const kept = await makePackage({ format: "docx", parts: [pic("rId7.png", 1), { ...comments, path: "word/annotations.xml" }] });
    expect(await w.write(kept)).toMatchObject({ ok: true });
    expect(w.files.store.get(PATH)).toEqual(kept);
    // What the file holds now is what the next save is compared with: it had no `image1.png` name to keep, and still has its bytes.
    const bare = await makePackage({ format: "docx", parts: [{ ...comments, path: "word/annotations.xml" }] });
    expect(await w.write(bare)).toEqual({ ok: false, refused: { kinds: "pictures", how: "removed" } });
    expect(w.files.store.get(PATH)).toEqual(kept);
  });

  test("a write that fails leaves the old file and the old baseline: the same save is still refused after", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    const files = fakeFiles({ [PATH]: original }, { failBegin: new Error("disk full") });
    const guards = new SaveGuards();
    await guards.record(PATH, original);
    const pair = await channelPair("office", { app: "wordcraft" });
    servePanel(pair.host, () => files, guards);
    const kept = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const err = await pair.ui.request({ op: "write", to: { kind: "path", path: PATH } }, kept).then(() => "", (e: Error) => e.message);
    expect(err).toContain("disk full");
    expect(files.store.get(PATH)).toBe(original);
    const lossy = await makePackage({ format: "docx", parts: [] });
    expect((await pair.ui.request({ op: "write", to: { kind: "path", path: PATH } }, lossy)).msg).toEqual({ ok: false, refused: { kinds: "pictures", how: "removed" } });
  });

  test("a file the person picked (Save as…) is written as it is; so is a file that was never opened", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    const w = await opened(original);
    const lossy = await makePackage({ format: "docx", parts: [] });
    const a = (await w.pair.ui.request({ op: "write", to: { kind: "grant", token: "grant:new" } }, lossy)).msg;
    expect(a).toMatchObject({ ok: true });
    expect(w.files.store.get("grant:new")).toEqual(lossy);
    expect(w.files.store.get(PATH)).toBe(original);
    const b = (await w.pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/p/Other.docx" } }, lossy)).msg;
    expect(b).toMatchObject({ ok: true });
  });

  test("a bot's OfficeSave with no path says the line and what is missing, and that the original is unchanged", async () => {
    const frames = new Frames();
    const reason = refusalText("pictures (2), comments");
    await panel(frames, "wordcraft", { answer: (m) => (m.op === "save" ? { saved: false, reason } : undefined) });
    const r = await runTool(deps(frames), "OfficeSave", { app: "documents" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toStartWith(`Not saved: ${SAVE_REFUSED_LINE} (missing: pictures (2), comments).`);
    expect(textOf(r)).toContain("OfficeSave with a path of its own writes a copy");
  });

  test("a bot's OfficeSave with the open file's own path is the panel's own Save: the host writes nothing itself, and a refusal says what the save would remove", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), pic("image2.png", 2)] });
    const files = fakeFiles({ [PATH]: original });
    const frames = new Frames();
    const reason = refusalLine({ kinds: "pictures", how: "removed" });
    const p = await panel(frames, "wordcraft", { state: { target: PATH, name: "Report.docx" }, answer: (m) => (m.op === "save" ? { saved: false, reason } : undefined) });
    const d = deps(frames, files);
    const r = await runTool(d, "OfficeSave", { app: "documents", path: "home/S/p/./Report.docx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toStartWith(`Not saved: ${reason}.`);
    expect(textOf(r)).toContain("tell the person to use Save as");
    expect(p.asked.map((a) => a.m.op)).toEqual(["save"]);
    expect(files.store.get(PATH)).toBe(original);
  });

  test("Save as with a path of its own writes the new file and leaves the open file's original untouched", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const lossy = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    const files = fakeFiles({ [PATH]: original });
    const guards = new SaveGuards();
    const frames = new Frames();
    await panel(frames, "wordcraft", { state: { target: PATH, name: "Report.docx" }, answer: (m) => (m.op === "copy" ? lossy : undefined) });
    const d = deps(frames, files, { guards });
    await runTool(d, "OfficeOpen", { path: PATH });
    const r = await runTool(d, "OfficeSave", { app: "documents", path: "home/S/p/Report-copy.docx" });
    expect(textOf(r)).toBe(`Saved Report-copy.docx (${lossy.length} bytes) at home/S/p/Report-copy.docx. Report.docx stays the open document.`);
    expect(files.store.get("home/S/p/Report-copy.docx")).toEqual(lossy);
    expect(files.store.get(PATH)).toBe(original);
  });

  test("OfficeOpen says what a Strict .xlsx and a .pptx with an equation can't keep, to the bot and to the panel; OfficeStatus keeps saying it", async () => {
    const strict = await makePackage({ format: "xlsx", strict: true });
    const slide: Part = { path: "ppt/slides/slide1.xml", rel: "slide", ct: CT.slide, data: `<p:sld xmlns:p="x" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMath/></p:sld>` };
    const eq = await makePackage({ format: "pptx", parts: [slide] });
    const files = fakeFiles({ "home/S/Plan.xlsx": strict, "home/S/Deck.pptx": eq });
    const frames = new Frames();
    const sheets = await panel(frames, "gridcraft", { state: { target: "home/S/Plan.xlsx", name: "Plan.xlsx" } });
    const slides = await panel(frames, "deckcraft");
    const d = deps(frames, files, { downloads: downloads({ gridcraft: "ready", deckcraft: "ready" }) });
    expect(textOf(await runTool(d, "OfficeOpen", { path: "home/S/Plan.xlsx" }))).toBe(`Opened Plan.xlsx in Sheets. ${SAVE_REFUSED_LINE} (Strict Open XML).`);
    expect(textOf(await runTool(d, "OfficeOpen", { path: "home/S/Deck.pptx" }))).toBe(`Opened Deck.pptx in Slides. ${SAVE_REFUSED_LINE} (equations).`);
    expect(sheets.asked[0]!.m).toMatchObject({ op: "open", notes: [`${SAVE_REFUSED_LINE} (Strict Open XML).`], blocked: "Strict Open XML" });
    expect(slides.asked[0]!.m).toMatchObject({ op: "open", notes: [`${SAVE_REFUSED_LINE} (equations).`], blocked: "equations" });
    const status = JSON.parse(textOf(await runTool(d, "OfficeStatus", {})));
    expect(status.sheets.panels[0].notes).toEqual([`${SAVE_REFUSED_LINE} (Strict Open XML).`]);
  });

  test("a Strict .docx opens with a warning only, and its notes wait with a file kept for a panel that isn't there", async () => {
    const strict = await makePackage({ format: "docx", strict: true, parts: [pic("image1.png", 1)] });
    const files = fakeFiles({ [PATH]: strict });
    const frames = new Frames();
    const d = deps(frames, files);
    expect(textOf(await runTool(d, "OfficeOpen", { path: PATH }))).toContain("This is a Strict Open XML file: Documents saves it as ordinary Open XML.");
    expect(frames.pending("wordcraft")?.notes).toEqual(["This is a Strict Open XML file: Documents saves it as ordinary Open XML."]);
    const w = await panel(frames, "wordcraft", { state: { ready: false, fetched: "absent" } });
    await w.tell({ ready: true, fetched: "ready" });
    for (let i = 0; i < 50 && w.asked.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(w.asked[0]!.m).toMatchObject({ op: "open", notes: ["This is a Strict Open XML file: Documents saves it as ordinary Open XML."] });
    // A warning refuses nothing: Documents' own save, with the picture, is written.
    const pair = await channelPair("office", { app: "wordcraft" });
    const guards = d.guards;
    servePanel(pair.host, () => files, guards);
    const out = await makePackage({ format: "docx", parts: [pic("rId9.png", 1)] });
    expect((await pair.ui.request({ op: "write", to: { kind: "path", path: PATH } }, out)).msg).toMatchObject({ ok: true });
  });
});

describe("the editor's round trip decides what a save may write", () => {
  const pic = (name: string, seed: number): Part => ({ path: `word/media/${name}`, rel: "image", ct: CT.png, data: noise(seed) });
  const comments: Part = { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" };
  const PATH = "home/S/p/Report.docx";

  async function served(original: Uint8Array) {
    const files = fakeFiles({ [PATH]: original });
    const guards = new SaveGuards();
    await guards.record(PATH, original);
    const pair = await channelPair("office", { app: "wordcraft" });
    servePanel(pair.host, () => files, guards);
    return {
      files, guards,
      checked: (result: unknown) => pair.ui.request({ op: "checked", path: PATH, result }),
      write: (bytes: Uint8Array) => pair.ui.request({ op: "write", to: { kind: "path", path: PATH } }, bytes).then((a) => a.msg),
    };
  }

  test("a document the editor kept whole on its round trip: the person's own deletion of a picture is saved in place", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), pic("image2.png", 2), comments] });
    const w = await served(original);
    await w.checked({ passed: true });
    expect(w.guards.roundTrip(PATH)).toBe("made");
    expect(w.guards.why(PATH)).toBeUndefined();
    const deleted = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await w.write(deleted)).toMatchObject({ ok: true });
    expect(w.files.store.get(PATH)).toEqual(deleted);
    console.log(`round trip passed: the person deleted a picture and a comment, ${original.length} → ${deleted.length} bytes written in place`);
  });

  test("a part the editor dropped on the round trip refuses the in-place save, whatever the editor writes later; the file is untouched", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const w = await served(original);
    await w.checked({ kinds: "comments" });
    expect(w.guards.roundTrip(PATH)).toBe("made");
    expect(w.guards.notes(PATH)).toEqual([`${SAVE_REFUSED_LINE} (comments).`]);
    const all = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    expect(await w.write(all)).toEqual({ ok: false, refused: { kinds: "comments" } });
    expect(w.files.store.get(PATH)).toBe(original);
  });

  test("a round trip that couldn't be made falls back to comparing the save with the original", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const w = await served(original);
    expect(w.guards.roundTrip(PATH)).toBe("checking");
    await w.checked({ fallback: true, why: "the editor handed no copy" });
    expect(w.guards.notes(PATH)).toEqual([FALLBACK_NOTE]);
    expect(w.guards.why(PATH)).toBe("the editor handed no copy");
    expect(w.guards.roundTrip(PATH)).toBe("not made");
    const deleted = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await w.write(deleted)).toEqual({ ok: false, refused: { kinds: "comments", how: "removed" } });
    expect(w.files.store.get(PATH)).toBe(original);
    expect(await w.write(await makePackage({ format: "docx", parts: [pic("rId3.png", 1), { ...comments, path: "word/c2.xml" }] }))).toMatchObject({ ok: true });
  });

  test("a document refused at open stays refused: a round trip's word doesn't clear it", async () => {
    const strict = await makePackage({ format: "xlsx", strict: true });
    const files = fakeFiles({ "home/S/Plan.xlsx": strict });
    const guards = new SaveGuards();
    await guards.record("home/S/Plan.xlsx", strict);
    guards.settle("home/S/Plan.xlsx", undefined, { passed: true });
    const pair = await channelPair("office", { app: "gridcraft" });
    servePanel(pair.host, () => files, guards);
    expect((await pair.ui.request({ op: "write", to: { kind: "path", path: "home/S/Plan.xlsx" } }, strict)).msg).toEqual({ ok: false, refused: { kinds: "Strict Open XML" } });
    // No round trip is made for it, and nothing reports one as made.
    expect(guards.roundTrip("home/S/Plan.xlsx")).toBe("skipped");
    const unreadable = new SaveGuards();
    await unreadable.record("home/S/Bad.xlsx", new Uint8Array(40));
    expect(unreadable.roundTrip("home/S/Bad.xlsx")).toBe("skipped");
    expect(unreadable.roundTrip("home/S/Never-opened.xlsx")).toBeUndefined();
  });

  test("OfficeOpen waits for the round trip and says what the editor kept of the document; OfficeStatus keeps saying it", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const files = fakeFiles({ [PATH]: original });
    const guards = new SaveGuards();
    const frames = new Frames();
    const pair = await channelPair("office", { app: "wordcraft" });
    frames.add(pair.host, pair.host.meta);
    servePanel(pair.host, () => files, guards);
    // The panel: ready, takes the open, and some time later says what its round trip found.
    pair.ui.on(async (msg, _b, reply) => {
      if ((msg as ToPanel).op !== "open") return;
      await reply?.({ opened: true });
      setTimeout(() => void pair.ui.request({ op: "checked", path: PATH, result: { kinds: "comments" } }), 20);
    });
    await pair.ui.request({ op: "state", state: state("wordcraft", { target: PATH, name: "Report.docx" }) });
    const d = deps(frames, files, { guards, checkWaitMs: 2000 });
    const r = await runTool(d, "OfficeOpen", { path: PATH });
    expect(textOf(r)).toBe(`Opened Report.docx in Documents. ${SAVE_REFUSED_LINE} (comments).`);
    const s = JSON.parse(textOf(await runTool(d, "OfficeStatus", {})));
    expect(s.documents.panels[0].notes).toEqual([`${SAVE_REFUSED_LINE} (comments).`]);
    // With no answer in time it says it is still checking.
    const quiet = await runTool(deps(frames, files, { guards: new SaveGuards(), checkWaitMs: 5 }), "OfficeOpen", { path: PATH, discard: true });
    expect(textOf(quiet)).toContain("Documents is still checking what the editor keeps of it");
  });
});

describe("a document with no baseline is never written unchecked", () => {
  const pic = (name: string, seed: number): Part => ({ path: `word/media/${name}`, rel: "image", ct: CT.png, data: noise(seed) });
  const comments: Part = { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" };
  const PATH = "home/S/p/Report.docx";

  async function writer(files: ReturnType<typeof fakeFiles>, guards: SaveGuards, path = PATH) {
    const pair = await channelPair("office", { app: "wordcraft" });
    servePanel(pair.host, () => files, guards);
    return (bytes: Uint8Array) => pair.ui.request({ op: "write", to: { kind: "path", path } }, bytes).then((a) => a.msg);
  }

  test("a host half that started after the open reads the original from the file: a save that drops a picture is refused, one that keeps it is written", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const files = fakeFiles({ [PATH]: original });
    const write = await writer(files, new SaveGuards());
    const lossy = await makePackage({ format: "docx", parts: [comments] });
    expect(await write(lossy)).toEqual({ ok: false, refused: { kinds: "pictures", how: "removed" } });
    expect(files.store.get(PATH)).toBe(original);
    const kept = await makePackage({ format: "docx", parts: [pic("rId5.png", 1), comments] });
    expect(await write(kept)).toMatchObject({ ok: true });
    expect(files.store.get(PATH)).toEqual(kept);
  });

  test("a baseline let go after more than 64 open documents is read from the file again", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    const files = fakeFiles();
    const guards = new SaveGuards();
    for (let i = 0; i < 70; i++) {
      files.store.set(`home/S/p/D${i}.docx`, original);
      await guards.record(`home/S/p/D${i}.docx`, original);
    }
    expect(guards.has("home/S/p/D0.docx")).toBe(false);
    expect(guards.has("home/S/p/D69.docx")).toBe(true);
    const write = await writer(files, guards, "home/S/p/D0.docx");
    expect(await write(await makePackage({ format: "docx", parts: [] }))).toEqual({ ok: false, refused: { kinds: "pictures", how: "removed" } });
    expect(files.store.get("home/S/p/D0.docx")).toBe(original);
  });

  test("an original that can't be read is never written over: the refusal says it couldn't be checked", async () => {
    const junk = new TextEncoder().encode("this is not a package");
    const files = fakeFiles({ [PATH]: junk });
    const write = await writer(files, new SaveGuards());
    expect(await write(await makePackage({ format: "docx", parts: [pic("image1.png", 1)] }))).toEqual({ ok: false, refused: { kinds: "", how: "unchecked" } });
    expect(files.store.get(PATH)).toBe(junk);
    expect(refusalText({ kinds: "", how: "unchecked" })).toBe(UNCHECKED_LINE);
  });

  test("a file that isn't a package, opened, says so at open and its in-place save is refused", async () => {
    const junk = new TextEncoder().encode("this is not a package");
    const files = fakeFiles({ [PATH]: junk });
    const frames = new Frames();
    const p = await panel(frames, "wordcraft", { state: { target: PATH, name: "Report.docx" } });
    const guards = new SaveGuards();
    const r = await runTool(deps(frames, files, { guards }), "OfficeOpen", { path: PATH });
    expect(textOf(r)).toBe(`Opened Report.docx in Documents. ${UNREADABLE_NOTE}`);
    expect(p.asked[0]!.m).toMatchObject({ op: "open", notes: [UNREADABLE_NOTE] });
    const write = await writer(files, guards);
    expect(await write(await makePackage({ format: "docx", parts: [] }))).toEqual({ ok: false, refused: { kinds: "", how: "unchecked" } });
    // A round trip's word doesn't clear it.
    guards.settle(PATH, undefined, { passed: true });
    expect(await write(await makePackage({ format: "docx", parts: [] }))).toEqual({ ok: false, refused: { kinds: "", how: "unchecked" } });
  });

  test("a file that doesn't exist yet is written; what the editor wrote is then the person's to change", async () => {
    const files = fakeFiles();
    const guards = new SaveGuards();
    const write = await writer(files, guards);
    const first = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    expect(await write(first)).toMatchObject({ ok: true });
    const fewer = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await write(fewer)).toMatchObject({ ok: true });
    expect(files.store.get(PATH)).toEqual(fewer);
  });

  test("a round trip's word with no baseline held stands in for one: passed lets the person's deletion through, a lost kind refuses", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const files = fakeFiles({ [PATH]: original });
    const guards = new SaveGuards();
    guards.settle(PATH, "open-7", { passed: true });
    const write = await writer(files, guards);
    const deleted = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await write(deleted)).toMatchObject({ ok: true });
    const other = new SaveGuards();
    other.settle(PATH, "open-8", { kinds: "comments" });
    const w2 = await writer(fakeFiles({ [PATH]: original }), other);
    expect(await w2(original)).toEqual({ ok: false, refused: { kinds: "comments" } });
  });

  test("a document is a baseline only once the panel has taken the open; a round trip that comes first waits for it", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const guards = new SaveGuards();
    const prep = await guards.prepare(PATH, original);
    expect(guards.has(PATH)).toBe(false);
    guards.settle(PATH, prep.id, { passed: true });
    prep.accept();
    const files = fakeFiles({ [PATH]: original });
    const write = await writer(files, guards);
    expect(await write(await makePackage({ format: "docx", parts: [pic("image1.png", 1)] }))).toMatchObject({ ok: true });
  });

  test("a round trip's word for another open is not applied to this one", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const guards = new SaveGuards();
    const prep = await guards.prepare(PATH, original);
    prep.accept();
    guards.settle(PATH, "an-older-open", { passed: true });
    const files = fakeFiles({ [PATH]: original });
    const write = await writer(files, guards);
    expect(await write(await makePackage({ format: "docx", parts: [pic("image1.png", 1)] }))).toEqual({ ok: false, refused: { kinds: "comments", how: "removed" } });
  });

  test("an OfficeOpen the panel refuses leaves the open document's baseline alone: the person's deletion is still saved", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), pic("image2.png", 2)] });
    const files = fakeFiles({ [PATH]: original });
    const guards = new SaveGuards();
    const frames = new Frames();
    let opens = 0;
    await panel(frames, "wordcraft", { state: { target: PATH, name: "Report.docx" }, answer: (m) => (m.op === "open" ? (++opens === 1 ? { opened: true } : { opened: false, reason: "Report.docx has unsaved changes" }) : undefined) });
    const d = deps(frames, files, { guards });
    await runTool(d, "OfficeOpen", { path: PATH });
    guards.settle(PATH, undefined, { passed: true });
    const refused = await runTool(d, "OfficeOpen", { path: PATH });
    expect(refused.isError).toBe(true);
    const write = await writer(files, guards);
    const deleted = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await write(deleted)).toMatchObject({ ok: true });
    expect(files.store.get(PATH)).toEqual(deleted);
  });

  test("a bot's OfficeSave to another path that is the open file (a link, by the files API's id) is the panel's own Save too", async () => {
    const original = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    const LINK = "home/S/p/Link.docx";
    const files = fakeFiles({ [PATH]: original, [LINK]: original });
    const plain = files.stat;
    files.stat = async (path: string) => {
      const s = await plain(path);
      return s === null ? null : ({ ...s, id: "42" } as FileStat);
    };
    const frames = new Frames();
    const reason = refusalLine({ kinds: "comments", how: "removed" });
    const p = await panel(frames, "wordcraft", { state: { target: PATH, name: "Report.docx" }, answer: (m) => (m.op === "save" ? { saved: false, reason } : undefined) });
    const r = await runTool(deps(frames, files), "OfficeSave", { app: "documents", path: LINK });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toStartWith(`Not saved: ${reason}.`);
    expect(p.asked.map((a) => a.m.op)).toEqual(["save"]);
    expect(files.store.get(LINK)).toBe(original);
    expect(files.store.get(PATH)).toBe(original);
  });

  test("the files API's own id says two spellings of a path are one file; without ids only the folded paths are compared", async () => {
    expect(keyOf("home/S/./p//Report.docx")).toBe(keyOf("HOME/s/p/report.docx"));
    expect(keyOf("home/S/p/q/../Report.docx")).toBe(keyOf("home/S/p/Report.docx"));
    expect(keyOf("home/S/p/Report.docx")).not.toBe(keyOf("home/S/p/Other.docx"));
    const stat = (ids: Record<string, string | undefined>) => ({ stat: async (p: string) => ({ path: p, type: "file", size: 1, modifiedAt: 0, executable: false, ...(ids[p] !== undefined ? { id: ids[p] } : {}) }) as FileStat });
    const f = fakeFiles();
    expect(await sameFile({ ...f, ...stat({ a: "9", b: "9" }) }, "a", "b")).toBe(true);
    expect(await sameFile({ ...f, ...stat({ a: "9", b: "10" }) }, "a", "b")).toBe(false);
    expect(await sameFile({ ...f, ...stat({}) }, "a", "b")).toBe(false);
    expect(await sameFile({ ...f, stat: async () => { throw new Error("gone"); } }, "a", "b")).toBe(false);
  });

  test("a document made in the editor and saved by a bot to a new path is the person's to change afterwards", async () => {
    const files = fakeFiles();
    const guards = new SaveGuards();
    const frames = new Frames();
    const made = await makePackage({ format: "docx", parts: [pic("image1.png", 1), comments] });
    await panel(frames, "wordcraft", { answer: (m) => (m.op === "copy" ? made : undefined) });
    const d = deps(frames, files, { guards });
    expect(textOf(await runTool(d, "OfficeSave", { app: "documents", path: PATH }))).toContain("The document's Save now writes there.");
    const write = await writer(files, guards);
    const fewer = await makePackage({ format: "docx", parts: [pic("image1.png", 1)] });
    expect(await write(fewer)).toMatchObject({ ok: true });
  });
});

test("two pending previews reach only their own frames even when they start in reverse order", async () => {
  const frames = new Frames();
  const previous = await panel(frames, "gridcraft", { state: { name: "First.xlsx", dirty: true } });
  for (const id of ["a", "b"]) {
    await frames.open(appById("gridcraft")!, { name: id + ".xlsx", bytes: new Uint8Array([1]) }, undefined, false, id);
  }
  for (const id of ["b", "a"]) {
    const tab = await panel(frames, "gridcraft", { documentId: id });
    expect(tab.asked.map(q => q.m)).toEqual([expect.objectContaining({ op: "open", name: id + ".xlsx" })]);
  }
  expect(previous.asked).toEqual([]);
});

test("the first claim does not choose a background workbook over the visible one in the same session", async () => {
  let first: Channel;
  const frames = new Frames({ send: (_, data) => {
    void first.send({ op: "mine", nonce: (data as { nonce: string }).nonce });
  } });
  const a = await panel(frames, "gridcraft", { session: "s", state: { name: "A.xlsx", hidden: true, activeAt: 8 } });
  first = a.ui;
  const b = await panel(frames, "gridcraft", { session: "s", state: { name: "B.xlsx", hidden: false, activeAt: 7 } });
  expect((await frames.choose("gridcraft"))?.channel.id).toBe(b.host.id);
  await b.tell({ hidden: true, activeAt: 9 });
  await a.tell({ hidden: false, activeAt: 10 });
  expect((await frames.choose("gridcraft"))?.channel.id).toBe(a.host.id);
});

test("a renamed file keeps what is known of it: a save it was refused stays refused under the new name, and nothing is left for the old one", async () => {
  const guards = new SaveGuards();
  const bytes = await makePackage({ format: "xlsx", parts: [] });
  const opened = await guards.prepare("home/S/A.xlsx", bytes);
  opened.accept();
  guards.settle("home/S/A.xlsx", opened.id, { kinds: "charts" });
  guards.moved("home/S/A.xlsx", "home/S/B.xlsx");
  expect([guards.has("home/S/A.xlsx"), guards.roundTrip("home/S/B.xlsx")]).toEqual([false, "made"]);
  expect(await guards.check("home/S/B.xlsx", bytes)).toHaveProperty("refused");
});
