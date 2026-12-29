// The Office tools with no panel showing: the app's command-line program does the work on a copy, asked for (a sealed card) before
// it is downloaded, the file written back through the save guard, and a file a panel holds is never touched. The program is a
// stand-in that edits the copy the way a real one would; one test starts a real process to see what it is given.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channelPair, fakePiecedWrites } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { Channel, DownloadStatus, FileStat } from "@waifucave/moss-plugin-sdk";
import { Frames } from "../host/frames";
import { SaveGuards } from "../host/files";
import { bundledProgramPath, Headless, OUTPUT_CAP, programPath, spawnProgram, spawnWith, type RunResult, type Runner } from "../host/headless";
import { runTool, type ToolDeps, type ToolResult } from "../host/tools";
import { appById, CLI_SIZES, type AppId } from "../shared/apps";
import type { PanelState } from "../shared/wire";
import { CT, makePackage } from "./package";

const temps: string[] = [];
const temp = () => { const d = mkdtempSync(join(tmpdir(), "office-headless-test-")); temps.push(d); return d; };
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const textOf = (r: ToolResult) => (r.content[0] as { text: string }).text;
const picture = { path: "xl/media/pic.png", rel: "image", ct: CT.png, data: new Uint8Array(64).fill(7) };
const original = (format: "docx" | "xlsx" | "pptx" = "xlsx") => makePackage({ format, parts: [{ ...picture, path: `${{ docx: "word", xlsx: "xl", pptx: "ppt" }[format]}/media/pic.png` }] });
const edited = (format: "docx" | "xlsx" | "pptx" = "xlsx", keep = true) => makePackage({ format, parts: keep ? [{ ...picture, path: `${{ docx: "word", xlsx: "xl", pptx: "ppt" }[format]}/media/pic.png` }] : [], loose: [{ path: "custom/edit.txt", data: "an edit" }] });

function fakeFiles(initial: Record<string, Uint8Array>) {
  const store = new Map(Object.entries(initial));
  const pieced = fakePiecedWrites(store, () => false);
  return {
    store,
    write: async (path: string, data: string | Uint8Array) => { store.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data.slice()); },
    // Every save is a pieced write (the plugin's writeDocument).
    writeBegin: async (path: string) => pieced.writeBegin(path),
    writePiece: pieced.writePiece,
    writeEnd: pieced.writeEnd,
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

/** The downloads of a computer where the program (`<app>-cli-linux-x64`) is, or isn't, there yet. */
function fakeDownloads(app: AppId, ready = false) {
  const calls: string[] = [];
  const name = `${app}-cli-linux-x64`;
  let state: DownloadStatus["state"] = ready ? "ready" : "absent";
  return {
    calls,
    list: async () => [`${app}`, name],
    status: async (): Promise<DownloadStatus> => ({ state, size: 1 }),
    fetch: async (n: string) => { calls.push(`fetch ${n}`); state = "ready"; return { base: "/x/" }; },
    program: async (n: string, path: string) => { calls.push(`program ${n} ${path}`); return { path: `/downloads/${n}/${path}`, dir: `/downloads/${n}` }; },
  };
}

/** A stand-in program: `run` keeps the copy's content and adds an edit (or drops the picture), `convert` writes the format asked for. */
function runner(o: { dropPicture?: boolean } = {}) {
  const ran: { program: string; args: string[] }[] = [];
  const run: Runner = async (program, args, cwd) => {
    ran.push({ program, args });
    const file = (flag: string) => args[args.indexOf(flag) + 1]!;
    if (args[0] === "run") {
      const inFlag = args.includes("--file") ? "--file" : "--in";
      const outFlag = args.includes("--save") ? "--save" : "--out";
      const fmt = file(inFlag).split(".").pop() as "docx" | "xlsx" | "pptx";
      writeFileSync(join(cwd, file(outFlag)), await edited(fmt, o.dropPicture !== true));
      return { code: 0, stdout: '{"ok":true}\n', stderr: "" };
    }
    if (args[0] === "convert") {
      writeFileSync(join(cwd, args[2]!), args[2]!.endsWith(".pdf") ? new TextEncoder().encode("%PDF-1.7 fake") : new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]));
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "commands") return { code: 0, stdout: "cell.set  set a cell\nhome.bold  bold\n", stderr: "" };
    return { code: 0, stdout: `info of ${args.at(-1)}`, stderr: "" };
  };
  return { ran, run };
}

function setup(app: AppId, o: { ready?: boolean; answer?: boolean; files?: Record<string, Uint8Array>; dropPicture?: boolean; frames?: Frames; run?: Runner; tmpRoot?: string; timeoutMs?: number; bundled?: string } = {}) {
  const files = fakeFiles(o.files ?? {});
  const downloads = fakeDownloads(app, o.ready === true);
  const cards: string[] = [];
  const r = runner({ dropPicture: o.dropPicture });
  const guards = new SaveGuards();
  const headless = new Headless({ files, guards, downloads, confirm: async (t) => { cards.push(t); return o.answer !== false; }, run: o.run ?? r.run, tmpRoot: o.tmpRoot ?? temp(), platform: "linux", ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), ...(o.bundled !== undefined ? { bundled: () => o.bundled } : {}) });
  const frames = o.frames ?? new Frames();
  const d: ToolDeps = { frames, files, guards, checkWaitMs: 0, downloads: { status: async () => ({ state: "absent", size: 1 }) }, headless };
  return { d, files, downloads, cards, ran: r.ran, headless, frames };
}

const state = (app: AppId, patch: Partial<PanelState> = {}): PanelState => ({ app, fetched: "ready", ready: true, hidden: false, dirty: false, activeAt: 1, ...patch });
async function panel(frames: Frames, app: AppId, s: Partial<PanelState>) {
  const pair = await channelPair("office", { app });
  frames.add(pair.host, pair.host.meta);
  const asked: unknown[] = [];
  pair.ui.on(async (msg, _b, reply) => { asked.push(msg); await reply?.((msg as { op?: string }).op === "open" ? { opened: true } : { result: { echoed: msg } }); });
  await pair.ui.request({ op: "state", state: state(app, s) });
  return { asked, ui: pair.ui as Channel };
}

test("Documents signs a comment on a copy with the caller's name", async () => {
  const s = setup("wordcraft", { ready: true, files: { "home/Report.docx": await original("docx") } });
  s.d.caller = async () => ({ sessionId: "s1", sessionKind: "bot", bot: "alpha", botName: "MOSS" });
  await runTool(s.d, "OfficeOpen", { path: "home/Report.docx" });
  await runTool(s.d, "OfficeExecute", { app: "documents", command: "review.newComment", params: { text: "When?" } });
  const args = s.ran.find(r => r.args.includes("--cmd"))!.args;
  expect(args).toContain("--author");
  expect(args[args.indexOf("--author") + 1]).toBe("MOSS");
});

test("the Sheets program gets the display name in each comment command", async () => {
  const s = setup("gridcraft", { files: { "home/Report.xlsx": await original() }, bundled: "/plugin/editors/gridcraft-cli/gridcraft-cli" });
  let botName = "MOSS";
  s.d.caller = async () => ({ sessionId: "s1", sessionKind: "bot", bot: "alpha", botName });
  await runTool(s.d, "OfficeOpen", { path: "home/Report.xlsx" });
  await runTool(s.d, "OfficeExecute", { app: "sheets", command: "review.newComment", params: { cell: "B2", text: "When?" } });
  botName = "Reviewer";
  await runTool(s.d, "OfficeExecute", { app: "sheets", command: "review.replyComment", params: { cell: "B2", text: "Now" } });
  const commands = s.ran.filter(r => r.args.includes("--cmd")).map(({ args }) => {
    expect(args).not.toContain("--author");
    return args[args.indexOf("--cmd") + 1];
  });
  expect(commands).toEqual([
    'review.newComment={"cell":"B2","text":"When?","author":"MOSS"}',
    'review.replyComment={"cell":"B2","text":"Now","author":"Reviewer"}',
  ]);
});

describe("MOSS's own GridCraft program, shipped in the plugin", () => {
  test("with Sheets closed, OfficeOpen uses it as it is: no card, nothing downloaded, and OfficeStatus says it comes with MOSS", async () => {
    const s = setup("gridcraft", { files: { "home/Budget.xlsx": await original() }, bundled: "/plugin/editors/gridcraft-cli/gridcraft-cli" });
    expect(textOf(await runTool(s.d, "OfficeOpen", { path: "home/Budget.xlsx" }))).toContain("Opened Budget.xlsx");
    expect(textOf(await runTool(s.d, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A1", input: "hi" } }))).toContain('{"ok":true}');
    expect(s.cards).toEqual([]);
    expect(s.downloads.calls.filter((c) => c.startsWith("fetch") || c.startsWith("program"))).toEqual([]);
    expect(s.ran.every((r) => r.program === "/plugin/editors/gridcraft-cli/gridcraft-cli")).toBe(true);
    expect(s.ran.length).toBeGreaterThan(0);
    expect((await s.headless.status()).sheets).toMatchObject({ program: "comes with MOSS" });
  });

  test("where it ships: editors/gridcraft-cli, with .exe on Windows; the other apps ship none", () => {
    expect(bundledProgramPath("gridcraft", "linux")).toBe("editors/gridcraft-cli/gridcraft-cli");
    expect(bundledProgramPath("gridcraft", "win32")).toBe("editors/gridcraft-cli/gridcraft-cli.exe");
    expect(bundledProgramPath("wordcraft", "darwin")).toBeUndefined();
  });
});

describe("with Sheets closed, the program does the work (row a)", () => {
  test("OfficeOpen, OfficeExecute, OfficeSave on Budget.xlsx: the file changes on disk, the program is the gridcraft one, no panel is asked", async () => {
    const before = await original();
    const s = setup("gridcraft", { files: { "home/Budget.xlsx": before } });
    expect(textOf(await runTool(s.d, "OfficeOpen", { path: "home/Budget.xlsx" }))).toContain("Opened Budget.xlsx with GridCraft's command-line program");
    expect(textOf(await runTool(s.d, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A1", input: "hi" } }))).toContain('{"ok":true}');
    // Nothing is written until the save.
    expect(s.files.store.get("home/Budget.xlsx")).toEqual(before);
    const saved = await runTool(s.d, "OfficeSave", { app: "sheets" });
    expect(saved.isError).toBeUndefined();
    expect(textOf(saved)).toContain("Saved Budget.xlsx");
    expect(s.files.store.get("home/Budget.xlsx")).not.toEqual(before);
    expect(s.ran.map((r) => r.args[0])).toEqual(["run"]);
    expect(s.ran[0]!.program).toBe("/downloads/gridcraft-cli-linux-x64/bin/gridcraft-cli");
    expect(s.ran[0]!.args).toEqual(["run", "--in", "doc.xlsx", "--cmd", 'cell.set={"cell":"A1","input":"hi"}', "--out", "next.xlsx"]);
    // Never the MCP server.
    expect(s.ran.some((r) => r.args.includes("mcp"))).toBe(false);
  });

  test("OfficeExecute with a path opens the file itself; OfficeInspect and OfficeCommands run the program too", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    expect(textOf(await runTool(s.d, "OfficeCommands", { app: "sheets", search: "bold" }))).toContain("home.bold");
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    expect(textOf(await runTool(s.d, "OfficeInspect", { app: "sheets" }))).toBe("In B.xlsx (without the panel):\ninfo of doc.xlsx");
    expect(s.ran[0]!.args).toEqual(["commands"]);
    expect(s.ran[1]!.args).toEqual(["run", "--in", "doc.xlsx", "--cmd", "home.bold", "--out", "next.xlsx"]);
    expect(s.ran[2]!.args).toEqual(["info", "--json", "doc.xlsx"]);
  });

  test("a save that would lose content the original had is refused by the guard, and the file stays as it was", async () => {
    const before = await original();
    const s = setup("gridcraft", { ready: true, dropPicture: true, files: { "home/B.xlsx": before } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "cell.set", path: "home/B.xlsx" });
    const r = await runTool(s.d, "OfficeSave", { app: "sheets" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("Not saved:");
    expect(textOf(r)).toContain("pictures");
    expect(s.files.store.get("home/B.xlsx")).toEqual(before);
  });

  test("the screenshot and the editor's own request need the panel showing, and say so", async () => {
    const s = setup("gridcraft", { ready: true });
    for (const [tool, args] of [["OfficeScreenshot", { app: "sheets" }], ["OfficeRequest", { app: "sheets", method: "cell.get" }], ["OfficeInspect", { app: "sheets", what: "ui" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("panel showing");
    }
    expect(s.ran).toEqual([]);
  });
});

describe("the program is asked for on first use (row b)", () => {
  test("the card names the program and its size; a yes downloads it, then the program runs; a second use asks nothing", async () => {
    const s = setup("gridcraft", { files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    expect(s.cards.length).toBe(1);
    expect(s.cards[0]).toContain("GridCraft's command-line program, 64 MB");
    expect(s.cards[0]).toContain("github.com");
    expect(s.downloads.calls[0]).toBe("fetch gridcraft-cli-linux-x64");
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold" });
    expect(s.cards.length).toBe(1);
  });

  test("a no refuses plainly, downloads nothing, runs nothing; a later call asks again (the person may have changed their mind)", async () => {
    const s = setup("gridcraft", { answer: false, files: { "home/B.xlsx": await original() } });
    const r = await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("you said no to GridCraft's command-line program. Nothing was downloaded.");
    const again = await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    expect(textOf(again)).toContain("Nothing was downloaded");
    expect(s.cards.length).toBe(2);
    expect(s.downloads.calls).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  test("the card's sizes are the manifest's, for every program on every platform", () => {
    const m = JSON.parse(readFileSync(join(import.meta.dir, "..", "moss.json"), "utf8")) as { downloads: Record<string, { size: number }> };
    for (const [name, size] of Object.entries(CLI_SIZES)) expect(m.downloads[name]?.size).toBe(size);
    expect(Object.keys(m.downloads).filter((n) => n.includes("-cli-")).sort()).toEqual(Object.keys(CLI_SIZES).sort());
  });

  test("where each program is in its download, by platform", () => {
    expect(programPath("wordcraft", "linux")).toBe("bin/wordcraft-cli");
    expect(programPath("wordcraft", "darwin")).toBe("wordcraft-cli");
    expect(programPath("wordcraft", "win32")).toBe("wordcraft-cli.exe");
  });
});

describe("a read-only call never raises the card (row b)", () => {
  test("OfficeCommands and OfficeInspect with no panel and no program say it isn't downloaded yet: no card, no download, no run", async () => {
    const s = setup("gridcraft", { files: { "home/B.xlsx": await original() } });
    const cmds = await runTool(s.d, "OfficeCommands", { app: "sheets" });
    expect(cmds.isError).toBe(true);
    expect(textOf(cmds)).toBe("GridCraft's command-line program isn't downloaded yet; it is asked for at the first OfficeOpen or OfficeExecute without the Sheets panel.");
    const withFile = await runTool(s.d, "OfficeCommands", { app: "sheets", path: "home/B.xlsx" });
    expect(textOf(withFile)).toContain("isn't downloaded yet");
    const insp = await runTool(s.d, "OfficeInspect", { app: "sheets", path: "home/B.xlsx" });
    expect(textOf(insp)).toContain("isn't downloaded yet");
    expect((await runTool(s.d, "OfficeStatus", {})).isError).toBeUndefined();
    expect(s.cards).toEqual([]);
    expect(s.downloads.calls).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  test("with the program on disk, OfficeCommands lists its commands without a card", async () => {
    const s = setup("gridcraft", { ready: true });
    expect(textOf(await runTool(s.d, "OfficeCommands", { app: "sheets" }))).toContain("cell.set");
    expect(s.cards).toEqual([]);
  });
});

describe("routing: the panel when it shows, the program when it doesn't, never two editors on one file (row c)", () => {
  test("a showing panel gets the call, as before; the program isn't run", async () => {
    const frames = new Frames();
    const p = await panel(frames, "gridcraft", { target: "home/B.xlsx" });
    const s = setup("gridcraft", { ready: true, frames });
    const r = await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold" });
    expect(r.isError).toBeUndefined();
    expect(p.asked.length).toBe(1);
    expect(s.ran).toEqual([]);
  });

  test("the same file open in a panel that isn't showing is refused with the sentence; nothing is asked, downloaded or run", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { hidden: true, target: "home/Budget.xlsx", name: "Budget.xlsx" });
    const s = setup("gridcraft", { frames, files: { "home/Budget.xlsx": await original() } });
    for (const [tool, args] of [["OfficeOpen", { path: "home/Budget.xlsx" }], ["OfficeExecute", { app: "sheets", command: "home.bold", path: "home/Budget.xlsx" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(`Budget.xlsx is open in the Sheets panel, which isn't showing, so the command-line program won't touch it (two editors on one file). Bring the panel into view (its "Sheets" button in the session's bar) or close the file there.`);
    }
    expect(s.cards).toEqual([]);
    expect(s.ran).toEqual([]);
  });

  test("another file with the panel not showing goes to the program", async () => {
    const frames = new Frames();
    await panel(frames, "gridcraft", { hidden: true, target: "home/Other.xlsx" });
    const s = setup("gridcraft", { ready: true, frames, files: { "home/Budget.xlsx": await original() } });
    expect(textOf(await runTool(s.d, "OfficeOpen", { path: "home/Budget.xlsx" }))).toContain("Opened Budget.xlsx");
  });

  test("a panel that shows later opens the file as the program's saved it: unsaved program changes block that open", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    const pair = await channelPair("office", { app: "gridcraft" });
    s.frames.add(pair.host, pair.host.meta);
    pair.ui.on(async (_m, _b, reply) => { await reply?.({ opened: true }); });
    await pair.ui.request({ op: "state", state: state("gridcraft") });
    const r = await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("changes made without the panel");
  });
});

describe("Word and Deck (row d)", () => {
  test("Documents: a .docx exported to .pdf by the program; the .docx itself is left alone", async () => {
    const before = await original("docx");
    const s = setup("wordcraft", { ready: true, files: { "home/R.docx": before } });
    await runTool(s.d, "OfficeOpen", { path: "home/R.docx" });
    const r = await runTool(s.d, "OfficeSave", { app: "documents", path: "home/R.pdf" });
    expect(textOf(r)).toContain("Saved R.pdf");
    expect(new TextDecoder().decode(s.files.store.get("home/R.pdf")!.slice(0, 5))).toBe("%PDF-");
    expect(s.files.store.get("home/R.docx")).toEqual(before);
    expect(s.ran.at(-1)!.args.slice(0, 2)).toEqual(["convert", "doc.docx"]);
  });

  test("Documents: run takes --file and --save", async () => {
    const s = setup("wordcraft", { ready: true, files: { "home/R.docx": await original("docx") } });
    await runTool(s.d, "OfficeExecute", { app: "documents", command: "edit.pasteText", params: { text: "Hello" }, path: "home/R.docx" });
    expect(s.ran[0]!.args).toEqual(["run", "--file", "doc.docx", "--cmd", 'edit.pasteText={"text":"Hello"}', "--save", "next.docx"]);
    expect((await runTool(s.d, "OfficeSave", { app: "documents" })).isError).toBeUndefined();
  });

  test("Slides: a slide added and saved to the .pptx", async () => {
    const before = await original("pptx");
    const s = setup("deckcraft", { ready: true, files: { "home/D.pptx": before } });
    await runTool(s.d, "OfficeExecute", { app: "slides", command: "slide.new", params: { layout: "titleOnly", title: "Hello" }, path: "home/D.pptx" });
    expect(s.ran[0]!.args).toEqual(["run", "--in", "doc.pptx", "--cmd", 'slide.new={"layout":"titleOnly","title":"Hello"}', "--save", "next.pptx"]);
    expect(textOf(await runTool(s.d, "OfficeSave", { app: "slides" }))).toContain("Saved D.pptx");
    expect(s.files.store.get("home/D.pptx")).not.toEqual(before);
  });
});

describe("OfficeStatus", () => {
  test("says where each program stands and the copy that is open without a panel", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    const st = JSON.parse(textOf(await runTool(s.d, "OfficeStatus", {}))) as { withoutPanel: Record<string, unknown> };
    expect(st.withoutPanel.sheets).toEqual({ program: "ready", file: "home/B.xlsx", unsaved: true });
  });
});

describe("letting go of every copy when the host stops", () => {
  const allApps = (): ReturnType<typeof fakeDownloads> => {
    const d = fakeDownloads("gridcraft", true);
    return { ...d, list: async () => ["wordcraft-cli-linux-x64", "gridcraft-cli-linux-x64", "deckcraft-cli-linux-x64"] };
  };
  const make = (root: string) => new Headless({
    files: fakeFiles({ "home/A.docx": new Uint8Array([0x50, 0x4b, 0x03, 0x04]), "home/B.xlsx": new Uint8Array([0x50, 0x4b, 0x03, 0x04]), "home/C.pptx": new Uint8Array([0x50, 0x4b, 0x03, 0x04]) }),
    guards: new SaveGuards(), downloads: allApps(), confirm: async () => true, run: runner().run, tmpRoot: root, platform: "linux",
  });

  test("forgetAll removes the copy folders of Documents, Sheets and Slides, and a new open makes a fresh copy", async () => {
    const root = temp();
    const h = make(root);
    for (const [id, path] of [["wordcraft", "home/A.docx"], ["gridcraft", "home/B.xlsx"], ["deckcraft", "home/C.pptx"]] as const) await h.open(appById(id)!, path, false);
    const first = readdirSync(root);
    expect(first.length).toBe(3);
    h.forgetAll();
    expect(readdirSync(root)).toEqual([]);
    expect(h.copyOf("gridcraft")).toBeUndefined();
    await h.open(appById("gridcraft")!, "home/B.xlsx", false);
    const after = readdirSync(root);
    expect(after.length).toBe(1);
    expect(first).not.toContain(after[0]!);
  });

  test("forgetAll with nothing open does nothing", () => {
    const root = temp();
    make(root).forgetAll();
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("the process the program runs in", () => {
  // A shell script stands in for the program: not on Windows.
  const unix = process.platform === "win32" ? test.skip : test;
  const script = (body: string): { dir: string; file: string } => {
    const dir = realpathSync(temp());
    const file = join(dir, "prog.sh");
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    return { dir, file };
  };

  unix("it is given a folder of its own and no display; its output and exit code come back", async () => {
    const { dir, file } = script('echo "display=${DISPLAY:-none} wayland=${WAYLAND_DISPLAY:-none} home=$HOME cwd=$(pwd) args=$*"\nexit 3');
    const old = { d: process.env.DISPLAY, w: process.env.WAYLAND_DISPLAY };
    process.env.DISPLAY = ":0"; process.env.WAYLAND_DISPLAY = "wayland-0";
    try {
      const r = await spawnProgram(file, ["a", "b"], dir, 10_000);
      expect(r.code).toBe(3);
      expect(r.stdout.trim()).toBe(`display=none wayland=none home=${dir} cwd=${realpathSync(dir)} args=a b`);
    } finally {
      if (old.d === undefined) delete process.env.DISPLAY; else process.env.DISPLAY = old.d;
      if (old.w === undefined) delete process.env.WAYLAND_DISPLAY; else process.env.WAYLAND_DISPLAY = old.w;
    }
  }, 20_000);

  unix("a program past its time limit is stopped (SIGTERM, then SIGKILL after the grace) and says so, even when it ignores the polite stop", async () => {
    const { dir, file } = script("trap '' TERM\nwhile true; do sleep 1; done");
    const t0 = Date.now();
    const r = await spawnWith({ grace: 300 })(file, [], dir, 400);
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(8_000);
  }, 20_000);

  unix("a program that prints past the cap is stopped, with what it printed kept to the cap", async () => {
    const { dir, file } = script("exec yes aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    const r = await spawnWith({ cap: 64 * 1024, grace: 300 })(file, [], dir, 20_000);
    expect(r.overCap).toBe(true);
    expect(r.stdout.length).toBeLessThanOrEqual(64 * 1024);
  }, 30_000);
});

describe("a run that fails, times out or prints too much changes nothing (row a)", () => {
  const cases: [string, RunResult][] = [
    ["a non-zero exit", { code: 2, stdout: "", stderr: "bad parameters for cell.set" }],
    ["a timeout", { code: 143, stdout: "", stderr: "", timedOut: true }],
    ["output over the cap", { code: 0, stdout: "x", stderr: "", overCap: true }],
    ["a run that ends well and leaves no file", { code: 0, stdout: "Done", stderr: "No space left on device" }],
  ];
  for (const [what, result] of cases) {
    test(`${what}: the answer says why; the file on disk and the copy are as they were, and nothing is written`, async () => {
      const before = await original();
      const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": before }, run: async (_p, args, cwd) => { if (args[0] === "run") { if (!what.endsWith("no file")) writeFileSync(join(cwd, "next.xlsx"), new Uint8Array([1, 2, 3])); return result; } return { code: 0, stdout: "", stderr: "" }; }, timeoutMs: 7_000 });
      await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
      const r = await runTool(s.d, "OfficeExecute", { app: "sheets", command: "cell.set", params: { cell: "A1" } });
      expect(r.isError).toBe(true);
      const said = textOf(r);
      if (what === "a timeout") expect(said).toContain("timed out after 7 s");
      else if (what === "output over the cap") expect(said).toContain(`printed more than ${Math.round(OUTPUT_CAP / 1024 / 1024)} MB`);
      else if (what.endsWith("no file")) expect(said).toContain("ended without leaving a file, so nothing was changed: No space left on device");
      else expect(said).toContain("failed (exit 2): bad parameters for cell.set");
      expect(s.files.store.get("home/B.xlsx")).toEqual(before);
      const st = JSON.parse(textOf(await runTool(s.d, "OfficeStatus", {}))) as { withoutPanel: { sheets: { unsaved: boolean } } };
      expect(st.withoutPanel.sheets.unsaved).toBe(false);
      // The copy is the file as opened: saving it writes the same package.
      expect(textOf(await runTool(s.d, "OfficeSave", { app: "sheets" }))).toContain("Saved B.xlsx");
    });
  }
});

describe("OfficeCommands called first, in a fresh plugin process", () => {
  test("its folder is made for it: the bot gets the commands, not a missing-folder error", async () => {
    const root = join(temp(), "not", "made", "yet");
    const s = setup("gridcraft", { ready: true, tmpRoot: root });
    expect(textOf(await runTool(s.d, "OfficeCommands", { app: "sheets" }))).toContain("cell.set");
  });
});

describe("never two writers, with or without a path (row c)", () => {
  test("the bot has unsaved program edits to B.xlsx, then the person opens B.xlsx in the panel and hides it: a path-less OfficeExecute and OfficeSave are refused plainly, and nothing is written", async () => {
    const before = await original();
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": before } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    await panel(s.frames, "gridcraft", { hidden: true, target: "home/B.xlsx", name: "B.xlsx" });
    const sentence = `B.xlsx is open in the Sheets panel, which isn't showing, so the command-line program won't touch it (two editors on one file). Bring the panel into view (its "Sheets" button in the session's bar) or close the file there.`;
    for (const [tool, args] of [["OfficeExecute", { app: "sheets", command: "home.bold" }], ["OfficeSave", { app: "sheets" }], ["OfficeInspect", { app: "sheets" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(sentence);
    }
    expect(s.files.store.get("home/B.xlsx")).toEqual(before);
  });

  test("the panel is showing the file the bot has unsaved program edits to: refused plainly, naming the panel and the unsaved edits; the edits are kept, and OfficeOpen with discard drops them", async () => {
    const before = await original();
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": before } });
    await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold", path: "home/B.xlsx" });
    const p = await panel(s.frames, "gridcraft", { target: "home/B.xlsx", name: "B.xlsx" });
    for (const [tool, args] of [["OfficeSave", { app: "sheets" }], ["OfficeExecute", { app: "sheets", command: "home.bold" }]] as const) {
      const r = await runTool(s.d, tool, args);
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain("B.xlsx is open in the Sheets panel, and the edits made to it without the panel aren't saved: nothing is written under the panel.");
    }
    expect(p.asked).toEqual([]);
    expect(s.files.store.get("home/B.xlsx")).toEqual(before);
    // The edits are still there to be kept: with the file closed in the panel they save; or the bot drops them on purpose.
    const kept = JSON.parse(textOf(await runTool(s.d, "OfficeStatus", {}))) as { withoutPanel: { sheets: { unsaved: boolean } } };
    expect(kept.withoutPanel.sheets.unsaved).toBe(true);
    await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx", app: "sheets", discard: true });
    const after = JSON.parse(textOf(await runTool(s.d, "OfficeStatus", {}))) as { withoutPanel: { sheets: { unsaved?: boolean; file?: string } } };
    expect(after.withoutPanel.sheets.file).toBeUndefined();
  });

  test("a showing panel with the file and no program edits: the copy is let go and the panel is used", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" });
    const p = await panel(s.frames, "gridcraft", { target: "home/B.xlsx", name: "B.xlsx" });
    const r = await runTool(s.d, "OfficeExecute", { app: "sheets", command: "home.bold" });
    expect(r.isError).toBeUndefined();
    expect(p.asked.length).toBe(1);
  });
});

describe("which program ran", () => {
  test("the open answer names the program's file in its download, by platform", async () => {
    const s = setup("gridcraft", { ready: true, files: { "home/B.xlsx": await original() } });
    expect(textOf(await runTool(s.d, "OfficeOpen", { path: "home/B.xlsx" }))).toContain("(bin/gridcraft-cli; no panel;");
  });
});

test("two edits of one document at once both stay: one waits for the other", async () => {
  const slow: Runner = async (_program, args, cwd) => {
    const at = (flag: string) => join(cwd, args[args.indexOf(flag) + 1]!);
    const had = readFileSync(at("--in"), "utf8");
    await Bun.sleep(args.includes("cell.first") ? 40 : 5);
    writeFileSync(at("--out"), `${had}|${args[args.indexOf("--cmd") + 1]}`);
    return { code: 0, stdout: "", stderr: "" };
  };
  const s = setup("gridcraft", { ready: true, files: { "home/Trips.xlsx": await original() }, run: slow });
  const sheets = appById("gridcraft")!;
  await s.headless.open(sheets, "home/Trips.xlsx", false);
  await Promise.all([s.headless.execute(sheets, "cell.first", undefined, undefined), s.headless.execute(sheets, "cell.second", undefined, undefined)]);
  const copy = s.headless.copyOf("gridcraft")!;
  expect(readFileSync(join(copy.dir, copy.file), "utf8").split("|").slice(-2)).toEqual(["cell.first", "cell.second"]);
});
